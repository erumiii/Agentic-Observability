import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { applyMigrations } from '../src/migrate.js';
import { createMetricsServer } from '../src/server.js';
import { hashPassword, verifyPassword, verifySetupToken } from '../src/auth.js';
import { createInitialEngineerUser, createPostgresUserStore } from '../src/user-store.js';

function createInMemoryUserStore() {
  const users = [];
  let sessionSecret = null;
  let nextId = 1;
  return {
    users,
    countUsers: async () => users.length,
    findByUsername: async (username) =>
      users.find((u) => u.username.toLowerCase() === String(username ?? '').trim().toLowerCase()) ?? null,
    createInitialUser: async ({ username, passwordHash, role = 'admin' }) => {
      if (users.length > 0) {
        return { created: false, reason: 'already_initialized' };
      }
      const user = {
        id: String(nextId++),
        username,
        passwordHash,
        role,
        createdAt: new Date().toISOString(),
      };
      users.push(user);
      return { created: true, user };
    },
    getOrCreateSessionSecret: async () => {
      if (!sessionSecret) sessionSecret = 'in-memory-session-secret-0123456789abcdef';
      return sessionSecret;
    },
  };
}

async function startSetupServer({ userStore = createInMemoryUserStore(), setupToken = 'one-time-setup-token', dashboardPassword = '' } = {}) {
  const auditEvents = [];
  const server = createMetricsServer({
    token: 'collector-secret-token',
    dashboardPassword,
    userStore,
    setupToken,
    listHostsFn: async () => [],
    listCatalogFn: async () => [],
    loadDashboardFn: async () => ({ timeRangeMs: 900000, panels: [], updatedAt: null }),
    saveDashboardFn: async (cfg) => ({ ...cfg, updatedAt: '2026-12-11T00:00:00.000Z' }),
    metricExistsFn: async () => true,
    evaluateAllAlertsFn: async () => {},
    queryAlertsFn: async () => [],
    persistAuditFn: async (ev) => {
      const saved = { id: String(auditEvents.length + 1), ...ev };
      auditEvents.push(saved);
      return saved;
    },
    queryAuditFn: async () => auditEvents,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    auditEvents,
    userStore,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test('hashPassword and verifyPassword use random salt scrypt and verifySetupToken fails closed', async () => {
  const hash1 = await hashPassword('StrongPass!123');
  const hash2 = await hashPassword('StrongPass!123');
  assert.notEqual(hash1, hash2);
  assert.match(hash1, /^scrypt\$16384\$8\$1\$[0-9a-f]+\$[0-9a-f]+$/);
  assert.equal(await verifyPassword('StrongPass!123', hash1), true);
  assert.equal(await verifyPassword('WrongPass!123', hash1), false);
  assert.equal(await verifyPassword('StrongPass!123', 'malformed-hash'), false);

  assert.equal(verifySetupToken('abc', 'abc'), true);
  assert.equal(verifySetupToken('abc', 'def'), false);
  assert.equal(verifySetupToken('abc', ''), false);
});

test('first-run setup validates token/input, creates initial user once, locks permanently, and isolates collector token', async () => {
  const srv = await startSetupServer({ setupToken: 'initial-bootstrap-token' });
  try {
    const preSession = await fetch(`${srv.baseUrl}/auth/session`);
    assert.equal(preSession.status, 200);
    assert.deepEqual(await preSession.json(), { authenticated: false, needsSetup: true });

    const preLogin = await fetch(`${srv.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'Password123!' }),
    });
    assert.equal(preLogin.status, 403);

    const badToken = await fetch(`${srv.baseUrl}/auth/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ setupToken: 'wrong-token', username: 'alice', password: 'Password123!' }),
    });
    assert.equal(badToken.status, 401);

    const shortPass = await fetch(`${srv.baseUrl}/auth/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ setupToken: 'initial-bootstrap-token', username: 'alice', password: 'short' }),
    });
    assert.equal(shortPass.status, 400);

    const badUsername = await fetch(`${srv.baseUrl}/auth/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ setupToken: 'initial-bootstrap-token', username: 'bad user!', password: 'Password123!' }),
    });
    assert.equal(badUsername.status, 400);

    const setupRes = await fetch(`${srv.baseUrl}/auth/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ setupToken: 'initial-bootstrap-token', username: 'alice.ops', password: 'Password123!' }),
    });
    assert.equal(setupRes.status, 201);
    const setupBody = await setupRes.json();
    assert.deepEqual(setupBody, { authenticated: true, username: 'alice.ops', needsSetup: false });
    const setupCookie = setupRes.headers.get('set-cookie');
    assert.ok(setupCookie);
    assert.match(setupCookie, /obs_session=/);
    assert.match(setupCookie, /HttpOnly/);
    assert.match(setupCookie, /SameSite=Strict/);

    assert.equal(srv.auditEvents.length, 1);
    assert.equal(srv.auditEvents[0].eventType, 'auth.setup_completed');
    assert.equal(srv.auditEvents[0].actor, 'alice.ops');

    // Setup must remain permanently locked once the first account exists.
    const secondSetup = await fetch(`${srv.baseUrl}/auth/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ setupToken: 'initial-bootstrap-token', username: 'attacker', password: 'Password123!' }),
    });
    assert.equal(secondSetup.status, 403);

    const postSession = await fetch(`${srv.baseUrl}/auth/session`);
    assert.deepEqual(await postSession.json(), { authenticated: false, needsSetup: false });

    const collectorBlocked = await fetch(`${srv.baseUrl}/api/dashboard`, {
      headers: { authorization: 'Bearer collector-secret-token' },
    });
    assert.equal(collectorBlocked.status, 401);

    const badLogin = await fetch(`${srv.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'alice.ops', password: 'WrongPassword!' }),
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await fetch(`${srv.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'alice.ops', password: 'Password123!' }),
    });
    assert.equal(goodLogin.status, 200);
    const loginCookie = goodLogin.headers.get('set-cookie').split(';')[0];

    const apiOk = await fetch(`${srv.baseUrl}/api/dashboard`, {
      headers: { cookie: loginCookie },
    });
    assert.equal(apiOk.status, 200);
  } finally {
    await srv.close();
  }
});

