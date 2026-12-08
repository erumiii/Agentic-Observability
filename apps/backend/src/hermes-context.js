import { db } from './database.js';
import { getHostMetadata, queryAllHostMetricsWindow } from './storage.js';
import { queryAlerts } from './alert-service.js';

export const DEFAULT_HERMES_WINDOW_MS = 900_000;

export function summarizeMetricWindow(samples) {
  const grouped = new Map();
  for (const sample of samples) {
    let list = grouped.get(sample.name);
    if (!list) {
      list = [];
      grouped.set(sample.name, list);
    }
    list.push(sample);
  }

  const summary = {};
  for (const [metricName, series] of grouped.entries()) {
    series.sort((a, b) => a.timestamp - b.timestamp);
    const values = series.map((s) => s.value);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const sum = values.reduce((acc, v) => acc + v, 0);
    const first = series[0];
    const latest = series[series.length - 1];
    const delta = latest.value - first.value;

    let trend = 'steady';
    if (series.length === 1) trend = 'single';
    else if (delta > 2) trend = 'rising';
    else if (delta < -2) trend = 'falling';

    summary[metricName] = {
      unit: latest.unit,
      count: series.length,
      min,
      max,
      avg: Number((sum / series.length).toFixed(2)),
      latest: latest.value,
      latestTimestamp: latest.timestamp,
      trend,
    };
  }
  return summary;
}

async function queryRemediationHistory(hostId, limit = 10, client = db) {
  const { rows } = await client.query(
    `SELECT id, event_type, host_id, actor, summary, details, created_at
     FROM audit_events
     WHERE host_id = $1 AND event_type LIKE 'remediation.%'
     ORDER BY created_at DESC, id DESC
     LIMIT $2`,
    [hostId, limit],
  );
  return rows.map((row) => ({
    id: String(row.id),
    eventType: row.event_type,
    hostId: row.host_id ?? null,
    actor: row.actor,
    summary: row.summary,
    details: row.details ?? {},
    createdAt: row.created_at instanceof Date ? row.created_at.getTime() : Number(row.created_at),
  }));
}

/**
 * Assemble full incident context for Hermes: raw metrics window (across all metrics,
 * independent of saved dashboard panels), host metadata, recent alerts, and remediation history.
 */
export async function buildHermesContext(
  hostId,
  alert,
  { windowMs = DEFAULT_HERMES_WINDOW_MS, now = Date.now(), client = db } = {},
) {
  const from = now - windowMs;
  const to = now + 1;
  const samples = await queryAllHostMetricsWindow(hostId, from, to, 1000, client);
  const hostMetadata = await getHostMetadata(hostId, client);
  const recentAlerts = await queryAlerts({ hostId, status: 'all', limit: 10 }, client);
  const remediationHistory = await queryRemediationHistory(hostId, 10, client);

  return {
    hostId,
    windowMs,
    evaluatedAt: now,
    alert,
    metricSummary: summarizeMetricWindow(samples),
    hostMetadata,
    recentAlerts,
    remediationHistory,
  };
}
