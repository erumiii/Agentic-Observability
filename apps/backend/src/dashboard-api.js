import { detectAlerts } from './detection.js';
import {
  listHosts,
  listMetricCatalog,
  metricExists,
  queryMetrics,
  queryMetricsBounded,
} from './storage.js';
import {
  MAX_TIME_RANGE_MS,
  loadDashboardConfig,
  saveDashboardConfig,
  validateDashboardConfig,
} from './dashboard-store.js';
import { evaluateAllHostAlerts, queryAlerts } from './alert-service.js';
import { persistAuditEvent, queryAuditEvents } from './audit-log.js';

export const DEFAULT_HOSTS_LIMIT = 100;
export const MAX_HOSTS_LIMIT = 500;
export const DEFAULT_CATALOG_LIMIT = 200;
export const MAX_CATALOG_LIMIT = 500;
export const MAX_SERIES_LIMIT = 1000;
export const DEFAULT_ALERTS_LIMIT = 50;
export const MAX_ALERTS_LIMIT = 200;
export const DEFAULT_AUDIT_LIMIT = 50;
export const MAX_AUDIT_LIMIT = 200;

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
    await evaluateAllAlertsFn(now());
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
