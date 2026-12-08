import { detectAlerts } from './detection.js';
import {
  getHostMetadata,
  listHosts,
  listMetricCatalog,
  metricExists,
  queryMetrics,
  queryMetricsBounded,
  upsertHostMetadata,
} from './storage.js';
import {
  MAX_TIME_RANGE_MS,
  loadDashboardConfig,
  saveDashboardConfig,
  validateDashboardConfig,
} from './dashboard-store.js';
import { evaluateAllHostAlerts, queryAlerts } from './alert-service.js';
import { persistAuditEvent, queryAuditEvents } from './audit-log.js';
import { analyzeAlertById, queryHermesAnalyses } from './hermes-service.js';
import { decideApproval, queryApprovals, requestApprovalForAnalysis } from './approval-service.js';
import {
  claimPendingRemediations,
  executeApprovedRemediation,
  queryRemediations,
  recordRemediationResult,
} from './remediation-service.js';

export const DEFAULT_HOSTS_LIMIT = 100;
export const MAX_HOSTS_LIMIT = 500;
export const DEFAULT_CATALOG_LIMIT = 200;
export const MAX_CATALOG_LIMIT = 500;
export const MAX_SERIES_LIMIT = 1000;
export const DEFAULT_ALERTS_LIMIT = 50;
export const MAX_ALERTS_LIMIT = 200;
export const DEFAULT_AUDIT_LIMIT = 50;
export const MAX_AUDIT_LIMIT = 200;
export const DEFAULT_HERMES_LIMIT = 50;
export const MAX_HERMES_LIMIT = 200;
export const DEFAULT_APPROVALS_LIMIT = 50;
export const MAX_APPROVALS_LIMIT = 200;
export const DEFAULT_REMEDIATIONS_LIMIT = 50;
export const MAX_REMEDIATIONS_LIMIT = 200;

function parseBoundedLimit(raw, defaultLimit, maxLimit, required = false) {
  if (raw === null || raw === undefined || raw === '') {
    if (required) return { ok: false, error: `limit is required and must be between 1 and ${maxLimit}` };
    return { ok: true, value: defaultLimit };
  }
  if (!/^\d+$/.test(String(raw))) {
    return { ok: false, error: `limit must be a positive integer between 1 and ${maxLimit}` };
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > maxLimit) {
    return { ok: false, error: `limit must be between 1 and ${maxLimit}` };
  }
  return { ok: true, value };
}

function parseEpochMs(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (!/^-?\d+$/.test(String(raw))) return null;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || !Number.isFinite(new Date(value).getTime())) return null;
  return value;
}

export async function handleListHosts(searchParams, {
  listHostsFn = listHosts,
  queryFn = queryMetrics,
  now = Date.now,
} = {}) {
  const limitCheck = parseBoundedLimit(searchParams.get('limit'), DEFAULT_HOSTS_LIMIT, MAX_HOSTS_LIMIT);
  if (!limitCheck.ok) {
    return { status: 400, body: { error: limitCheck.error } };
  }

  try {
    const time = now();
    const hosts = await listHostsFn({ limit: limitCheck.value });
    const enriched = [];
    for (const host of hosts) {
      const heartbeats = await queryFn(host.hostId, 'host.heartbeat', time - 30000, time + 1);
      const stale = detectAlerts(heartbeats, time).some((alert) => alert.type === 'missing_heartbeat');
      enriched.push({
        hostId: host.hostId,
        status: stale ? 'stale' : 'healthy',
        lastHeartbeat: host.lastHeartbeat ?? null,
        lastSampleAt: host.lastSampleAt ?? null,
      });
    }
    return { status: 200, body: { hosts: enriched } };
  } catch {
    return { status: 503, body: { error: 'Metrics storage unavailable' } };
  }
}

export async function handleListMetricCatalog(searchParams, {
  listCatalogFn = listMetricCatalog,
} = {}) {
  const limitCheck = parseBoundedLimit(searchParams.get('limit'), DEFAULT_CATALOG_LIMIT, MAX_CATALOG_LIMIT);
  if (!limitCheck.ok) {
    return { status: 400, body: { error: limitCheck.error } };
  }

  const rawHostId = searchParams.get('hostId');
  const hostId = rawHostId !== null && rawHostId.trim() !== '' ? rawHostId.trim() : undefined;

  try {
    const metrics = await listCatalogFn({ hostId, limit: limitCheck.value });
    return { status: 200, body: { metrics } };
  } catch {
    return { status: 503, body: { error: 'Metrics storage unavailable' } };
  }
}

