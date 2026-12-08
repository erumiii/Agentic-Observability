import { db } from './database.js';
import { WHITELIST_ACTIONS } from './hermes.js';
import { persistAuditEvent } from './audit-log.js';

const WHITELIST_SET = new Set(WHITELIST_ACTIONS);
export const DEFAULT_APPROVAL_TTL_MS = 30 * 60 * 1000;

function mapApprovalRow(row) {
  return {
    id: String(row.id),
    analysisId: row.analysis_id !== null && row.analysis_id !== undefined ? String(row.analysis_id) : null,
    alertId: row.alert_id !== null && row.alert_id !== undefined ? String(row.alert_id) : null,
    hostId: row.host_id,
    action: row.action,
    targetService: row.target_service ?? null,
    diagnosis: row.diagnosis,
    status: row.status,
    channel: row.channel,
    channelMessageId: row.channel_message_id ?? null,
    requestedBy: row.requested_by,
    decidedBy: row.decided_by ?? null,
    decisionNote: row.decision_note ?? null,
    requestedAt: row.requested_at instanceof Date ? row.requested_at.getTime() : Number(row.requested_at),
    decidedAt: row.decided_at ? row.decided_at.getTime() : null,
    expiresAt: row.expires_at instanceof Date ? row.expires_at.getTime() : Number(row.expires_at),
  };
}

export async function getApprovalById(approvalId, client = db) {
  const { rows } = await client.query(
    `SELECT id, analysis_id, alert_id, host_id, action, target_service, diagnosis,
            status, channel, channel_message_id, requested_by, decided_by, decision_note,
            requested_at, decided_at, expires_at
     FROM approval_requests
     WHERE id = $1`,
    [approvalId],
  );
  return rows.length > 0 ? mapApprovalRow(rows[0]) : null;
}

export async function queryApprovals({ hostId, status = 'all', limit = 50 } = {}, client = db) {
  const conditions = [];
  const params = [];

  if (typeof hostId === 'string' && hostId.trim()) {
    params.push(hostId.trim());
    conditions.push(`host_id = $${params.length}`);
  }
  if (status === 'pending' || status === 'approved' || status === 'rejected' || status === 'expired') {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }

  params.push(limit);
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await client.query(
    `SELECT id, analysis_id, alert_id, host_id, action, target_service, diagnosis,
            status, channel, channel_message_id, requested_by, decided_by, decision_note,
            requested_at, decided_at, expires_at
     FROM approval_requests
     ${whereClause}
     ORDER BY requested_at DESC, id DESC
     LIMIT $${params.length}`,
    params,
  );
  return rows.map(mapApprovalRow);
}

/**
 * Create a persisted approval request from a Hermes analysis and optionally deliver
 * the approval prompt to the configured chat channel (Telegram).
 */
export async function requestApprovalForAnalysis(
  analysisId,
  { requestedBy, ttlMs = DEFAULT_APPROVAL_TTL_MS, now = Date.now(), channel = null, client = db } = {},
) {
  const { rows: analysisRows } = await client.query(
    `SELECT id, alert_id, host_id, alert_type, diagnosis, recommended_action, target_service
     FROM hermes_analyses
     WHERE id = $1`,
    [analysisId],
  );
  if (analysisRows.length === 0) {
    return { ok: false, status: 404, error: 'Hermes analysis not found' };
  }

  const analysis = analysisRows[0];
  if (!analysis.recommended_action || !WHITELIST_SET.has(analysis.recommended_action)) {
    return { ok: false, status: 400, error: 'Analysis has no whitelisted remediation action' };
  }

  const requestedAt = new Date(now);
  const expiresAt = new Date(now + ttlMs);

  const { rows: existingPending } = await client.query(
    `SELECT id
     FROM approval_requests
     WHERE analysis_id = $1 AND status = 'pending' AND expires_at > $2
     LIMIT 1`,
    [analysis.id, requestedAt],
  );
  if (existingPending.length > 0) {
    return { ok: false, status: 409, error: 'Pending approval already exists for this analysis' };
  }

  const channelName = channel?.name ?? 'telegram';
  const { rows: inserted } = await client.query(
    `INSERT INTO approval_requests (
       analysis_id, alert_id, host_id, action, target_service, diagnosis,
       status, channel, requested_by, requested_at, expires_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7, $8, $9, $10)
     RETURNING id, analysis_id, alert_id, host_id, action, target_service, diagnosis,
               status, channel, channel_message_id, requested_by, decided_by, decision_note,
               requested_at, decided_at, expires_at`,
    [
      analysis.id,
      analysis.alert_id,
      analysis.host_id,
      analysis.recommended_action,
      analysis.target_service,
      analysis.diagnosis,
      channelName,
      requestedBy,
      requestedAt,
      expiresAt,
    ],
  );

  let approval = mapApprovalRow(inserted[0]);

  await persistAuditEvent(
    {
      eventType: 'approval.requested',
      hostId: approval.hostId,
      actor: requestedBy,
      summary: `Requested human approval #${approval.id} for ${approval.action} on ${approval.hostId}`,
      details: {
        approvalId: approval.id,
        analysisId: approval.analysisId,
        action: approval.action,
        channel: approval.channel,
      },
      createdAt: now,
    },
    client,
  );

  if (channel?.isConfigured?.()) {
    try {
      const sent = await channel.sendApprovalRequest(approval);
      const messageId = sent?.messageId ?? null;
      if (messageId) {
        await client.query(
          'UPDATE approval_requests SET channel_message_id = $2 WHERE id = $1',
          [approval.id, messageId],
        );
        approval = { ...approval, channelMessageId: messageId };
      }
      await persistAuditEvent(
        {
          eventType: 'approval.notified',
          hostId: approval.hostId,
          actor: 'system',
          summary: `Sent approval request #${approval.id} to ${approval.channel}`,
          details: { approvalId: approval.id, channel: approval.channel, channelMessageId: messageId },
          createdAt: now,
        },
        client,
      );
    } catch (error) {
      await persistAuditEvent(
        {
          eventType: 'approval.notify_failed',
          hostId: approval.hostId,
          actor: 'system',
          summary: `Failed to deliver approval request #${approval.id} via ${approval.channel}`,
          details: { approvalId: approval.id, channel: approval.channel, error: error?.message ?? 'delivery_failed' },
          createdAt: now,
        },
        client,
      );
    }
  }

  return { ok: true, status: 201, approval };
}

