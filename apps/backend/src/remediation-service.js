import { db } from './database.js';
import { canExecuteRemediation } from './approval.js';
import { getApprovalById } from './approval-service.js';
import { persistAuditEvent } from './audit-log.js';
import { getHostMetadata } from './storage.js';
import { resolveWhitelistedCommand } from '../../collector/src/remediation-executor.js';

function mapExecutionRow(row) {
  return {
    id: String(row.id),
    approvalId: String(row.approval_id),
    hostId: row.host_id,
    action: row.action,
    targetService: row.target_service ?? null,
    status: row.status,
    commandSummary: row.command_summary,
    stdout: row.stdout ?? null,
    stderr: row.stderr ?? null,
    exitCode: row.exit_code !== null && row.exit_code !== undefined ? Number(row.exit_code) : null,
    errorMessage: row.error_message ?? null,
    requestedBy: row.requested_by,
    startedAt: row.started_at ? row.started_at.getTime() : null,
    finishedAt: row.finished_at ? row.finished_at.getTime() : null,
    createdAt: row.created_at instanceof Date ? row.created_at.getTime() : Number(row.created_at),
  };
}

export async function getRemediationById(executionId, client = db) {
  const { rows } = await client.query(
    `SELECT id, approval_id, host_id, action, target_service, status, command_summary,
            stdout, stderr, exit_code, error_message, requested_by, started_at, finished_at, created_at
     FROM remediation_executions
     WHERE id = $1`,
    [executionId],
  );
  return rows.length > 0 ? mapExecutionRow(rows[0]) : null;
}

export async function queryRemediations({ hostId, status = 'all', limit = 50 } = {}, client = db) {
  const conditions = [];
  const params = [];

  if (typeof hostId === 'string' && hostId.trim()) {
    params.push(hostId.trim());
    conditions.push(`host_id = $${params.length}`);
  }
  if (status === 'queued' || status === 'running' || status === 'succeeded' || status === 'failed') {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }

  params.push(limit);
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await client.query(
    `SELECT id, approval_id, host_id, action, target_service, status, command_summary,
            stdout, stderr, exit_code, error_message, requested_by, started_at, finished_at, created_at
     FROM remediation_executions
     ${whereClause}
     ORDER BY created_at DESC, id DESC
     LIMIT $${params.length}`,
    params,
  );
  return rows.map(mapExecutionRow);
}

/**
 * Queue (or immediately run with an injected executor) an approved whitelisted remediation.
 * Blocks unapproved/rejected/expired approvals with 403 and records an audit event.
 */
export async function executeApprovedRemediation(
  approvalId,
  { triggeredBy, now = Date.now(), executor = null, client = db } = {},
) {
  const approval = await getApprovalById(approvalId, client);
  if (!approval) {
    return { ok: false, status: 404, error: 'Approval request not found' };
  }

  const gate = canExecuteRemediation(approval);
  if (!gate.allowed) {
    await persistAuditEvent(
      {
        eventType: 'remediation.blocked',
        hostId: approval.hostId,
        actor: triggeredBy,
        summary: `Blocked remediation execution for approval #${approval.id} (${gate.reason})`,
        details: { approvalId: approval.id, action: approval.action, reason: gate.reason },
        createdAt: now,
      },
      client,
    );
    return { ok: false, status: 403, error: `Execution blocked: ${gate.reason}` };
  }

  let targetService = approval.targetService;
  if (!targetService) {
    const meta = await getHostMetadata(approval.hostId, client);
    targetService = meta.serviceName;
  }

  const resolved = resolveWhitelistedCommand({ action: approval.action, targetService });
  if (!resolved.ok) {
    return { ok: false, status: 400, error: resolved.error };
  }

  const { rows: existing } = await client.query(
    'SELECT id FROM remediation_executions WHERE approval_id = $1 LIMIT 1',
    [approval.id],
  );
  if (existing.length > 0) {
    return { ok: false, status: 409, error: 'Remediation already queued or executed for this approval' };
  }

  const createdAt = new Date(now);
  const { rows: inserted } = await client.query(
    `INSERT INTO remediation_executions (
       approval_id, host_id, action, target_service, status, command_summary, requested_by, created_at
     )
     VALUES ($1, $2, $3, $4, 'queued', $5, $6, $7)
     RETURNING id, approval_id, host_id, action, target_service, status, command_summary,
               stdout, stderr, exit_code, error_message, requested_by, started_at, finished_at, created_at`,
    [approval.id, approval.hostId, approval.action, targetService, resolved.summary, triggeredBy, createdAt],
  );
  let execution = mapExecutionRow(inserted[0]);

  await persistAuditEvent(
    {
      eventType: 'remediation.queued',
      hostId: execution.hostId,
      actor: triggeredBy,
      summary: `Queued whitelisted remediation #${execution.id}: ${execution.commandSummary}`,
      details: {
        executionId: execution.id,
        approvalId: execution.approvalId,
        action: execution.action,
        targetService: execution.targetService,
      },
      createdAt: now,
    },
    client,
  );

  if (typeof executor === 'function') {
    const startedAt = new Date(now);
    await client.query(
      `UPDATE remediation_executions SET status = 'running', started_at = $2 WHERE id = $1`,
      [execution.id, startedAt],
    );
    await persistAuditEvent(
      {
        eventType: 'remediation.started',
        hostId: execution.hostId,
        actor: 'collector',
        summary: `Started remediation #${execution.id}: ${execution.commandSummary}`,
        details: { executionId: execution.id, approvalId: execution.approvalId },
        createdAt: now,
      },
      client,
    );
    const outcome = await executor({
      action: execution.action,
      targetService: execution.targetService,
    });
    const recorded = await recordRemediationResult(execution.id, {
      status: outcome.status,
      exitCode: outcome.exitCode ?? null,
      stdout: outcome.stdout ?? '',
      stderr: outcome.stderr ?? '',
      errorMessage: outcome.errorMessage ?? null,
      now,
      client,
    });
    if (recorded.ok) execution = recorded.execution;
  }

  return { ok: true, status: 201, execution };
}

