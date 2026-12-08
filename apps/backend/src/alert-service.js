import { db } from './database.js';
import { detectAlerts } from './detection.js';
import { getLatestMetricSamples, listHosts, queryMetrics } from './storage.js';
import { persistAuditEvent } from './audit-log.js';

const EVALUATED_ALERT_TYPES = ['missing_heartbeat', 'cpu_high'];

function mapAlertRow(row) {
  return {
    id: String(row.id),
    hostId: row.host_id,
    alertType: row.alert_type,
    status: row.status,
    openedAt: row.opened_at instanceof Date ? row.opened_at.getTime() : Number(row.opened_at),
    resolvedAt: row.resolved_at ? row.resolved_at.getTime() : null,
    lastEvaluatedAt: row.last_evaluated_at instanceof Date ? row.last_evaluated_at.getTime() : Number(row.last_evaluated_at),
    details: row.details ?? {},
  };
}

function summarizeAlert(alertType, hostId, opened) {
  if (alertType === 'missing_heartbeat') {
    return opened
      ? `Heartbeat missing for host ${hostId}`
      : `Heartbeat recovered for host ${hostId}`;
  }
  if (alertType === 'cpu_high') {
    return opened
      ? `Sustained high CPU utilization detected on ${hostId}`
      : `CPU utilization recovered on ${hostId}`;
  }
  return opened ? `Alert ${alertType} opened on ${hostId}` : `Alert ${alertType} resolved on ${hostId}`;
}

/**
 * Evaluate CPU and heartbeat rules for one host and persist open/resolve transitions
 * without duplicating already-open alerts or audit events.
 */
export async function evaluateHostAlerts(hostId, now = Date.now(), client = db) {
  const heartbeats = await queryMetrics(hostId, 'host.heartbeat', now - 30000, now + 1, client);
  const latestCpu = await getLatestMetricSamples(hostId, 'cpu.utilization', 3, client);
  const activeAlerts = detectAlerts([...heartbeats, ...latestCpu], now);
  const activeTypes = new Set(activeAlerts.map((alert) => alert.type));
  const evalDate = new Date(now);

  for (const alertType of EVALUATED_ALERT_TYPES) {
    const isActive = activeTypes.has(alertType);
    const { rows: openRows } = await client.query(
      `SELECT id
       FROM alerts
       WHERE host_id = $1 AND alert_type = $2 AND status = 'open'
       ORDER BY id ASC
       LIMIT 1`,
      [hostId, alertType],
    );
    const openRow = openRows[0];

    if (isActive && !openRow) {
      const details =
        alertType === 'cpu_high'
          ? { samples: latestCpu.map((sample) => ({ value: sample.value, timestamp: sample.timestamp })) }
          : { windowMs: 30000 };
      const { rows: inserted } = await client.query(
        `INSERT INTO alerts (host_id, alert_type, status, opened_at, last_evaluated_at, details)
         VALUES ($1, $2, 'open', $3, $3, $4::jsonb)
         RETURNING id`,
        [hostId, alertType, evalDate, JSON.stringify(details)],
      );
      await persistAuditEvent(
        {
          eventType: 'alert.opened',
          hostId,
          actor: 'system',
          summary: summarizeAlert(alertType, hostId, true),
          details: { alertId: String(inserted[0].id), alertType },
          createdAt: now,
        },
        client,
      );
    } else if (isActive && openRow) {
      await client.query(
        'UPDATE alerts SET last_evaluated_at = $2 WHERE id = $1',
        [openRow.id, evalDate],
      );
    } else if (!isActive && openRow) {
      await client.query(
        `UPDATE alerts
         SET status = 'resolved', resolved_at = $2, last_evaluated_at = $2
         WHERE id = $1`,
        [openRow.id, evalDate],
      );
      await persistAuditEvent(
        {
          eventType: 'alert.resolved',
          hostId,
          actor: 'system',
          summary: summarizeAlert(alertType, hostId, false),
          details: { alertId: String(openRow.id), alertType },
          createdAt: now,
        },
        client,
      );
    }
  }
}

export async function evaluateAllHostAlerts(now = Date.now(), client = db) {
  const hosts = await listHosts({ limit: 500 }, client);
  for (const host of hosts) {
    await evaluateHostAlerts(host.hostId, now, client);
  }
}

export async function queryAlerts({ hostId, status = 'all', limit = 50 } = {}, client = db) {
  const conditions = [];
  const params = [];

  if (typeof hostId === 'string' && hostId.trim()) {
    params.push(hostId.trim());
    conditions.push(`host_id = $${params.length}`);
  }
  if (status === 'open' || status === 'resolved') {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }

  params.push(limit);
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const sql = `SELECT id, host_id, alert_type, status, opened_at, resolved_at, last_evaluated_at, details
               FROM alerts
               ${whereClause}
               ORDER BY opened_at DESC, id DESC
               LIMIT $${params.length}`;
  const { rows } = await client.query(sql, params);
  return rows.map(mapAlertRow);
}