test(
  'PostgreSQL enforces atomic single-account setup, persists session_secret, and supports setup -> logout -> login across connections',
  { skip: !process.env.TEST_DATABASE_URL && 'Set TEST_DATABASE_URL to run the PostgreSQL integration test' },
  async () => {
    const schemaName = `setup_test_${randomUUID().replaceAll('-', '')}`;
    const open = async () => {
      const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
      await client.connect();
      await client.query(`SET search_path TO ${schemaName}`);
      return client;
    };

    const setup = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
    await setup.connect();
    try {
      await setup.query(`CREATE SCHEMA ${schemaName}`);
      const conn1 = await open();
      const conn2 = await open();
      try {
        await applyMigrations(conn1);

        const hashA = await hashPassword('FirstPass!123');
        const hashB = await hashPassword('SecondPass!123');

        // Race two initial user inserts across separate connections.
        const [resA, resB] = await Promise.all([
          createInitialEngineerUser({ username: 'lead-ops', passwordHash: hashA }, conn1),
          createInitialEngineerUser({ username: 'second-ops', passwordHash: hashB }, conn2),
        ]);
        const winners = [resA, resB].filter((r) => r.created);
        const losers = [resA, resB].filter((r) => !r.created);
        assert.equal(winners.length, 1);
        assert.equal(losers.length, 1);
        assert.equal(losers[0].reason, 'already_initialized');

        const store1 = createPostgresUserStore(conn1);
        const store2 = createPostgresUserStore(conn2);
        const secret1 = await store1.getOrCreateSessionSecret();
        const secret2 = await store2.getOrCreateSessionSecret();
        assert.ok(secret1.length >= 32);
        assert.equal(secret1, secret2);
      } finally {
        await conn1.end();
        await conn2.end();
      }

      // Full HTTP setup -> logout -> login -> /api/dashboard on a fresh schema
      const freshSchema = `setup_http_${randomUUID().replaceAll('-', '')}`;
      await setup.query(`CREATE SCHEMA ${freshSchema}`);
      const httpConn = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
      await httpConn.connect();
      try {
        await httpConn.query(`SET search_path TO ${freshSchema}`);
        await applyMigrations(httpConn);

        const srv1 = await startSetupServer({
          userStore: createPostgresUserStore(httpConn),
          setupToken: 'pg-one-time-token',
        });
        let loginCookie;
        try {
          const setupRes = await fetch(`${srv1.baseUrl}/auth/setup`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              setupToken: 'pg-one-time-token',
              username: 'sre-admin',
              password: 'PgPassword!999',
            }),
          });
          assert.equal(setupRes.status, 201);
          const sessionCookie = setupRes.headers.get('set-cookie').split(';')[0];

          const dashBeforeLogout = await fetch(`${srv1.baseUrl}/api/dashboard`, {
            headers: { cookie: sessionCookie },
          });
          assert.equal(dashBeforeLogout.status, 200);
        } finally {
          await srv1.close();
        }

        // Simulate server restart using a second server instance with empty in-memory cache.
        const srv2 = await startSetupServer({
          userStore: createPostgresUserStore(httpConn),
          setupToken: 'pg-one-time-token',
        });
        try {
          const sessionState = await fetch(`${srv2.baseUrl}/auth/session`);
          assert.deepEqual(await sessionState.json(), { authenticated: false, needsSetup: false });

          const loginRes = await fetch(`${srv2.baseUrl}/auth/login`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ username: 'sre-admin', password: 'PgPassword!999' }),
          });
          assert.equal(loginRes.status, 200);
          loginCookie = loginRes.headers.get('set-cookie').split(';')[0];

          const dashAfterRestart = await fetch(`${srv2.baseUrl}/api/dashboard`, {
            headers: { cookie: loginCookie },
          });
          assert.equal(dashAfterRestart.status, 200);
        } finally {
          await srv2.close();
        }
      } finally {
        await httpConn.end();
        await setup.query(`DROP SCHEMA IF EXISTS ${freshSchema} CASCADE`);
      }
    } finally {
      await setup.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
      await setup.end();
    }
  },
);
