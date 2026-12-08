import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { applyMigrations } from '../src/migrate.js';
import { createMetricsServer } from '../src/server.js';
import {
  getHostMetadata,
  ingestMetric,
  listHosts,
  listMetricCatalog,
  metricExists,
  queryMetrics,
  queryMetricsBounded,
  upsertHostMetadata,
} from '../src/storage.js';
import { evaluateAllHostAlerts, queryAlerts } from '../src/alert-service.js';
import { persistAuditEvent, queryAuditEvents } from '../src/audit-log.js';
import { analyzeAlertById, queryHermesAnalyses } from '../src/hermes-service.js';
import { createTelegramChannel } from '../src/telegram-channel.js';
import { decideApproval, queryApprovals, requestApprovalForAnalysis } from '../src/approval-service.js';
import {
  claimPendingRemediations,
  executeApprovedRemediation,
  queryRemediations,
  recordRemediationResult,
} from '../src/remediation-service.js';
import { handleApprovedRemediation, handleOpenedAlert } from '../src/incident-pipeline.js';

test(
  'automated incident pipeline triggers Hermes + Telegram on alert.opened (deduplicated) and auto-queues on approve',
  { skip: !process.env.TEST_DATABASE_URL && 'Set TEST_DATABASE_URL to run the PostgreSQL integration test' },
  async () => {
    const schemaName = `pipeline_test_${randomUUID().replaceAll('-', '')}`;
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
      const telegramMessages = [];
      const telegramChannel = createTelegramChannel({
        botToken: 'tg-bot',
        chatId: '-100888',
        webhookSecret: 'tg-secret',
        allowedUserIds: ['101'],
        fetchImpl: async (_url, init) => {
          const body = JSON.parse(init.body);
          telegramMessages.push(body);
          return {
            ok: true,
            status: 200,
            json: async () => ({ ok: true, result: { message_id: telegramMessages.length } }),
          };
        },
      });

      server = createMetricsServer({
        token: 'collector-secret',
        dashboardPassword: 'engineer-password',
        now: () => currentTime,
        store: (sample) => ingestMetric(sample, conn),
        query: (hostId, name, from, to) => queryMetrics(hostId, name, from, to, conn),
        listHostsFn: (opts) => listHosts(opts, conn),
        listCatalogFn: (opts) => listMetricCatalog(opts, conn),
        metricExistsFn: (hostId, name) => metricExists(hostId, name, conn),
        queryBoundedFn: (opts) => queryMetricsBounded(opts, conn),
        evaluateAllAlertsFn: (ts, opts) => evaluateAllHostAlerts(ts, conn, opts),
        queryAlertsFn: (opts) => queryAlerts(opts, conn),
        persistAuditFn: (ev) => persistAuditEvent(ev, conn),
        queryAuditFn: (opts) => queryAuditEvents(opts, conn),
        analyzeAlertFn: (id, opts) => analyzeAlertById(id, { ...opts, client: conn }),
        queryAnalysesFn: (opts) => queryHermesAnalyses(opts, conn),
        getMetadataFn: (hostId) => getHostMetadata(hostId, conn),
        upsertMetadataFn: (meta) => upsertHostMetadata(meta, conn),
        requestApprovalFn: (id, opts) => requestApprovalForAnalysis(id, { ...opts, client: conn }),
        decideApprovalFn: (id, opts) => decideApproval(id, { ...opts, client: conn }),
        queryApprovalsFn: (opts) => queryApprovals(opts, conn),
        executeRemediationFn: (id, opts) => executeApprovedRemediation(id, { ...opts, client: conn }),
        queryRemediationsFn: (opts) => queryRemediations(opts, conn),
        claimRemediationsFn: (hostId, opts) => claimPendingRemediations(hostId, { ...opts, client: conn }),
        recordResultFn: (id, opts) => recordRemediationResult(id, { ...opts, client: conn }),
        telegramChannel,
        onAlertOpened: async (alert, { now, client }) =>
          handleOpenedAlert(alert, { now, channel: telegramChannel, client }),
        onApprovalDecided: async (approval, { now, client }) =>
          handleApprovedRemediation(approval, { now, client }),
      });

      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const baseUrl = `http://127.0.0.1:${server.address().port}`;

      const loginRes = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'engineer', password: 'engineer-password' }),
      });
      const cookie = loginRes.headers.get('set-cookie').split(';')[0];

      await upsertHostMetadata(
        { hostId: 'vm-auto', hostname: 'vm-auto', serviceName: 'billing-api', environment: 'production' },
        conn,
      );

      // 1) Sustained CPU spike + fresh heartbeat
      await ingestMetric({ hostId: 'vm-auto', name: 'host.heartbeat', value: 1, unit: 'count', timestamp: currentTime }, conn);
      await ingestMetric({ hostId: 'vm-auto', name: 'cpu.utilization', value: 92, unit: 'percent', timestamp: currentTime - 20000 }, conn);
      await ingestMetric({ hostId: 'vm-auto', name: 'cpu.utilization', value: 94, unit: 'percent', timestamp: currentTime - 10000 }, conn);
      await ingestMetric({ hostId: 'vm-auto', name: 'cpu.utilization', value: 97, unit: 'percent', timestamp: currentTime }, conn);

      // Trigger evaluation via GET /api/alerts (zero manual /analyze or /api/approvals calls)
      currentTime += 1000;
      const alerts1 = await (await fetch(`${baseUrl}/api/alerts?hostId=vm-auto`, { headers: { cookie } })).json();
      assert.equal(alerts1.alerts.length, 1);
      assert.equal(alerts1.alerts[0].alertType, 'cpu_high');

      // Hermes analysis + pending approval + 1 Telegram message created automatically
      const analyses = await (await fetch(`${baseUrl}/api/hermes/analyses?hostId=vm-auto`, { headers: { cookie } })).json();
      assert.equal(analyses.analyses.length, 1);
      assert.equal(analyses.analyses[0].recommendedAction, 'restart_service');

      const approvals = await (await fetch(`${baseUrl}/api/approvals?hostId=vm-auto`, { headers: { cookie } })).json();
      assert.equal(approvals.approvals.length, 1);
      assert.equal(approvals.approvals[0].status, 'pending');
      assert.equal(telegramMessages.length, 1);
      const approvalId = approvals.approvals[0].id;

      // 2) Repeated evaluation does NOT duplicate Hermes analysis or Telegram notification
      currentTime += 1000;
      await fetch(`${baseUrl}/api/alerts?hostId=vm-auto`, { headers: { cookie } });
      assert.equal((await queryHermesAnalyses({ hostId: 'vm-auto' }, conn)).length, 1);
      assert.equal(telegramMessages.length, 1);

      // 3) Before approval, pending queue has 0 remediations
      const beforeApprove = await (await fetch(`${baseUrl}/api/remediations?hostId=vm-auto`, { headers: { cookie } })).json();
      assert.equal(beforeApprove.executions.length, 0);

      // 4) Telegram /approve automatically queues execution (zero manual /execute call)
      currentTime += 1000;
      const tgApprove = await fetch(`${baseUrl}/webhooks/telegram`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'tg-secret' },
        body: JSON.stringify({
          message: { chat: { id: -100888 }, from: { id: 101, username: 'oncall' }, text: `/approve ${approvalId}` },
        }),
      });
      assert.equal(tgApprove.status, 200);

      const afterApprove = await (await fetch(`${baseUrl}/api/remediations?hostId=vm-auto`, { headers: { cookie } })).json();
      assert.equal(afterApprove.executions.length, 1);
      assert.equal(afterApprove.executions[0].status, 'queued');
      assert.equal(afterApprove.executions[0].commandSummary, 'systemctl restart billing-api');

      // 5) missing_heartbeat (recommendedAction: null) auto-analyzes without creating an approval request
      currentTime += 40000;
      await fetch(`${baseUrl}/api/alerts?hostId=vm-auto`, { headers: { cookie } });
      const allAnalyses = await queryHermesAnalyses({ hostId: 'vm-auto' }, conn);
      assert.equal(allAnalyses.length, 2);
      assert.equal(telegramMessages.length, 1);

      // 6) Rejected approval never auto-queues execution
      await ingestMetric({ hostId: 'vm-auto', name: 'disk.used', value: 950, unit: 'mb', timestamp: currentTime }, conn);
      await ingestMetric({ hostId: 'vm-auto', name: 'disk.total', value: 1000, unit: 'mb', timestamp: currentTime }, conn);
      currentTime += 1000;
      await fetch(`${baseUrl}/api/alerts?hostId=vm-auto`, { headers: { cookie } });
      const pendingApprovals = await queryApprovals({ hostId: 'vm-auto', status: 'pending' }, conn);
      assert.equal(pendingApprovals.length, 1);
      assert.equal(pendingApprovals[0].action, 'clear_queue');
      assert.equal(telegramMessages.length, 2);

      const tgReject = await fetch(`${baseUrl}/webhooks/telegram`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'tg-secret' },
        body: JSON.stringify({
          message: { chat: { id: -100888 }, from: { id: 101, username: 'oncall' }, text: `/reject ${pendingApprovals[0].id} disk handled` },
        }),
      });
      assert.equal(tgReject.status, 200);
      assert.equal((await queryRemediations({ hostId: 'vm-auto' }, conn)).length, 1);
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
