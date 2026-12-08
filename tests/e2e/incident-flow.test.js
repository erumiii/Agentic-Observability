import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { applyMigrations } from '../../apps/backend/src/migrate.js';
import { createMetricsServer } from '../../apps/backend/src/server.js';
import {
  getHostMetadata,
  ingestMetric,
  listHosts,
  listMetricCatalog,
  metricExists,
  queryMetrics,
  queryMetricsBounded,
  upsertHostMetadata,
} from '../../apps/backend/src/storage.js';
import { loadDashboardConfig, saveDashboardConfig } from '../../apps/backend/src/dashboard-store.js';
import { evaluateAllHostAlerts, queryAlerts } from '../../apps/backend/src/alert-service.js';
import { persistAuditEvent, queryAuditEvents } from '../../apps/backend/src/audit-log.js';
import { analyzeAlertById, queryHermesAnalyses } from '../../apps/backend/src/hermes-service.js';
import { createTelegramChannel } from '../../apps/backend/src/telegram-channel.js';
import { decideApproval, queryApprovals, requestApprovalForAnalysis } from '../../apps/backend/src/approval-service.js';
import {
  claimPendingRemediations,
  executeApprovedRemediation,
  queryRemediations,
  recordRemediationResult,
} from '../../apps/backend/src/remediation-service.js';
import { pollAndExecuteRemediations } from '../../apps/collector/src/remediation-executor.js';

