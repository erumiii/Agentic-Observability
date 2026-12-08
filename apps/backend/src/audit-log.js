import { db } from './database.js';

const events = [];

export function recordAuditEvent(event) {
  events.push(event);
  return event;
}

export function listAuditEvents() {
  return events.slice();
}

function mapAuditRow(row) {
  return {
    id: String(row.id),
    eventType: row.event_type,
    hostId: row.host_id ?? null,
    actor: row.actor,
    summary: row.summary,
    details: row.details ?? {},
    createdAt: row.created_at instanceof Date ? row.created_at.getTime() : Number(row.created_at),
  };
}

export async function persistAuditEvent(
  { eventType, hostId = null, actor, summary, details = {}, createdAt = Date.now() },
  client = db,
) {
  const { rows } = await client.query(
    `INSERT INTO audit_events (event_type, host_id, actor, summary, details, created_at)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6)
     RETURNING id, event_type, host_id, actor, summary, details, created_at`,
    [eventType, hostId, actor, summary, JSON.stringify(details ?? {}), new Date(createdAt)],
  );
  return mapAuditRow(rows[0]);
}

export async function queryAuditEvents({ hostId, limit = 50 } = {}, client = db) {
  const hasHost = typeof hostId === 'string' && hostId.trim().length > 0;
  const sql = hasHost
    ? `SELECT id, event_type, host_id, actor, summary, details, created_at
       FROM audit_events
       WHERE host_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT $2`
    : `SELECT id, event_type, host_id, actor, summary, details, created_at
       FROM audit_events
       ORDER BY created_at DESC, id DESC
       LIMIT $1`;
  const params = hasHost ? [hostId.trim(), limit] : [limit];
  const { rows } = await client.query(sql, params);
  return rows.map(mapAuditRow);
}
