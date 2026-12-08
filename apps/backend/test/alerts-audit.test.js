import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { applyMigrations } from '../src/migrate.js';
import { ingestMetric } from '../src/storage.js';
import { evaluateAllHostAlerts, queryAlerts } from '../src/alert-service.js';
import { persistAuditEvent, queryAuditEvents } from '../src/audit-log.js';
import { createMetricsServer } from '../src/server.js';

test('GET /api/alerts triggers evaluation before returning alerts and GET /api/audit returns bounded events', async () => {
  let evaluatedAt = null;
  const server = createMetricsServer({
    token: 'ingest-token',
    dashboardPassword: 'engineer-password',
    now: () => 200000,
    evaluateAllAlertsFn: async (ts) => {
      evaluatedAt = ts;
    },
    queryAlertsFn: async ({ status, limit }) => {
      assert.equal(status, 'open');
      assert.equal(limit, 10);
      return [{ id: '1', hostId: 'vm-1', alertType: 'missing_heartbeat', status: 'open', openedAt: 170000, resolvedAt: null }];
    },
    queryAuditFn: async ({ limit }) => {
      assert.equal(limit, 5);
      return [{ id: '9', eventType: 'alert.opened', hostId: 'vm-1', actor: 'system', summary: 'Heartbeat missing', createdAt: 170000 }];
    },
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const loginRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'engineer', password: 'engineer-password' }),
    });
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

    const alertsRes = await fetch(`${baseUrl}/api/alerts?status=open&limit=10`, { headers: { cookie } });
    assert.equal(alertsRes.status, 200);
    assert.equal(evaluatedAt, 200000);
    const alertsBody = await alertsRes.json();
    assert.equal(alertsBody.alerts.length, 1);

    const badStatus = await fetch(`${baseUrl}/api/alerts?status=bogus`, { headers: { cookie } });
    assert.equal(badStatus.status, 400);

    const auditRes = await fetch(`${baseUrl}/api/audit?limit=5`, { headers: { cookie } });
    assert.equal(auditRes.status, 200);
    const auditBody = await auditRes.json();
    assert.equal(auditBody.events[0].eventType, 'alert.opened');
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test(
  'PostgreSQL persists alert open/dedupe/resolve lifecycle and audit events across connections',
  { skip: !process.env.TEST_DATABASE_URL && 'Set TEST_DATABASE_URL to run the PostgreSQL integration test' },
  async () => {
    const schemaName = `alerts_test_${randomUUID().replaceAll('-', '')}`;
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

      // Connection 1: migrate, ingest sustained CPU + heartbeat, evaluate twice (no duplication)
      const conn1 = await open();
      try {
        await applyMigrations(conn1);
        await ingestMetric({ hostId: 'vm-1', name: 'host.heartbeat', value: 1, unit: 'count', timestamp: 100000 }, conn1);
        await ingestMetric({ hostId: 'vm-1', name: 'cpu.utilization', value: 92, unit: 'percent', timestamp: 70000 }, conn1);
        await ingestMetric({ hostId: 'vm-1', name: 'cpu.utilization', value: 94, unit: 'percent', timestamp: 85000 }, conn1);
        await ingestMetric({ hostId: 'vm-1', name: 'cpu.utilization', value: 96, unit: 'percent', timestamp: 100000 }, conn1);

        await evaluateAllHostAlerts(105000, conn1);
        await evaluateAllHostAlerts(110000, conn1);

        const openAlerts = await queryAlerts({ hostId: 'vm-1', status: 'open' }, conn1);
        assert.equal(openAlerts.length, 1);
        assert.equal(openAlerts[0].alertType, 'cpu_high');
        assert.equal(openAlerts[0].status, 'open');

        // Without new ingest, advance clock past 30s heartbeat window -> missing_heartbeat opens
        await evaluateAllHostAlerts(150000, conn1);
        const afterStale = await queryAlerts({ hostId: 'vm-1', status: 'open' }, conn1);
        assert.deepEqual(
          afterStale.map((a) => a.alertType).sort(),
          ['cpu_high', 'missing_heartbeat'],
        );

        // Recovery: fresh heartbeat + lower CPU -> both alerts resolve
        await ingestMetric({ hostId: 'vm-1', name: 'host.heartbeat', value: 1, unit: 'count', timestamp: 155000 }, conn1);
        await ingestMetric({ hostId: 'vm-1', name: 'cpu.utilization', value: 35, unit: 'percent', timestamp: 155000 }, conn1);
        await evaluateAllHostAlerts(160000, conn1);

        await persistAuditEvent(
          { eventType: 'dashboard.saved', hostId: null, actor: 'engineer', summary: 'Saved view', createdAt: 161000 },
          conn1,
        );
      } finally {
        await conn1.end();
      }

      // Connection 2: verify persisted state survives across connections (simulating restart)
      const conn2 = await open();
      try {
        const allAlerts = await queryAlerts({ hostId: 'vm-1', status: 'all' }, conn2);
        assert.equal(allAlerts.length, 2);
        assert.ok(allAlerts.every((a) => a.status === 'resolved' && a.resolvedAt !== null));

        const auditEvents = await queryAuditEvents({ limit: 20 }, conn2);
        assert.equal(auditEvents.length, 5); // 2 opened + 2 resolved + 1 dashboard.saved
        assert.equal(auditEvents[0].eventType, 'dashboard.saved');
      } finally {
        await conn2.end();
      }
    } finally {
      await setup.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
      await setup.end();
    }
  },
);