test(
  'end-to-end incident loop runs repeatedly from metric spike through approval, remediation, recovery, and audit trail',
  { skip: !process.env.TEST_DATABASE_URL && 'Set TEST_DATABASE_URL to run the PostgreSQL E2E incident test' },
  async () => {
    const schemaName = `e2e_incident_${randomUUID().replaceAll('-', '')}`;
    const setup = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
    await setup.connect();

    let conn;
    let server;

    try {
      await setup.query(`CREATE SCHEMA ${schemaName}`);
      conn = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
      await conn.connect();
      await conn.query(`SET search_path TO ${schemaName}`);
      await applyMigrations(conn);

      let currentTime = 1710000000000;
      const telegramNotifications = [];
      const telegramChannel = createTelegramChannel({
        botToken: 'e2e-bot-token',
        chatId: '-100777',
        webhookSecret: 'e2e-tg-secret',
        allowedUserIds: ['101'],
        fetchImpl: async (_url, init) => {
          const body = JSON.parse(init.body);
          telegramNotifications.push(body);
          return {
            ok: true,
            status: 200,
            json: async () => ({ ok: true, result: { message_id: telegramNotifications.length } }),
          };
        },
      });

      server = createMetricsServer({
        token: 'e2e-collector-token',
        dashboardPassword: 'e2e-engineer-password',
        dashboardUsername: 'engineer',
        now: () => currentTime,
        store: (sample) => ingestMetric(sample, conn),
        query: (hostId, name, from, to) => queryMetrics(hostId, name, from, to, conn),
        listHostsFn: (opts) => listHosts(opts, conn),
        listCatalogFn: (opts) => listMetricCatalog(opts, conn),
        metricExistsFn: (hostId, name) => metricExists(hostId, name, conn),
        queryBoundedFn: (opts) => queryMetricsBounded(opts, conn),
        loadDashboardFn: () => loadDashboardConfig(conn),
        saveDashboardFn: (cfg) => saveDashboardConfig(cfg, conn),
        evaluateAllAlertsFn: (ts) => evaluateAllHostAlerts(ts, conn),
        queryAlertsFn: (opts) => queryAlerts(opts, conn),
        persistAuditFn: (ev) => persistAuditEvent(ev, conn),
        queryAuditFn: (opts) => queryAuditEvents(opts, conn),
        analyzeAlertFn: (id, opts) => analyzeAlertById(id, { ...opts, client: conn }),
        queryAnalysesFn: (opts) => queryHermesAnalyses(opts, conn),
        getMetadataFn: (hostId) => getHostMetadata(hostId, conn),
        upsertMetadataFn: (meta) => upsertHostMetadata(meta, conn),
        requestApprovalFn: (analysisId, opts) => requestApprovalForAnalysis(analysisId, { ...opts, client: conn }),
        decideApprovalFn: (approvalId, opts) => decideApproval(approvalId, { ...opts, client: conn }),
        queryApprovalsFn: (opts) => queryApprovals(opts, conn),
        executeRemediationFn: (approvalId, opts) => executeApprovedRemediation(approvalId, { ...opts, client: conn }),
        queryRemediationsFn: (opts) => queryRemediations(opts, conn),
        claimRemediationsFn: (hostId, opts) => claimPendingRemediations(hostId, { ...opts, client: conn }),
        recordResultFn: (execId, opts) => recordRemediationResult(execId, { ...opts, client: conn }),
        telegramChannel,
      });

      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const baseUrl = `http://127.0.0.1:${server.address().port}`;

      const ingest = async (sample) => {
        const res = await fetch(`${baseUrl}/metrics/ingest`, {
          method: 'POST',
          headers: { authorization: 'Bearer e2e-collector-token', 'content-type': 'application/json' },
          body: JSON.stringify(sample),
        });
        assert.equal(res.status, 201);
      };

      // Engineer login
      const loginRes = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'engineer', password: 'e2e-engineer-password' }),
      });
      assert.equal(loginRes.status, 200);
      const cookie = loginRes.headers.get('set-cookie').split(';')[0];

      // 1) Attach host metadata and ingest first sustained CPU spike
      const metaRes = await fetch(`${baseUrl}/api/hosts/vm-demo/metadata`, {
        method: 'PUT',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ hostname: 'vm-demo.local', serviceName: 'orders-api', environment: 'production' }),
      });
      assert.equal(metaRes.status, 200);

      await ingest({ hostId: 'vm-demo', name: 'host.heartbeat', value: 1, unit: 'count', timestamp: currentTime });
      await ingest({ hostId: 'vm-demo', name: 'load.1m', value: 4.2, unit: 'load', timestamp: currentTime });
      await ingest({ hostId: 'vm-demo', name: 'cpu.utilization', value: 92, unit: 'percent', timestamp: currentTime - 20000 });
      await ingest({ hostId: 'vm-demo', name: 'cpu.utilization', value: 95, unit: 'percent', timestamp: currentTime - 10000 });
      await ingest({ hostId: 'vm-demo', name: 'cpu.utilization', value: 98, unit: 'percent', timestamp: currentTime });

      // Save a dashboard view and verify dashboard query works
      const saveDash = await fetch(`${baseUrl}/api/dashboard`, {
        method: 'PUT',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          timeRangeMs: 900000,
          panels: [{ hostId: 'vm-demo', metricName: 'cpu.utilization', order: 0 }],
        }),
      });
      assert.equal(saveDash.status, 200);

      // 2) Alert opens
      currentTime += 2000;
      const alerts1 = await (await fetch(`${baseUrl}/api/alerts?hostId=vm-demo&status=open`, { headers: { cookie } })).json();
      assert.equal(alerts1.alerts.length, 1);
      assert.equal(alerts1.alerts[0].alertType, 'cpu_high');
      const alert1Id = alerts1.alerts[0].id;

      // 3) Hermes analyzes alert and recommends restart_service
      currentTime += 1000;
      const analysis1Res = await fetch(`${baseUrl}/api/alerts/${alert1Id}/analyze`, {
        method: 'POST',
        headers: { cookie },
      });
      assert.equal(analysis1Res.status, 201);
      const { analysis: analysis1 } = await analysis1Res.json();
      assert.equal(analysis1.recommendedAction, 'restart_service');
      assert.equal(analysis1.targetService, 'orders-api');

      // 4) Request approval (sends Telegram message)
      currentTime += 1000;
      const approvalReq1Res = await fetch(`${baseUrl}/api/approvals`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ analysisId: analysis1.id }),
      });
      assert.equal(approvalReq1Res.status, 201);
      const { approval: approval1 } = await approvalReq1Res.json();
      assert.equal(approval1.status, 'pending');
      assert.equal(telegramNotifications.length, 1);
      assert.match(telegramNotifications[0].text, new RegExp(`/approve ${approval1.id}`));

      // 5) Premature execution before approval is blocked (403)
      const prematureExec = await fetch(`${baseUrl}/api/approvals/${approval1.id}/execute`, {
        method: 'POST',
        headers: { cookie },
      });
      assert.equal(prematureExec.status, 403);

      // 6) Telegram webhook approves request
      currentTime += 1000;
      const tgWebhookRes = await fetch(`${baseUrl}/webhooks/telegram`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-telegram-bot-api-secret-token': 'e2e-tg-secret',
        },
        body: JSON.stringify({
          message: {
            chat: { id: -100777 },
            from: { id: 101, username: 'oncall' },
            text: `/approve ${approval1.id} restart approved`,
          },
        }),
      });
      assert.equal(tgWebhookRes.status, 200);

      // 7) Queue execution and let collector poll + execute safely
      currentTime += 1000;
      const queueExec = await fetch(`${baseUrl}/api/approvals/${approval1.id}/execute`, {
        method: 'POST',
        headers: { cookie },
      });
      assert.equal(queueExec.status, 201);

      currentTime += 1000;
      const ran = await pollAndExecuteRemediations({
        hostId: 'vm-demo',
        backendUrl: baseUrl,
        token: 'e2e-collector-token',
        execute: async ({ action, targetService }) => {
          assert.equal(action, 'restart_service');
          assert.equal(targetService, 'orders-api');
          return {
            status: 'succeeded',
            commandSummary: 'systemctl restart orders-api',
            exitCode: 0,
            stdout: 'orders-api restarted',
            stderr: '',
            errorMessage: null,
          };
        },
      });
      assert.deepEqual(ran.map((r) => r.status), ['succeeded']);

      // 8) Ingest recovery metrics -> alert resolves
      currentTime += 2000;
      await ingest({ hostId: 'vm-demo', name: 'host.heartbeat', value: 1, unit: 'count', timestamp: currentTime });
      await ingest({ hostId: 'vm-demo', name: 'cpu.utilization', value: 28, unit: 'percent', timestamp: currentTime });

      const openAfterRecovery = await (await fetch(`${baseUrl}/api/alerts?hostId=vm-demo&status=open`, { headers: { cookie } })).json();
      assert.equal(openAfterRecovery.alerts.length, 0);

      const resolvedAlerts = await (await fetch(`${baseUrl}/api/alerts?hostId=vm-demo&status=resolved`, { headers: { cookie } })).json();
      assert.equal(resolvedAlerts.alerts.length, 1);

      // 9) Verify complete audit trail
      const auditRes = await (await fetch(`${baseUrl}/api/audit?hostId=vm-demo&limit=50`, { headers: { cookie } })).json();
      const eventTypes = new Set(auditRes.events.map((e) => e.eventType));
      for (const expected of [
        'host.metadata_updated',
        'alert.opened',
        'hermes.analyzed',
        'approval.requested',
        'approval.notified',
        'remediation.blocked',
        'approval.approved',
        'remediation.queued',
        'remediation.started',
        'remediation.succeeded',
        'alert.resolved',
      ]) {
        assert.ok(eventTypes.has(expected), `Missing audit event: ${expected}`);
      }

      // 10) Second incident cycle without manual repair: Hermes adapts using remediation history -> scale_service
      currentTime += 5000;
      await ingest({ hostId: 'vm-demo', name: 'host.heartbeat', value: 1, unit: 'count', timestamp: currentTime + 2000 });
      await ingest({ hostId: 'vm-demo', name: 'cpu.utilization', value: 91, unit: 'percent', timestamp: currentTime });
      await ingest({ hostId: 'vm-demo', name: 'cpu.utilization', value: 94, unit: 'percent', timestamp: currentTime + 1000 });
      await ingest({ hostId: 'vm-demo', name: 'cpu.utilization', value: 97, unit: 'percent', timestamp: currentTime + 2000 });

      currentTime += 3000;
      const alerts2 = await (await fetch(`${baseUrl}/api/alerts?hostId=vm-demo&status=open`, { headers: { cookie } })).json();
      assert.equal(alerts2.alerts.length, 1);
      const analysis2Res = await fetch(`${baseUrl}/api/alerts/${alerts2.alerts[0].id}/analyze`, {
        method: 'POST',
        headers: { cookie },
      });
      assert.equal(analysis2Res.status, 201);
      const { analysis: analysis2 } = await analysis2Res.json();
      assert.equal(analysis2.recommendedAction, 'scale_service');
    } finally {
      if (server) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
      if (conn) await conn.end();
      await setup.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
      await setup.end();
    }
  },
);
