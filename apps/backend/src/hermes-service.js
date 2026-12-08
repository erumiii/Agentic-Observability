import { db } from './database.js';
import { getAlertById } from './alert-service.js';
import { buildHermesContext, DEFAULT_HERMES_WINDOW_MS } from './hermes-context.js';
import { analyzeIncident } from './hermes.js';
import { persistAuditEvent } from './audit-log.js';

function mapAnalysisRow(row) {
  return {
    id: String(row.id),
    alertId: row.alert_id !== null && row.alert_id !== undefined ? String(row.alert_id) : null,
    hostId: row.host_id,
    alertType: row.alert_type,
    diagnosis: row.diagnosis,
    recommendedAction: row.recommended_action ?? null,
    targetService: row.target_service ?? null,
    confidence: row.confidence,
    requiresApproval: true,
    contextSummary: row.context_summary ?? {},
    createdAt: row.created_at instanceof Date ? row.created_at.getTime() : Number(row.created_at),
  };
}

/**
 * Analyze a persisted alert with Hermes, store the result in hermes_analyses,
 * and record a hermes.analyzed audit event.
 */
export async function analyzeAlertById(
  alertId,
  { now = Date.now(), windowMs = DEFAULT_HERMES_WINDOW_MS, client = db } = {},
) {
  const alert = await getAlertById(alertId, client);
  if (!alert) return null;

  const context = await buildHermesContext(alert.hostId, alert, { windowMs, now, client });
  const analysis = analyzeIncident({ alert, context });
  const contextSummary = {
    windowMs: context.windowMs,
    metricSummary: context.metricSummary,
    hostMetadata: {
      hostname: context.hostMetadata.hostname,
      serviceName: context.hostMetadata.serviceName,
      environment: context.hostMetadata.environment,
    },
    recentAlertCount: context.recentAlerts.length,
    priorRemediationCount: context.remediationHistory.length,
  };

  const { rows } = await client.query(
    `INSERT INTO hermes_analyses (
       alert_id, host_id, alert_type, diagnosis, recommended_action, target_service, confidence, context_summary, created_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
     RETURNING id, alert_id, host_id, alert_type, diagnosis, recommended_action, target_service, confidence, context_summary, created_at`,
    [
      alert.id,
      analysis.hostId,
      analysis.alertType,
      analysis.diagnosis,
      analysis.recommendedAction,
      analysis.targetService,
      analysis.confidence,
      JSON.stringify(contextSummary),
      new Date(now),
    ],
  );

  const saved = mapAnalysisRow(rows[0]);
  await persistAuditEvent(
    {
      eventType: 'hermes.analyzed',
      hostId: saved.hostId,
      actor: 'hermes',
      summary: saved.recommendedAction
        ? `Hermes analyzed ${saved.alertType} and recommended ${saved.recommendedAction}`
        : `Hermes analyzed ${saved.alertType} and recommended manual inspection`,
      details: {
        analysisId: saved.id,
        alertId: saved.alertId,
        alertType: saved.alertType,
        recommendedAction: saved.recommendedAction,
        confidence: saved.confidence,
      },
      createdAt: now,
    },
    client,
  );

  return saved;
}

export async function queryHermesAnalyses({ hostId, alertId, limit = 50 } = {}, client = db) {
  const conditions = [];
  const params = [];

  if (typeof hostId === 'string' && hostId.trim()) {
    params.push(hostId.trim());
    conditions.push(`host_id = $${params.length}`);
  }
  if (alertId !== undefined && alertId !== null && String(alertId).trim() !== '') {
    params.push(String(alertId).trim());
    conditions.push(`alert_id = $${params.length}`);
  }

  params.push(limit);
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await client.query(
    `SELECT id, alert_id, host_id, alert_type, diagnosis, recommended_action, target_service, confidence, context_summary, created_at
     FROM hermes_analyses
     ${whereClause}
     ORDER BY created_at DESC, id DESC
     LIMIT $${params.length}`,
    params,
  );
  return rows.map(mapAnalysisRow);
}
