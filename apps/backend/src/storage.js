import { db } from './database.js';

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
  return rows.map((row) => ({ id: String(row.id), hostId: row.host_id, name: row.metric_name, value: row.value, unit: row.unit, timestamp: row.timestamp.getTime() }));
}