export async function handleQuerySeries(searchParams, {
  metricExistsFn = metricExists,
  queryBoundedFn = queryMetricsBounded,
} = {}) {
  const hostId = searchParams.get('hostId')?.trim();
  const name = searchParams.get('name')?.trim();
  const from = parseEpochMs(searchParams.get('from'));
  const to = parseEpochMs(searchParams.get('to'));
  const limitCheck = parseBoundedLimit(searchParams.get('limit'), null, MAX_SERIES_LIMIT, true);

  if (!hostId || !name || from === null || to === null || from >= to) {
    return { status: 400, body: { error: 'Invalid hostId, name, or time range' } };
  }
  if (to - from > MAX_TIME_RANGE_MS) {
    return { status: 400, body: { error: `Time range cannot exceed ${MAX_TIME_RANGE_MS} ms` } };
  }
  if (!limitCheck.ok) {
    return { status: 400, body: { error: limitCheck.error } };
  }

  try {
    const exists = await metricExistsFn(hostId, name);
    if (!exists) {
      return { status: 404, body: { error: 'Unknown host or metric' } };
    }
    const samples = await queryBoundedFn({
      hostId,
      name,
      from,
      to,
      limit: limitCheck.value,
    });
    return {
      status: 200,
      body: {
        hostId,
        name,
        from,
        to,
        limit: limitCheck.value,
        samples,
      },
    };
  } catch {
    return { status: 503, body: { error: 'Metrics storage unavailable' } };
  }
}

export async function handleGetDashboard({ loadDashboardFn = loadDashboardConfig } = {}) {
  try {
    const config = await loadDashboardFn();
    return { status: 200, body: config };
  } catch {
    return { status: 503, body: { error: 'Dashboard storage unavailable' } };
  }
}

export async function handleSaveDashboard(body, session, {
  metricExistsFn = metricExists,
  saveDashboardFn = saveDashboardConfig,
  persistAuditFn = persistAuditEvent,
  now = Date.now,
} = {}) {
  try {
    const validation = await validateDashboardConfig(body, metricExistsFn);
    if (!validation.valid) {
      return { status: 400, body: { error: validation.error } };
    }
    const saved = await saveDashboardFn(validation.config);
    await persistAuditFn({
      eventType: 'dashboard.saved',
      hostId: null,
      actor: session.username,
      summary: `Saved dashboard configuration (${saved.panels.length} panel${saved.panels.length === 1 ? '' : 's'})`,
      details: { panelCount: saved.panels.length, timeRangeMs: saved.timeRangeMs },
      createdAt: now(),
    });
    return { status: 200, body: saved };
  } catch {
    return { status: 503, body: { error: 'Dashboard storage unavailable' } };
  }
}

export async function handleListAlerts(searchParams, {
  evaluateAllAlertsFn = evaluateAllHostAlerts,
  queryAlertsFn = queryAlerts,
  onAlertOpened = null,
  now = Date.now,
} = {}) {
  const limitCheck = parseBoundedLimit(searchParams.get('limit'), DEFAULT_ALERTS_LIMIT, MAX_ALERTS_LIMIT);
  if (!limitCheck.ok) {
    return { status: 400, body: { error: limitCheck.error } };
  }
  const status = searchParams.get('status') ?? 'all';
  if (status !== 'all' && status !== 'open' && status !== 'resolved') {
    return { status: 400, body: { error: 'status must be all, open, or resolved' } };
  }
  const rawHostId = searchParams.get('hostId');
  const hostId = rawHostId !== null && rawHostId.trim() !== '' ? rawHostId.trim() : undefined;

  try {
    if (typeof onAlertOpened === 'function') {
      await evaluateAllAlertsFn(now(), { onAlertOpened });
    } else {
      await evaluateAllAlertsFn(now());
    }
    const alerts = await queryAlertsFn({ hostId, status, limit: limitCheck.value });
    return { status: 200, body: { alerts } };
  } catch {
    return { status: 503, body: { error: 'Alert storage unavailable' } };
  }
}

