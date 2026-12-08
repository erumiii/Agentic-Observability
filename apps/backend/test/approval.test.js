import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { applyMigrations } from '../src/migrate.js';
import { ingestMetric } from '../src/storage.js';
import { evaluateAllHostAlerts, queryAlerts } from '../src/alert-service.js';
import { analyzeAlertById } from '../src/hermes-service.js';
import { queryAuditEvents } from '../src/audit-log.js';
import {
  canExecuteRemediation,
  parseApprovalCommand,
} from '../src/approval.js';
import {
  createTelegramChannel,
  formatApprovalMessage,
} from '../src/telegram-channel.js';
import {
  decideApproval,
  getApprovalById,
  requestApprovalForAnalysis,
} from '../src/approval-service.js';
import { createMetricsServer } from '../src/server.js';

test('parseApprovalCommand and canExecuteRemediation enforce strict approval and whitelist gate', () => {
  assert.deepEqual(parseApprovalCommand('/approve 42 restart confirmed'), {
    decision: 'approve',
    approvalId: '42',
    note: 'restart confirmed',
  });
  assert.deepEqual(parseApprovalCommand('REJECT 7 false alarm'), {
    decision: 'reject',
    approvalId: '7',
    note: 'false alarm',
  });
  assert.equal(parseApprovalCommand('hello team'), null);

  assert.equal(canExecuteRemediation({ status: 'pending', action: 'restart_service' }).allowed, false);
  assert.equal(canExecuteRemediation({ status: 'rejected', action: 'restart_service' }).allowed, false);
  assert.equal(canExecuteRemediation({ status: 'expired', action: 'restart_service' }).allowed, false);
  assert.equal(canExecuteRemediation({ status: 'approved', action: 'rm_rf' }).allowed, false);
  assert.deepEqual(canExecuteRemediation({ status: 'approved', action: 'restart_service' }), { allowed: true });
});

test('Telegram channel formats context, verifies webhook secret fail-closed, and rejects unauthorized chat/user', async () => {
  const sentPayloads = [];
  const channel = createTelegramChannel({
    botToken: 'tg-bot-token',
    chatId: '-100999',
    webhookSecret: 'tg-hook-secret',
    allowedUserIds: ['111'],
    fetchImpl: async (url, init) => {
      sentPayloads.push({ url, body: JSON.parse(init.body) });
      return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 77 } }) };
    },
  });

  assert.equal(channel.isConfigured(), true);
  assert.equal(channel.verifyWebhookSecret('tg-hook-secret'), true);
  assert.equal(channel.verifyWebhookSecret('wrong'), false);
  assert.equal(channel.verifyWebhookSecret(''), false);

  const unconfigured = createTelegramChannel({});
  assert.equal(unconfigured.verifyWebhookSecret('anything'), false);

  const msg = formatApprovalMessage({
    id: '5',
    hostId: 'vm-1',
    targetService: 'api-server',
    action: 'restart_service',
    diagnosis: 'Sustained CPU >= 90%',
    expiresAt: 1710001800000,
  });
  assert.match(msg, /Approval Request #5/);
  assert.match(msg, /\/approve 5/);

  const sent = await channel.sendApprovalRequest({
    id: '5',
    hostId: 'vm-1',
    action: 'restart_service',
    diagnosis: 'High CPU',
    expiresAt: 1710001800000,
  });
  assert.equal(sent.messageId, '77');
  assert.equal(sentPayloads[0].body.chat_id, '-100999');

  const wrongChat = channel.parseWebhookUpdate({
    message: { chat: { id: -100111 }, from: { id: 111 }, text: '/approve 5' },
  });
  assert.equal(wrongChat.unauthorized, true);

  const wrongUser = channel.parseWebhookUpdate({
    message: { chat: { id: -100999 }, from: { id: 222 }, text: '/approve 5' },
  });
  assert.equal(wrongUser.unauthorized, true);

  const validCmd = channel.parseWebhookUpdate({
    message: { chat: { id: -100999 }, from: { id: 111, username: 'alice' }, text: '/approve 5 go ahead' },
  });
  assert.deepEqual(validCmd, {
    ok: true,
    approvalId: '5',
    decision: 'approve',
    note: 'go ahead',
    actor: 'telegram:alice',
  });
});

