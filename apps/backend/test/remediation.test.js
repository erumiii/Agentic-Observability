import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { applyMigrations } from '../src/migrate.js';
import { ingestMetric, upsertHostMetadata } from '../src/storage.js';
import { evaluateAllHostAlerts, queryAlerts } from '../src/alert-service.js';
import { analyzeAlertById } from '../src/hermes-service.js';
import { decideApproval, requestApprovalForAnalysis } from '../src/approval-service.js';
import {
  claimPendingRemediations,
  executeApprovedRemediation,
  getRemediationById,
  recordRemediationResult,
} from '../src/remediation-service.js';
import { queryAuditEvents } from '../src/audit-log.js';
import { createMetricsServer } from '../src/server.js';

test('remediation routes separate engineer session from collector bearer token', async () => {
  const server = createMetricsServer({
    token: 'collector-secret',
    dashboardPassword: 'engineer-password',
    queryRemediationsFn: async () => [],
    executeRemediationFn: async (id) => ({
      ok: true,
      status: 201,
      execution: { id: '3', approvalId: id, status: 'queued' },
    }),
    claimRemediationsFn: async (hostId) => [{ id: '3', hostId, action: 'restart_service', status: 'running' }],
    recordResultFn: async (id, res) => ({ ok: true, status: 200, execution: { id, status: res.status } }),
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    // Engineer routes reject unauthenticated and collector token
    assert.equal((await fetch(`${baseUrl}/api/remediations`)).status, 401);
    assert.equal(
      (await fetch(`${baseUrl}/api/approvals/1/execute`, {
        method: 'POST',
        headers: { authorization: 'Bearer collector-secret' },
      })).status,
      401,
    );

    // Collector routes reject unauthenticated and engineer cookie without bearer token
    assert.equal((await fetch(`${baseUrl}/remediations/pending?hostId=vm-1`)).status, 401);
    const loginRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'engineer', password: 'engineer-password' }),
    });
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

    assert.equal(
      (await fetch(`${baseUrl}/remediations/pending?hostId=vm-1`, { headers: { cookie } })).status,
      401,
    );

    const execRes = await fetch(`${baseUrl}/api/approvals/5/execute`, {
      method: 'POST',
      headers: { cookie },
    });
    assert.equal(execRes.status, 201);

    const claimRes = await fetch(`${baseUrl}/remediations/pending?hostId=vm-1`, {
      headers: { authorization: 'Bearer collector-secret' },
    });
    assert.equal(claimRes.status, 200);
    assert.equal((await claimRes.json()).executions.length, 1);

    const reportRes = await fetch(`${baseUrl}/remediations/3/result`, {
      method: 'POST',
      headers: { authorization: 'Bearer collector-secret', 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'succeeded', exitCode: 0, stdout: 'ok' }),
    });
    assert.equal(reportRes.status, 200);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test(
  'PostgreSQL enforces approval gate, prevents duplicate execution, and audits success/failure across connections',
  { skip: !process.env.TEST_DATABASE_URL && 'Set TEST_DATABASE_URL to run the PostgreSQL integration test' },
  async () => {
    const schemaName = `remediation_test_${randomUUID().replaceAll('-', '')}`;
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
      let exec1Id;
      let exec2Id;

      const conn1 = await open();
      try {
        await applyMigrations(conn1);
        await upsertHostMetadata(
          { hostId: 'vm-1', hostname: 'vm-1', serviceName: 'api-server', environment: 'production' },
          conn1,
        );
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

        const req1 = await requestApprovalForAnalysis(cpuAnalysis.id, {
          requestedBy: 'engineer',
          now: 107000,
          client: conn1,
        });
        const req2 = await requestApprovalForAnalysis(diskAnalysis.id, {
          requestedBy: 'engineer',
          now: 107000,
          client: conn1,
        });

        // 1) Pending approval is blocked (403)
        const blockedPending = await executeApprovedRemediation(req1.approval.id, {
          triggeredBy: 'engineer',
          now: 107500,
          client: conn1,
        });
        assert.equal(blockedPending.ok, false);
        assert.equal(blockedPending.status, 403);

        // 2) Rejected approval is blocked (403)
        await decideApproval(req2.approval.id, {
          decision: 'reject',
          decidedBy: 'engineer',
          now: 107600,
          client: conn1,
        });
        const blockedRejected = await executeApprovedRemediation(req2.approval.id, {
          triggeredBy: 'engineer',
          now: 107700,
          client: conn1,
        });
        assert.equal(blockedRejected.ok, false);
        assert.equal(blockedRejected.status, 403);

        // 3) Approve req1 -> queue -> claim -> succeed
        await decideApproval(req1.approval.id, {
          decision: 'approve',
          decidedBy: 'telegram:oncall',
          now: 108000,
          client: conn1,
        });
        const queued = await executeApprovedRemediation(req1.approval.id, {
          triggeredBy: 'engineer',
          now: 108500,
          client: conn1,
        });
        assert.equal(queued.ok, true);
        assert.equal(queued.execution.status, 'queued');
        assert.equal(queued.execution.commandSummary, 'systemctl restart api-server');
        exec1Id = queued.execution.id;

        // Duplicate execution for same approval is rejected (409)
        const dup = await executeApprovedRemediation(req1.approval.id, {
          triggeredBy: 'engineer',
          now: 108600,
          client: conn1,
        });
        assert.equal(dup.ok, false);
        assert.equal(dup.status, 409);

        const claimed = await claimPendingRemediations('vm-1', { now: 109000, client: conn1 });
        assert.equal(claimed.length, 1);
        assert.equal(claimed[0].status, 'running');

        // Second claim returns empty since it is already running
        const claimedAgain = await claimPendingRemediations('vm-1', { now: 109100, client: conn1 });
        assert.equal(claimedAgain.length, 0);

        const recorded = await recordRemediationResult(exec1Id, {
          status: 'succeeded',
          exitCode: 0,
          stdout: 'Service restarted',
          stderr: '',
          now: 109500,
          client: conn1,
        });
        assert.equal(recorded.ok, true);
        assert.equal(recorded.execution.status, 'succeeded');

        // 4) Failed execution capture via injected failing executor
        await ingestMetric({ hostId: 'vm-1', name: 'service.active', value: 0, unit: 'state', timestamp: 110000 }, conn1);
        await evaluateAllHostAlerts(111000, conn1);
        const svcAlert = (await queryAlerts({ hostId: 'vm-1', status: 'open' }, conn1)).find((a) => a.alertType === 'service_down');
        const svcAnalysis = await analyzeAlertById(svcAlert.id, { now: 112000, client: conn1 });
        const req3 = await requestApprovalForAnalysis(svcAnalysis.id, {
          requestedBy: 'engineer',
          now: 113000,
          client: conn1,
        });
        await decideApproval(req3.approval.id, {
          decision: 'approve',
          decidedBy: 'engineer',
          now: 114000,
          client: conn1,
        });
        const failedExec = await executeApprovedRemediation(req3.approval.id, {
          triggeredBy: 'engineer',
          now: 115000,
          executor: async () => ({
            status: 'failed',
            exitCode: 5,
            stdout: '',
            stderr: 'Unit api-server.service not found',
            errorMessage: 'systemctl exited with code 5',
          }),
          client: conn1,
        });
        assert.equal(failedExec.ok, true);
        assert.equal(failedExec.execution.status, 'failed');
        assert.equal(failedExec.execution.exitCode, 5);
        exec2Id = failedExec.execution.id;
      } finally {
        await conn1.end();
      }

      const conn2 = await open();
      try {
        const ex1 = await getRemediationById(exec1Id, conn2);
        const ex2 = await getRemediationById(exec2Id, conn2);
        assert.equal(ex1.status, 'succeeded');
        assert.equal(ex1.stdout, 'Service restarted');
        assert.equal(ex2.status, 'failed');
        assert.match(ex2.stderr, /not found/);

        const audits = await queryAuditEvents({ hostId: 'vm-1', limit: 30 }, conn2);
        const types = audits.map((e) => e.eventType);
        assert.ok(types.includes('remediation.blocked'));
        assert.ok(types.includes('remediation.queued'));
        assert.ok(types.includes('remediation.started'));
        assert.ok(types.includes('remediation.succeeded'));
        assert.ok(types.includes('remediation.failed'));
      } finally {
        await conn2.end();
      }
    } finally {
      await setup.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
      await setup.end();
    }
  },
);