export async function handleListAuditEvents(searchParams, {
  queryAuditFn = queryAuditEvents,
} = {}) {
  const limitCheck = parseBoundedLimit(searchParams.get('limit'), DEFAULT_AUDIT_LIMIT, MAX_AUDIT_LIMIT);
  if (!limitCheck.ok) {
    return { status: 400, body: { error: limitCheck.error } };
  }
  const rawHostId = searchParams.get('hostId');
  const hostId = rawHostId !== null && rawHostId.trim() !== '' ? rawHostId.trim() : undefined;

  try {
    const events = await queryAuditFn({ hostId, limit: limitCheck.value });
    return { status: 200, body: { events } };
  } catch {
    return { status: 503, body: { error: 'Audit storage unavailable' } };
  }
}

export async function handleListHermesAnalyses(searchParams, {
  queryAnalysesFn = queryHermesAnalyses,
} = {}) {
  const limitCheck = parseBoundedLimit(searchParams.get('limit'), DEFAULT_HERMES_LIMIT, MAX_HERMES_LIMIT);
  if (!limitCheck.ok) {
    return { status: 400, body: { error: limitCheck.error } };
  }
  const rawHostId = searchParams.get('hostId');
  const hostId = rawHostId !== null && rawHostId.trim() !== '' ? rawHostId.trim() : undefined;
  const rawAlertId = searchParams.get('alertId');
  let alertId;
  if (rawAlertId !== null && rawAlertId.trim() !== '') {
    if (!/^\d+$/.test(rawAlertId.trim())) {
      return { status: 400, body: { error: 'alertId must be a positive integer' } };
    }
    alertId = rawAlertId.trim();
  }

  try {
    const analyses = await queryAnalysesFn({ hostId, alertId, limit: limitCheck.value });
    return { status: 200, body: { analyses } };
  } catch {
    return { status: 503, body: { error: 'Hermes storage unavailable' } };
  }
}

export async function handleAnalyzeAlert(alertId, {
  analyzeAlertFn = analyzeAlertById,
  llmClient = null,
  now = Date.now,
} = {}) {
  if (!/^\d+$/.test(String(alertId ?? ''))) {
    return { status: 400, body: { error: 'Invalid alert id' } };
  }

  try {
    const analysis = await analyzeAlertFn(String(alertId), {
      now: now(),
      ...(llmClient ? { llmClient } : {}),
    });
    if (!analysis) {
      return { status: 404, body: { error: 'Alert not found' } };
    }
    return { status: 201, body: { analysis } };
  } catch {
    return { status: 503, body: { error: 'Hermes analysis unavailable' } };
  }
}

export async function handleGetHostMetadata(hostId, {
  getMetadataFn = getHostMetadata,
} = {}) {
  if (typeof hostId !== 'string' || !hostId.trim()) {
    return { status: 400, body: { error: 'Invalid host ID' } };
  }
  try {
    const metadata = await getMetadataFn(hostId.trim());
    return { status: 200, body: { metadata } };
  } catch {
    return { status: 503, body: { error: 'Metadata storage unavailable' } };
  }
}

const ALLOWED_METADATA_KEYS = new Set(['hostname', 'serviceName', 'environment', 'metadata']);

export async function handleUpsertHostMetadata(hostId, body, session, {
  upsertMetadataFn = upsertHostMetadata,
  persistAuditFn = persistAuditEvent,
  now = Date.now,
} = {}) {
  if (typeof hostId !== 'string' || !hostId.trim()) {
    return { status: 400, body: { error: 'Invalid host ID' } };
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { status: 400, body: { error: 'Metadata payload must be a JSON object' } };
  }
  for (const key of Object.keys(body)) {
    if (!ALLOWED_METADATA_KEYS.has(key)) {
      return { status: 400, body: { error: `Unknown metadata property: ${key}` } };
    }
  }

  const normalizedHostId = hostId.trim();
  const hostname = body.hostname === null || body.hostname === undefined ? null : String(body.hostname).trim() || null;
  const serviceName = body.serviceName === null || body.serviceName === undefined ? null : String(body.serviceName).trim() || null;
  const environment = body.environment === undefined ? 'production' : String(body.environment).trim();
  if (!environment) {
    return { status: 400, body: { error: 'environment must be a non-empty string' } };
  }
  if (body.metadata !== undefined && (body.metadata === null || typeof body.metadata !== 'object' || Array.isArray(body.metadata))) {
    return { status: 400, body: { error: 'metadata must be a JSON object' } };
  }

  try {
    const saved = await upsertMetadataFn({
      hostId: normalizedHostId,
      hostname,
      serviceName,
      environment,
      metadata: body.metadata ?? {},
    });
    await persistAuditFn({
      eventType: 'host.metadata_updated',
      hostId: normalizedHostId,
      actor: session.username,
      summary: `Updated metadata for ${normalizedHostId}${serviceName ? ` (service: ${serviceName})` : ''}`,
      details: { hostname, serviceName, environment },
      createdAt: now(),
    });
    return { status: 200, body: { metadata: saved } };
  } catch {
    return { status: 503, body: { error: 'Metadata storage unavailable' } };
  }
}