test('approval endpoints reject unauthenticated/collector token and Telegram webhook enforces secret', async () => {
  const telegramChannel = createTelegramChannel({
    botToken: 'tg-token',
    chatId: '-100555',
    webhookSecret: 'hook-secret',
    allowedUserIds: ['42'],
  });
  let decided = null;

  const server = createMetricsServer({
    token: 'collector-token',
    dashboardPassword: 'engineer-password',
    telegramChannel,
    queryApprovalsFn: async () => [],
    requestApprovalFn: async () => ({
      ok: true,
      status: 201,
      approval: { id: '9', status: 'pending', action: 'restart_service' },
    }),
    decideApprovalFn: async (id, opts) => {
      decided = { id, ...opts };
      return { ok: true, status: 200, approval: { id, status: opts.decision === 'approve' ? 'approved' : 'rejected' } };
    },
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${baseUrl}/api/approvals`)).status, 401);
    assert.equal(
      (await fetch(`${baseUrl}/api/approvals`, { headers: { authorization: 'Bearer collector-token' } })).status,
      401,
    );

    const badWebhook = await fetch(`${baseUrl}/webhooks/telegram`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'bad' },
      body: JSON.stringify({ message: { chat: { id: -100555 }, from: { id: 42 }, text: '/approve 9' } }),
    });
    assert.equal(badWebhook.status, 401);

    const forbiddenChat = await fetch(`${baseUrl}/webhooks/telegram`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'hook-secret' },
      body: JSON.stringify({ message: { chat: { id: -999 }, from: { id: 42 }, text: '/approve 9' } }),
    });
    assert.equal(forbiddenChat.status, 403);

    const okWebhook = await fetch(`${baseUrl}/webhooks/telegram`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'hook-secret' },
      body: JSON.stringify({ message: { chat: { id: -100555 }, from: { id: 42, username: 'oncall' }, text: '/approve 9 ok' } }),
    });
    assert.equal(okWebhook.status, 200);
    assert.equal(decided.id, '9');
    assert.equal(decided.decision, 'approve');
    assert.equal(decided.decidedBy, 'telegram:oncall');
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test(
  'PostgreSQL persists approval request, Telegram delivery, approval/rejection, and audit events across connections',
  { skip: !process.env.TEST_DATABASE_URL && 'Set TEST_DATABASE_URL to run the PostgreSQL integration test' },
  async () => {
    const schemaName = `approval_test_${randomUUID().replaceAll('-', '')}`;
    const open = async () => {
      const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
      await client.connect();
      await client.query(`SET search_path TO ${schemaName}`);
      return client;
    };

    const mockChannel = createTelegramChannel({
      botToken: 'tg-token',
      chatId: '-100123',
      webhookSecret: 'secret',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: { message_id: 888 } }),
      }),
    });

    const setup = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
    await setup.connect();
    try {
      await setup.query(`CREATE SCHEMA ${schemaName}`);
      let approvalId;
      let rejectApprovalId;

      const conn1 = await open();
      try {
        await applyMigrations(conn1);
        await ingestMetric({ hostId: 'vm-1', name: 'host.heartbeat', value: 1, unit: 'count', timestamp: 100000 }, conn1);
        await ingestMetric({ hostId: 'vm-1', name: 'cpu.utilization', value: 92, unit: 'percent', timestamp: 80000 }, conn1);
        await ingestMetric({ hostId: 'vm-1', name: 'cpu.utilization', value: 94, unit: 'percent', timestamp: 90000 }, conn1);
        await ingestMetric({ hostId: 'vm-1', name: 'cpu.utilization', value: 96, unit: 'percent', timestamp: 100000 }, conn1);
        await ingestMetric({ hostId: 'vm-1', name: 'disk.used', value: 950, unit: 'mb', timestamp: 100000 }, conn1);
        await ingestMetric({ hostId: 'vm-1', name: 'disk.total', value: 1000, unit: 'mb', timestamp: 100000 }, conn1);

        await evaluateAllHostAlerts(105000, conn1);
        const alerts = await queryAlerts({ hostId: 'vm-1', status: 'open' }, conn1);
        const cpuAlert = alerts.find((a) => a.alertType === 'cpu_high');
        const diskAlert = alerts.find((a) => a.alertType === 'disk_high');

        const cpuAnalysis = await analyzeAlertById(cpuAlert.id, { now: 106000, client: conn1 });
        const diskAnalysis = await analyzeAlertById(diskAlert.id, { now: 106000, client: conn1 });

        const reqRes = await requestApprovalForAnalysis(cpuAnalysis.id, {
          requestedBy: 'engineer',
          now: 107000,
          channel: mockChannel,
          client: conn1,
        });
        assert.equal(reqRes.ok, true);
        assert.equal(reqRes.approval.status, 'pending');
        assert.equal(reqRes.approval.channelMessageId, '888');
        assert.equal(canExecuteRemediation(reqRes.approval).allowed, false);
        approvalId = reqRes.approval.id;

        // Duplicate pending request for same analysis is rejected (409)
        const dupRes = await requestApprovalForAnalysis(cpuAnalysis.id, {
          requestedBy: 'engineer',
          now: 107500,
          client: conn1,
        });
        assert.equal(dupRes.ok, false);
        assert.equal(dupRes.status, 409);

        // Approve first request
        const approveRes = await decideApproval(approvalId, {
          decision: 'approve',
          decidedBy: 'telegram:oncall',
          note: 'safe window',
          now: 108000,
          client: conn1,
        });
        assert.equal(approveRes.ok, true);
        assert.equal(approveRes.approval.status, 'approved');
        assert.equal(canExecuteRemediation(approveRes.approval).allowed, true);

        // Second decision on finalized request is rejected (409)
        const doubleDecide = await decideApproval(approvalId, {
          decision: 'reject',
          decidedBy: 'engineer',
          now: 109000,
          client: conn1,
        });
        assert.equal(doubleDecide.ok, false);
        assert.equal(doubleDecide.status, 409);

        // Create and reject a second approval request
        const req2 = await requestApprovalForAnalysis(diskAnalysis.id, {
          requestedBy: 'engineer',
          now: 109500,
          client: conn1,
        });
        rejectApprovalId = req2.approval.id;
        const rejectRes = await decideApproval(rejectApprovalId, {
          decision: 'reject',
          decidedBy: 'engineer',
          note: 'not needed',
          now: 110000,
          client: conn1,
        });
        assert.equal(rejectRes.ok, true);
        assert.equal(rejectRes.approval.status, 'rejected');
        assert.equal(canExecuteRemediation(rejectRes.approval).allowed, false);
      } finally {
        await conn1.end();
      }

      const conn2 = await open();
      try {
        const persistedApproved = await getApprovalById(approvalId, conn2);
        const persistedRejected = await getApprovalById(rejectApprovalId, conn2);
        assert.equal(persistedApproved.status, 'approved');
        assert.equal(persistedApproved.decidedBy, 'telegram:oncall');
        assert.equal(persistedRejected.status, 'rejected');

        const audits = await queryAuditEvents({ hostId: 'vm-1', limit: 20 }, conn2);
        const types = audits.map((e) => e.eventType);
        assert.ok(types.includes('approval.requested'));
        assert.ok(types.includes('approval.notified'));
        assert.ok(types.includes('approval.approved'));
        assert.ok(types.includes('approval.rejected'));
      } finally {
        await conn2.end();
      }
    } finally {
      await setup.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
      await setup.end();
    }
  },
);
