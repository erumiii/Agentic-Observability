import { db } from './database.js';
import { detectAlerts } from './detection.js';
import { getLatestMetricSamples, listHosts, queryMetrics } from './storage.js';
import { persistAuditEvent } from './audit-log.js';

export const EVALUATED_ALERT_TYPES = [
  'missing_heartbeat',
  'cpu_high',
  'memory_high',
  'disk_high',
  'service_down',
];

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
  const labels = {
    missing_heartbeat: ['Heartbeat missing for host', 'Heartbeat recovered for host'],
    cpu_high: ['Sustained high CPU utilization detected on', 'CPU utilization recovered on'],
    memory_high: ['Sustained high memory utilization detected on', 'Memory utilization recovered on'],
    disk_high: ['High disk utilization detected on', 'Disk utilization recovered on'],
    service_down: ['Monitored systemd service inactive on', 'Monitored systemd service recovered on'],
  };
  const pair = labels[alertType];
  if (pair) return `${opened ? pair[0] : pair[1]} ${hostId}`;
  return opened ? `Alert ${alertType} opened on ${hostId}` : `Alert ${alertType} resolved on ${hostId}`;
}

function buildAlertDetails(alertType, metricsMap) {
  if (alertType === 'missing_heartbeat') return { windowMs: 30000 };
  if (alertType === 'cpu_high') {
    return { samples: metricsMap.cpu.map((s) => ({ value: s.value, timestamp: s.timestamp })) };
  }
  if (alertType === 'memory_high') {
    return {
      samples: (metricsMap.memUtil.length >= 3 ? metricsMap.memUtil : metricsMap.memUsed)
        .map((s) => ({ value: s.value, unit: s.unit, timestamp: s.timestamp })),
    };
  }
  if (alertType === 'disk_high') {
    return {
      used: metricsMap.diskUsed[0]?.value ?? null,
      total: metricsMap.diskTotal[0]?.value ?? null,
    };
  }
  if (alertType === 'service_down') {
    return { active: metricsMap.service[0]?.value ?? 0 };
  }
  return {};
}

/**
 * Evaluate threshold and heartbeat rules for one host and persist open/resolve transitions
 * without duplicating already-open alerts or audit events.
 */
export async function evaluateHostAlerts(hostId, now = Date.now(), client = db, options = {}) {
  if (client && typeof client.query !== 'function') {
    options = client;
    client = db;
  }
  const { onAlertOpened = null } = options ?? {};

  const heartbeats = await queryMetrics(hostId, 'host.heartbeat', now - 30000, now + 1, client);
  const cpu = await getLatestMetricSamples(hostId, 'cpu.utilization', 3, client);
  const memUtil = await getLatestMetricSamples(hostId, 'memory.utilization', 3, client);
  const memUsed = await getLatestMetricSamples(hostId, 'memory.used', 3, client);
  const memTotal = await getLatestMetricSamples(hostId, 'memory.total', 3, client);
  const diskUsed = await getLatestMetricSamples(hostId, 'disk.used', 1, client);
  const diskTotal = await getLatestMetricSamples(hostId, 'disk.total', 1, client);
  const service = await getLatestMetricSamples(hostId, 'service.active', 1, client);

  const samples = [
    ...heartbeats,
    ...cpu,
    ...memUtil,
    ...memUsed,
    ...memTotal,
    ...diskUsed,
    ...diskTotal,
    ...service,
  ];
  const activeAlerts = detectAlerts(samples, now);
  const activeTypes = new Set(activeAlerts.map((alert) => alert.type));
  const evalDate = new Date(now);
  const metricsMap = { cpu, memUtil, memUsed, diskUsed, diskTotal, service };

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
      const details = buildAlertDetails(alertType, metricsMap);
      const { rows: inserted } = await client.query(
        `INSERT INTO alerts (host_id, alert_type, status, opened_at, last_evaluated_at, details)
         VALUES ($1, $2, 'open', $3, $3, $4::jsonb)
         RETURNING id, host_id, alert_type, status, opened_at, resolved_at, last_evaluated_at, details`,
        [hostId, alertType, evalDate, JSON.stringify(details)],
      );
      const openedAlert = mapAlertRow(inserted[0]);
      await persistAuditEvent(
        {
          eventType: 'alert.opened',
          hostId,
          actor: 'system',
          summary: summarizeAlert(alertType, hostId, true),
          details: { alertId: openedAlert.id, alertType },
          createdAt: now,
        },
        client,
      );
      if (typeof onAlertOpened === 'function') {
        try {
          await onAlertOpened(openedAlert, { now, client });
        } catch (error) {
          await persistAuditEvent(
            {
              eventType: 'pipeline.error',
              hostId,
              actor: 'system',
              summary: `Automated incident pipeline failed for alert #${openedAlert.id}`,
              details: { alertId: openedAlert.id, alertType, error: error?.message ?? 'pipeline_failed' },
              createdAt: now,
            },
            client,
          );
        }
      }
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

export async function evaluateAllHostAlerts(now = Date.now(), client = db, options = {}) {
  if (client && typeof client.query !== 'function') {
    options = client;
    client = db;
  }
  const hosts = await listHosts({ limit: 500 }, client);
  for (const host of hosts) {
    await evaluateHostAlerts(host.hostId, now, client, options);
  }
}

export async function getAlertById(alertId, client = db) {
  const { rows } = await client.query(
    `SELECT id, host_id, alert_type, status, opened_at, resolved_at, last_evaluated_at, details
     FROM alerts
     WHERE id = $1`,
    [alertId],
  );
  return rows.length > 0 ? mapAlertRow(rows[0]) : null;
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

/**
 * Periodically run alert evaluation in the background so stale heartbeats
 * and threshold breaches are persisted even without an open UI tab.
 */
export function startAlertEvaluator({
  intervalMs = 15000,
  evaluate = evaluateAllHostAlerts,
  now = Date.now,
  onError = (err) => console.error('[alert-evaluator] Evaluation failed:', err?.message ?? err),
} = {}) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await evaluate(now());
    } catch (error) {
      onError(error);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  return {
    stop() {
      clearInterval(timer);
    },
  };
}