/**
 * Record an approve/reject decision against a pending approval request.
 */
export async function decideApproval(
  approvalId,
  { decision, decidedBy, note = null, now = Date.now(), onApproved = null, client = db } = {},
) {
  if (decision !== 'approve' && decision !== 'reject') {
    return { ok: false, status: 400, error: 'decision must be approve or reject' };
  }

  const current = await getApprovalById(approvalId, client);
  if (!current) {
    return { ok: false, status: 404, error: 'Approval request not found' };
  }
  if (current.status !== 'pending') {
    return { ok: false, status: 409, error: `Approval request is already ${current.status}` };
  }

  if (current.expiresAt <= now) {
    await client.query(
      `UPDATE approval_requests SET status = 'expired' WHERE id = $1`,
      [current.id],
    );
    await persistAuditEvent(
      {
        eventType: 'approval.expired',
        hostId: current.hostId,
        actor: 'system',
        summary: `Approval request #${current.id} expired before decision`,
        details: { approvalId: current.id, action: current.action },
        createdAt: now,
      },
      client,
    );
    return { ok: false, status: 409, error: 'Approval request has expired' };
  }

  const nextStatus = decision === 'approve' ? 'approved' : 'rejected';
  const normalizedNote = typeof note === 'string' && note.trim() ? note.trim() : null;
  const decidedAt = new Date(now);

  const { rows } = await client.query(
    `UPDATE approval_requests
     SET status = $2,
         decided_by = $3,
         decision_note = $4,
         decided_at = $5
     WHERE id = $1
     RETURNING id, analysis_id, alert_id, host_id, action, target_service, diagnosis,
               status, channel, channel_message_id, requested_by, decided_by, decision_note,
               requested_at, decided_at, expires_at`,
    [current.id, nextStatus, decidedBy, normalizedNote, decidedAt],
  );
  const updated = mapApprovalRow(rows[0]);

  await persistAuditEvent(
    {
      eventType: `approval.${nextStatus}`,
      hostId: updated.hostId,
      actor: decidedBy,
      summary: `Approval #${updated.id} ${nextStatus} by ${decidedBy} (${updated.action})`,
      details: {
        approvalId: updated.id,
        action: updated.action,
        note: normalizedNote,
      },
      createdAt: now,
    },
    client,
  );

  if (updated.status === 'approved' && typeof onApproved === 'function') {
    try {
      await onApproved(updated, { now, client });
    } catch (error) {
      await persistAuditEvent(
        {
          eventType: 'pipeline.error',
          hostId: updated.hostId,
          actor: 'system',
          summary: `Automated execution queue failed for approval #${updated.id}`,
          details: { approvalId: updated.id, error: error?.message ?? 'pipeline_failed' },
          createdAt: now,
        },
        client,
      );
    }
  }

  return { ok: true, status: 200, approval: updated };
}
