import { db } from './database.js';

function mapMetricRow(row) {
  return {
    id: String(row.id),
    hostId: row.host_id,
    name: row.metric_name,
    value: row.value,
    unit: row.unit,
    timestamp: row.timestamp instanceof Date ? row.timestamp.getTime() : Number(row.timestamp),
  };
}

export async function ingestMetric({ hostId, name, value, unit, timestamp }, client = db) {
  const { rows } = await client.query(
    'INSERT INTO metrics (host_id, metric_name, value, unit, timestamp) VALUES ($1, $2, $3, $4, $5) RETURNING id',
    [hostId, name, value, unit, new Date(timestamp)],
  );
  return String(rows[0].id);
}

export async function queryMetrics(hostId, name, from, to, client = db) {
  const { rows } = await client.query(
    'SELECT id, host_id, metric_name, value, unit, timestamp FROM metrics WHERE host_id = $1 AND metric_name = $2 AND timestamp >= $3 AND timestamp < $4 ORDER BY timestamp ASC',
    [hostId, name, new Date(from), new Date(to)],
  );
  return rows.map(mapMetricRow);
}

export async function listHosts({ limit = 100 } = {}, client = db) {
  const { rows } = await client.query(
    `SELECT
       host_id,
       MAX(timestamp) FILTER (WHERE metric_name = 'host.heartbeat') AS last_heartbeat,
       MAX(timestamp) AS last_sample_at
     FROM metrics
     GROUP BY host_id
     ORDER BY host_id ASC
     LIMIT $1`,
    [limit],
  );
  return rows.map((row) => ({
    hostId: row.host_id,
    lastHeartbeat: row.last_heartbeat ? row.last_heartbeat.getTime() : null,
    lastSampleAt: row.last_sample_at ? row.last_sample_at.getTime() : null,
  }));
}

export async function listMetricCatalog({ hostId, limit = 200 } = {}, client = db) {
  const hasHost = typeof hostId === 'string' && hostId.trim().length > 0;
  const sql = hasHost
    ? `SELECT DISTINCT host_id, metric_name, unit
       FROM metrics
       WHERE host_id = $1
       ORDER BY host_id ASC, metric_name ASC, unit ASC
       LIMIT $2`
    : `SELECT DISTINCT host_id, metric_name, unit
       FROM metrics
       ORDER BY host_id ASC, metric_name ASC, unit ASC
       LIMIT $1`;
  const params = hasHost ? [hostId.trim(), limit] : [limit];
  const { rows } = await client.query(sql, params);
  return rows.map((row) => ({
    hostId: row.host_id,
    name: row.metric_name,
    unit: row.unit,
  }));
}

export async function metricExists(hostId, name, client = db) {
  const { rows } = await client.query(
    'SELECT 1 FROM metrics WHERE host_id = $1 AND metric_name = $2 LIMIT 1',
    [hostId, name],
  );
  return rows.length > 0;
}

export async function queryMetricsBounded({ hostId, name, from, to, limit }, client = db) {
  const { rows } = await client.query(
    `SELECT id, host_id, metric_name, value, unit, timestamp
     FROM metrics
     WHERE host_id = $1 AND metric_name = $2 AND timestamp >= $3 AND timestamp < $4
     ORDER BY timestamp ASC, id ASC
     LIMIT $5`,
    [hostId, name, new Date(from), new Date(to), limit],
  );
  return rows.map(mapMetricRow);
}

export async function getLatestMetricSamples(hostId, name, limit, client = db) {
  const { rows } = await client.query(
    `SELECT id, host_id, metric_name, value, unit, timestamp
     FROM metrics
     WHERE host_id = $1 AND metric_name = $2
     ORDER BY timestamp DESC, id DESC
     LIMIT $3`,
    [hostId, name, limit],
  );
  return rows.map(mapMetricRow);
}

/**
 * Direct raw-metrics window query for Hermes across all metric names for a host.
 * Intentionally independent of any engineer's saved dashboard configuration.
 */
export async function queryAllHostMetricsWindow(hostId, from, to, limit = 1000, client = db) {
  const { rows } = await client.query(
    `SELECT id, host_id, metric_name, value, unit, timestamp
     FROM metrics
     WHERE host_id = $1 AND timestamp >= $2 AND timestamp < $3
     ORDER BY timestamp ASC, id ASC
     LIMIT $4`,
    [hostId, new Date(from), new Date(to), limit],
  );
  return rows.map(mapMetricRow);
}

function mapHostMetadataRow(row) {
  return {
    hostId: row.host_id,
    hostname: row.hostname ?? null,
    serviceName: row.service_name ?? null,
    environment: row.environment ?? 'production',
    metadata: row.metadata ?? {},
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : null,
  };
}

export async function getHostMetadata(hostId, client = db) {
  const { rows } = await client.query(
    `SELECT host_id, hostname, service_name, environment, metadata, updated_at
     FROM host_metadata
     WHERE host_id = $1`,
    [hostId],
  );
  if (rows.length === 0) {
    return {
      hostId,
      hostname: hostId,
      serviceName: null,
      environment: 'production',
      metadata: {},
      updatedAt: null,
    };
  }
  return mapHostMetadataRow(rows[0]);
}

export async function upsertHostMetadata(
  { hostId, hostname = null, serviceName = null, environment = 'production', metadata = {} },
  client = db,
) {
  const { rows } = await client.query(
    `INSERT INTO host_metadata (host_id, hostname, service_name, environment, metadata, updated_at)
     VALUES ($1, $2, $3, $4, $5::jsonb, NOW())
     ON CONFLICT (host_id) DO UPDATE
       SET hostname = EXCLUDED.hostname,
           service_name = EXCLUDED.service_name,
           environment = EXCLUDED.environment,
           metadata = EXCLUDED.metadata,
           updated_at = NOW()
     RETURNING host_id, hostname, service_name, environment, metadata, updated_at`,
    [hostId, hostname, serviceName, environment, JSON.stringify(metadata ?? {})],
  );
  return mapHostMetadataRow(rows[0]);
}

export async function checkDatabaseReady(client = db) {
  await client.query('SELECT 1');
  return true;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Delete expired metric samples older than retentionDays.
 * Never touches alerts, analyses, approvals, remediations, or audit_events.
 */
export async function pruneOldMetrics({ retentionDays = 30, now = Date.now() } = {}, client = db) {
  if (!Number.isFinite(retentionDays) || retentionDays < 1) {
    throw new Error('retentionDays must be >= 1');
  }
  const cutoff = new Date(now - retentionDays * MS_PER_DAY);
  const { rowCount } = await client.query('DELETE FROM metrics WHERE timestamp < $1', [cutoff]);
  return rowCount ?? 0;
}
