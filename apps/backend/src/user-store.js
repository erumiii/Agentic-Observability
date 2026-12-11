import { randomBytes } from 'node:crypto';
import { db } from './database.js';

const SETUP_ADVISORY_LOCK_ID = 72839104;
const USERNAME_PATTERN = /^[a-zA-Z0-9._-]+$/;
const SESSION_SECRET_KEY = 'session_secret';

function isPool(client) {
  return Boolean(client && typeof client.connect === 'function' && typeof client.idleCount === 'number');
}

async function withTransaction(client, fn) {
  const conn = isPool(client) ? await client.connect() : client;
  try {
    await conn.query('BEGIN');
    const result = await fn(conn);
    await conn.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await conn.query('ROLLBACK');
    } catch {
      // ignore rollback errors
    }
    throw error;
  } finally {
    if (isPool(client)) {
      conn.release();
    }
  }
}

export function validateUsername(username) {
  if (typeof username !== 'string') {
    return { valid: false, error: 'Username must be a string' };
  }
  const trimmed = username.trim();
  if (trimmed.length < 3 || trimmed.length > 32) {
    return { valid: false, error: 'Username must be between 3 and 32 characters' };
  }
  if (!USERNAME_PATTERN.test(trimmed)) {
    return {
      valid: false,
      error: 'Username may only contain letters, numbers, dots, underscores, and hyphens',
    };
  }
  return { valid: true, username: trimmed };
}

export function validatePassword(password) {
  if (typeof password !== 'string') {
    return { valid: false, error: 'Password must be a string' };
  }
  if (password.length < 8 || password.length > 128) {
    return { valid: false, error: 'Password must be between 8 and 128 characters' };
  }
  return { valid: true, password };
}

function mapUserRow(row) {
  return {
    id: String(row.id),
    username: row.username,
    passwordHash: row.password_hash,
    role: row.role,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : null,
  };
}

export async function countEngineerUsers(client = db) {
  const { rows } = await client.query('SELECT COUNT(*)::int AS total FROM engineer_users');
  return rows[0]?.total ?? 0;
}

export async function findEngineerUserByUsername(username, client = db) {
  if (typeof username !== 'string' || !username.trim()) {
    return null;
  }
  const { rows } = await client.query(
    `SELECT id, username, password_hash, role, created_at
     FROM engineer_users
     WHERE LOWER(username) = LOWER($1)
     LIMIT 1`,
    [username.trim()],
  );
  return rows.length > 0 ? mapUserRow(rows[0]) : null;
}

/**
 * Atomically create the first engineer user under a PostgreSQL advisory transaction lock.
 * Guarantees only one initial account can ever be created via first-run setup.
 */
export async function createInitialEngineerUser({ username, passwordHash, role = 'admin' }, client = db) {
  return withTransaction(client, async (conn) => {
    await conn.query('SELECT pg_advisory_xact_lock($1)', [SETUP_ADVISORY_LOCK_ID]);
    const { rows: countRows } = await conn.query('SELECT COUNT(*)::int AS total FROM engineer_users');
    if ((countRows[0]?.total ?? 0) > 0) {
      return { created: false, reason: 'already_initialized' };
    }
    const { rows } = await conn.query(
      `INSERT INTO engineer_users (username, password_hash, role)
       VALUES ($1, $2, $3)
       RETURNING id, username, password_hash, role, created_at`,
      [username, passwordHash, role],
    );
    return {
      created: true,
      user: mapUserRow(rows[0]),
    };
  });
}

/**
 * Return the persisted session signing secret from auth_settings, generating one atomically if absent.
 */
export async function getOrCreateSessionSecret(client = db) {
  const existing = await client.query(
    'SELECT value FROM auth_settings WHERE key = $1 LIMIT 1',
    [SESSION_SECRET_KEY],
  );
  if (existing.rows.length > 0 && existing.rows[0].value) {
    return existing.rows[0].value;
  }

  const candidate = randomBytes(32).toString('hex');
  await client.query(
    `INSERT INTO auth_settings (key, value)
     VALUES ($1, $2)
     ON CONFLICT (key) DO NOTHING`,
    [SESSION_SECRET_KEY, candidate],
  );
  const { rows } = await client.query(
    'SELECT value FROM auth_settings WHERE key = $1 LIMIT 1',
    [SESSION_SECRET_KEY],
  );
  return rows[0]?.value ?? candidate;
}

export function createPostgresUserStore(client = db) {
  return {
    countUsers: () => countEngineerUsers(client),
    findByUsername: (username) => findEngineerUserByUsername(username, client),
    createInitialUser: (payload) => createInitialEngineerUser(payload, client),
    getOrCreateSessionSecret: () => getOrCreateSessionSecret(client),
  };
}