const VALID_APPROVAL_STATUSES = new Set(['all', 'pending', 'approved', 'rejected', 'expired']);

export async function handleListApprovals(searchParams, {
  queryApprovalsFn = queryApprovals,
} = {}) {
  const limitCheck = parseBoundedLimit(searchParams.get('limit'), DEFAULT_APPROVALS_LIMIT, MAX_APPROVALS_LIMIT);
  if (!limitCheck.ok) {
    return { status: 400, body: { error: limitCheck.error } };
  }
  const status = searchParams.get('status') ?? 'all';
  if (!VALID_APPROVAL_STATUSES.has(status)) {
    return { status: 400, body: { error: 'status must be all, pending, approved, rejected, or expired' } };
  }
  const rawHostId = searchParams.get('hostId');
  const hostId = rawHostId !== null && rawHostId.trim() !== '' ? rawHostId.trim() : undefined;

  try {
    const approvals = await queryApprovalsFn({ hostId, status, limit: limitCheck.value });
    return { status: 200, body: { approvals } };
  } catch {
    return { status: 503, body: { error: 'Approval storage unavailable' } };
  }
}

export async function handleRequestApproval(body, session, {
  requestApprovalFn = requestApprovalForAnalysis,
  channel = null,
  now = Date.now,
} = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { status: 400, body: { error: 'Approval request payload must be a JSON object' } };
  }
  const rawAnalysisId = body.analysisId;
  if (!/^\d+$/.test(String(rawAnalysisId ?? ''))) {
    return { status: 400, body: { error: 'analysisId must be a positive integer' } };
  }

  try {
    const result = await requestApprovalFn(String(rawAnalysisId), {
      requestedBy: session.username,
      now: now(),
      channel,
    });
    if (!result.ok) {
      return { status: result.status, body: { error: result.error } };
    }
    return { status: result.status, body: { approval: result.approval } };
  } catch {
    return { status: 503, body: { error: 'Approval storage unavailable' } };
  }
}

export async function handleDecideApproval(approvalId, body, session, {
  decideApprovalFn = decideApproval,
  onApproved = null,
  now = Date.now,
} = {}) {
  if (!/^\d+$/.test(String(approvalId ?? ''))) {
    return { status: 400, body: { error: 'Invalid approval id' } };
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { status: 400, body: { error: 'Decision payload must be a JSON object' } };
  }
  if (body.decision !== 'approve' && body.decision !== 'reject') {
    return { status: 400, body: { error: 'decision must be approve or reject' } };
  }

  try {
    const result = await decideApprovalFn(String(approvalId), {
      decision: body.decision,
      decidedBy: session.username,
      note: body.note ?? null,
      now: now(),
      ...(typeof onApproved === 'function' ? { onApproved } : {}),
    });
    if (!result.ok) {
      return { status: result.status, body: { error: result.error } };
    }
    return { status: result.status, body: { approval: result.approval } };
  } catch {
    return { status: 503, body: { error: 'Approval storage unavailable' } };
  }
}