/**
 * Claim queued remediations for a collector host so each execution runs at most once.
 */
export async function claimPendingRemediations(
  hostId,
  { now = Date.now(), limit = 10, client = db } = {},
) {
  const { rows: queued } = await client.query(
    `SELECT id
     FROM remediation_executions
     WHERE host_id = $1 AND status = 'queued'
     ORDER BY created_at ASC, id ASC
     LIMIT $2`,
    [hostId, limit],
  );

  const claimed = [];
  const startedAt = new Date(now);

  for (const item of queued) {
    const { rows: updated } = await client.query(
      `UPDATE remediation_executions
       SET status = 'running', started_at = $2
       WHERE id = $1 AND status = 'queued'
       RETURNING id, approval_id, host_id, action, target_service, status, command_summary,
                 stdout, stderr, exit_code, error_message, requested_by, started_at, finished_at, created_at`,
      [item.id, startedAt],
    );
    if (updated.length > 0) {
      const execution = mapExecutionRow(updated[0]);
      await persistAuditEvent(
        {
          eventType: 'remediation.started',
          hostId: execution.hostId,
          actor: 'collector',
          summary: `Started remediation #${execution.id}: ${execution.commandSummary}`,
          details: { executionId: execution.id, approvalId: execution.approvalId },
          createdAt: now,
        },
        client,
      );
      claimed.push(execution);
    }
  }

  return claimed;
}

/**
 * Record the final succeeded/failed outcome of a remediation execution and audit it.
 */
export async function recordRemediationResult(
  executionId,
  { status, exitCode = null, stdout = null, stderr = null, errorMessage = null, now = Date.now(), client = db } = {},
) {
  if (status !== 'succeeded' && status !== 'failed') {
    return { ok: false, status: 400, error: 'status must be succeeded or failed' };
  }

  const current = await getRemediationById(executionId, client);
  if (!current) {
    return { ok: false, status: 404, error: 'Remediation execution not found' };
  }
  if (current.status === 'succeeded' || current.status === 'failed') {
    return { ok: false, status: 409, error: `Remediation execution already ${current.status}` };
  }

  const finishedAt = new Date(now);
  const normalizedCode = Number.isInteger(exitCode) ? exitCode : null;
  const { rows } = await client.query(
    `UPDATE remediation_executions
     SET status = $2,
         exit_code = $3,
         stdout = $4,
         stderr = $5,
         error_message = $6,
         finished_at = $7
     WHERE id = $1
     RETURNING id, approval_id, host_id, action, target_service, status, command_summary,
               stdout, stderr, exit_code, error_message, requested_by, started_at, finished_at, created_at`,
    [current.id, status, normalizedCode, stdout ?? '', stderr ?? '', errorMessage ?? null, finishedAt],
  );
  const execution = mapExecutionRow(rows[0]);

  await persistAuditEvent(
    {
      eventType: `remediation.${status}`,
      hostId: execution.hostId,
      actor: 'collector',
      summary:
        status === 'succeeded'
          ? `Remediation #${execution.id} succeeded (${execution.commandSummary})`
          : `Remediation #${execution.id} failed (${execution.commandSummary}): ${execution.errorMessage || 'non-zero exit'}`,
      details: {
        executionId: execution.id,
        approvalId: execution.approvalId,
        action: execution.action,
        exitCode: execution.exitCode,
        errorMessage: execution.errorMessage,
      },
      createdAt: now,
    },
    client,
  );

  return { ok: true, status: 200, execution };
}
