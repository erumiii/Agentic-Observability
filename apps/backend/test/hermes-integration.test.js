import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { applyMigrations } from '../src/migrate.js';
import { ingestMetric, upsertHostMetadata } from '../src/storage.js';
import { saveDashboardConfig } from '../src/dashboard-store.js';
import { evaluateAllHostAlerts, queryAlerts } from '../src/alert-service.js';
import { persistAuditEvent, queryAuditEvents } from '../src/audit-log.js';
import { buildHermesContext } from '../src/hermes-context.js';
import { analyzeAlertById, queryHermesAnalyses } from '../src/hermes-service.js';
import { createMetricsServer } from '../src/server.js';

test('Hermes and metadata endpoints require engineer session and reject collector token', async () => {
  let analyzedId = null;
  const server = createMetricsServer({
    token: 'collector-secret',
    dashboardPassword: 'engineer-password',
    analyzeAlertFn: async (id) => {
      analyzedId = id;
      if (id === '999') return null;
      return { id: '1', alertId: id, hostId: 'vm-1', alertType: 'cpu_high', diagnosis: 'High CPU', recommendedAction: 'restart_service', confidence: 'high' };
    },
    queryAnalysesFn: async () => [],
    getMetadataFn: async (hostId) => ({ hostId, hostname: hostId, serviceName: 'nginx', environment: 'production' }),
    upsertMetadataFn: async (meta) => ({ ...meta, updatedAt: '2026-12-08T00:00:00.000Z' }),
    persistAuditFn: async (ev) => ev,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const [method, path] of [
      ['GET', '/api/hermes/analyses'],
      ['POST', '/api/alerts/1/analyze'],
      ['GET', '/api/hosts/vm-1/metadata'],
      ['PUT', '/api/hosts/vm-1/metadata'],
    ]) {
      assert.equal((await fetch(`${baseUrl}${path}`, { method })).status, 401);
      assert.equal(
        (await fetch(`${baseUrl}${path}`, { method, headers: { authorization: 'Bearer collector-secret' } })).status,
        401,
      );
    }

    const loginRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'engineer', password: 'engineer-password' }),
    });
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

    const putMeta = await fetch(`${baseUrl}/api/hosts/vm-1/metadata`, {
      method: 'PUT',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ hostname: 'vm-1.local', serviceName: 'nginx', environment: 'staging' }),
    });
    assert.equal(putMeta.status, 200);

    const analyzeRes = await fetch(`${baseUrl}/api/alerts/7/analyze`, {
      method: 'POST',
      headers: { cookie },
    });
    assert.equal(analyzeRes.status, 201);
    assert.equal(analyzedId, '7');

    const missingAlert = await fetch(`${baseUrl}/api/alerts/999/analyze`, {
      method: 'POST',
      headers: { cookie },
    });
    assert.equal(missingAlert.status, 404);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test(
  'PostgreSQL Hermes context reads all raw metrics independently of dashboard config and persists analyses',
  { skip: !process.env.TEST_DATABASE_URL && 'Set TEST_DATABASE_URL to run the PostgreSQL integration test' },
  async () => {
    const schemaName = `hermes_test_${randomUUID().replaceAll('-', '')}`;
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
      let cpuAlertId;

      const conn1 = await open();
      try {
        await applyMigrations(conn1);

        // Save an empty dashboard view to prove Hermes ignores engineer panel filtering
        await saveDashboardConfig({ timeRangeMs: 900000, panels: [] }, conn1);
        await upsertHostMetadata(
          { hostId: 'vm-1', hostname: 'prod-vm-1', serviceName: 'orders-api', environment: 'production' },
          conn1,
        );

        await ingestMetric({ hostId: 'vm-1', name: 'host.heartbeat', value: 1, unit: 'count', timestamp: 100000 }, conn1);
        await ingestMetric({ hostId: 'vm-1', name: 'load.1m', value: 3.4, unit: 'load', timestamp: 100000 }, conn1);
        await ingestMetric({ hostId: 'vm-1', name: 'cpu.utilization', value: 92, unit: 'percent', timestamp: 80000 }, conn1);
        await ingestMetric({ hostId: 'vm-1', name: 'cpu.utilization', value: 94, unit: 'percent', timestamp: 90000 }, conn1);
        await ingestMetric({ hostId: 'vm-1', name: 'cpu.utilization', value: 96, unit: 'percent', timestamp: 100000 }, conn1);
        await ingestMetric({ hostId: 'vm-1', name: 'disk.used', value: 950, unit: 'mb', timestamp: 100000 }, conn1);
        await ingestMetric({ hostId: 'vm-1', name: 'disk.total', value: 1000, unit: 'mb', timestamp: 100000 }, conn1);
        await ingestMetric({ hostId: 'vm-1', name: 'service.active', value: 0, unit: 'state', timestamp: 100000 }, conn1);

        await persistAuditEvent(
          {
            eventType: 'remediation.executed',
            hostId: 'vm-1',
            actor: 'hermes',
            summary: 'Executed restart_service on orders-api',
            details: { action: 'restart_service' },
            createdAt: 50000,
          },
          conn1,
        );

        await evaluateAllHostAlerts(105000, conn1);
        const openAlerts = await queryAlerts({ hostId: 'vm-1', status: 'open' }, conn1);
        assert.deepEqual(
          openAlerts.map((a) => a.alertType).sort(),
          ['cpu_high', 'disk_high', 'service_down'],
        );

        cpuAlertId = openAlerts.find((a) => a.alertType === 'cpu_high').id;
        const ctx = await buildHermesContext('vm-1', openAlerts[0], { now: 105000, client: conn1 });
        assert.ok(ctx.metricSummary['cpu.utilization']);
        assert.ok(ctx.metricSummary['load.1m']);
        assert.equal(ctx.hostMetadata.serviceName, 'orders-api');
        assert.equal(ctx.remediationHistory.length, 1);

        const analysis = await analyzeAlertById(cpuAlertId, { now: 106000, client: conn1 });
        assert.equal(analysis.recommendedAction, 'scale_service');
        assert.equal(analysis.targetService, 'orders-api');
      } finally {
        await conn1.end();
      }

      // Connection 2: confirm persisted Hermes analysis and audit trail survive across connections
      const conn2 = await open();
      try {
        const persisted = await queryHermesAnalyses({ hostId: 'vm-1', alertId: cpuAlertId }, conn2);
        assert.equal(persisted.length, 1);
        assert.equal(persisted[0].recommendedAction, 'scale_service');

        const audits = await queryAuditEvents({ hostId: 'vm-1', limit: 20 }, conn2);
        assert.ok(audits.some((e) => e.eventType === 'hermes.analyzed'));
      } finally {
        await conn2.end();
      }
    } finally {
      await setup.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
      await setup.end();
    }
  },
);