export async function handleTelegramWebhook(reqHeaders, body, {
  telegramChannel = null,
  decideApprovalFn = decideApproval,
  onApproved = null,
  now = Date.now,
} = {}) {
  const secretHeader = reqHeaders?.['x-telegram-bot-api-secret-token'];
  if (!telegramChannel?.verifyWebhookSecret?.(secretHeader)) {
    return { status: 401, body: { error: 'Unauthorized' } };
  }

  const parsed = telegramChannel.parseWebhookUpdate(body);
  if (parsed.unauthorized) {
    return { status: 403, body: { error: 'Forbidden' } };
  }
  if (!parsed.ok) {
    return { status: 200, body: { ok: true, ignored: true, reason: parsed.reason } };
  }

  try {
    const result = await decideApprovalFn(parsed.approvalId, {
      decision: parsed.decision,
      decidedBy: parsed.actor,
      note: parsed.note,
      now: now(),
      ...(typeof onApproved === 'function' ? { onApproved } : {}),
    });
    if (!result.ok) {
      return { status: result.status, body: { error: result.error } };
    }
    return { status: 200, body: { ok: true, approval: result.approval } };
  } catch {
    return { status: 503, body: { error: 'Approval storage unavailable' } };
  }
}

const VALID_REMEDIATION_STATUSES = new Set(['all', 'queued', 'running', 'succeeded', 'failed']);

export async function handleListRemediations(searchParams, {
  queryRemediationsFn = queryRemediations,
} = {}) {
  const limitCheck = parseBoundedLimit(
    searchParams.get('limit'),
    DEFAULT_REMEDIATIONS_LIMIT,
    MAX_REMEDIATIONS_LIMIT,
  );
  if (!limitCheck.ok) {
    return { status: 400, body: { error: limitCheck.error } };
  }
  const status = searchParams.get('status') ?? 'all';
  if (!VALID_REMEDIATION_STATUSES.has(status)) {
    return { status: 400, body: { error: 'status must be all, queued, running, succeeded, or failed' } };
  }
  const rawHostId = searchParams.get('hostId');
  const hostId = rawHostId !== null && rawHostId.trim() !== '' ? rawHostId.trim() : undefined;

  try {
    const executions = await queryRemediationsFn({ hostId, status, limit: limitCheck.value });
    return { status: 200, body: { executions } };
  } catch {
    return { status: 503, body: { error: 'Remediation storage unavailable' } };
  }
}

export async function handleExecuteApproval(approvalId, session, {
  executeRemediationFn = executeApprovedRemediation,
  now = Date.now,
} = {}) {
  if (!/^\d+$/.test(String(approvalId ?? ''))) {
    return { status: 400, body: { error: 'Invalid approval id' } };
  }

  try {
    const result = await executeRemediationFn(String(approvalId), {
      triggeredBy: session.username,
      now: now(),
    });
    if (!result.ok) {
      return { status: result.status, body: { error: result.error } };
    }
    return { status: result.status, body: { execution: result.execution } };
  } catch {
    return { status: 503, body: { error: 'Remediation storage unavailable' } };
  }
}

export async function handleClaimPendingRemediations(searchParams, {
  claimRemediationsFn = claimPendingRemediations,
  now = Date.now,
} = {}) {
  const hostId = searchParams.get('hostId')?.trim();
  if (!hostId) {
    return { status: 400, body: { error: 'hostId is required' } };
  }
  const limitCheck = parseBoundedLimit(searchParams.get('limit'), 10, 50);
  if (!limitCheck.ok) {
    return { status: 400, body: { error: limitCheck.error } };
  }

  try {
    const executions = await claimRemediationsFn(hostId, { now: now(), limit: limitCheck.value });
    return { status: 200, body: { executions } };
  } catch {
    return { status: 503, body: { error: 'Remediation storage unavailable' } };
  }
}

export async function handleRecordRemediationResult(executionId, body, {
  recordResultFn = recordRemediationResult,
  now = Date.now,
} = {}) {
  if (!/^\d+$/.test(String(executionId ?? ''))) {
    return { status: 400, body: { error: 'Invalid execution id' } };
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { status: 400, body: { error: 'Result payload must be a JSON object' } };
  }

  try {
    const result = await recordResultFn(String(executionId), {
      status: body.status,
      exitCode: body.exitCode ?? null,
      stdout: body.stdout ?? '',
      stderr: body.stderr ?? '',
      errorMessage: body.errorMessage ?? null,
      now: now(),
    });
    if (!result.ok) {
      return { status: result.status, body: { error: result.error } };
    }
    return { status: result.status, body: { execution: result.execution } };
  } catch {
    return { status: 503, body: { error: 'Remediation storage unavailable' } };
  }
}
