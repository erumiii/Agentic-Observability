import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { applyMigrations } from '../src/migrate.js';
import { ingestMetric, queryMetrics } from '../src/storage.js';
import { evaluateAllHostAlerts, queryAlerts } from '../src/alert-service.js';
import { queryAuditEvents } from '../src/audit-log.js';
import { runMetricsRetention } from '../src/retention.js';
import { createMetricsServer } from '../src/server.js';

test('/healthz and /readyz report liveness and DB readiness without leaking internal errors', async () => {
  let dbReady = true;
  const server = createMetricsServer({
    token: 'collector-token',
    dashboardPassword: 'engineer-password',
    checkReadyFn: async () => {
      if (!dbReady) throw new Error('postgres://user:supersecret@db:5432/prod connection refused');
      return true;
    },
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const hz = await fetch(`${baseUrl}/healthz`);
    assert.equal(hz.status, 200);
    assert.deepEqual(await hz.json(), { status: 'ok' });

    const rzOk = await fetch(`${baseUrl}/readyz`);
    assert.equal(rzOk.status, 200);
    assert.deepEqual(await rzOk.json(), { status: 'ready' });

    dbReady = false;
    const rzFail = await fetch(`${baseUrl}/readyz`);
    assert.equal(rzFail.status, 503);
    const bodyText = await rzFail.text();
    assert.deepEqual(JSON.parse(bodyText), { status: 'unavailable' });
    assert.equal(bodyText.includes('supersecret'), false);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test(
  'PostgreSQL retention prunes only expired metrics while preserving recent samples, alerts, and audit events',
  { skip: !process.env.TEST_DATABASE_URL && 'Set TEST_DATABASE_URL to run the PostgreSQL integration test' },
  async () => {
    const schemaName = `retention_test_${randomUUID().replaceAll('-', '')}`;
    const setup = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
    await setup.connect();

    let conn;
    try {
      await setup.query(`CREATE SCHEMA ${schemaName}`);
      conn = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
      await conn.connect();
      await conn.query(`SET search_path TO ${schemaName}`);
      await applyMigrations(conn);

      const now = 1710000000000;
      const dayMs = 24 * 60 * 60 * 1000;

      // 2 old metrics (> 30 days old) + 1 recent metric
      await ingestMetric(
        { hostId: 'vm-ret', name: 'cpu.utilization', value: 92, unit: 'percent', timestamp: now - 40 * dayMs },
        conn,
      );
      await ingestMetric(
        { hostId: 'vm-ret', name: 'cpu.utilization', value: 95, unit: 'percent', timestamp: now - 35 * dayMs },
        conn,
      );
      await ingestMetric(
        { hostId: 'vm-ret', name: 'host.heartbeat', value: 1, unit: 'count', timestamp: now - 1000 },
        conn,
      );

      // Generate an alert + audit event before pruning
      await evaluateAllHostAlerts(now, conn);
      const alertsBefore = await queryAlerts({ hostId: 'vm-ret' }, conn);
      assert.equal(alertsBefore.length, 0);

      // Trigger missing_heartbeat alert by evaluating at now + 60s
      await evaluateAllHostAlerts(now + 60_000, conn);
      const alertsAfterEval = await queryAlerts({ hostId: 'vm-ret' }, conn);
      assert.equal(alertsAfterEval.length, 1);

      const res = await runMetricsRetention({ retentionDays: 30, now, client: conn });
      assert.equal(res.deletedCount, 2);

      // Old metrics are gone; recent heartbeat remains
      const oldCpu = await queryMetrics('vm-ret', 'cpu.utilization', 0, now, conn);
      assert.equal(oldCpu.length, 0);
      const recentHb = await queryMetrics('vm-ret', 'host.heartbeat', 0, now, conn);
      assert.equal(recentHb.length, 1);

      // Alerts remain untouched and metrics.pruned audit event is recorded
      assert.equal((await queryAlerts({ hostId: 'vm-ret' }, conn)).length, 1);
      const audits = await queryAuditEvents({ limit: 20 }, conn);
      assert.ok(audits.some((e) => e.eventType === 'metrics.pruned' && e.details?.deletedCount === 2));
    } finally {
      if (conn) await conn.end();
      await setup.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
      await setup.end();
    }
  },
);
