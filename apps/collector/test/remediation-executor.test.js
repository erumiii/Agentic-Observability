import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  executeWhitelistedAction,
  loadRemediationMap,
  pollAndExecuteRemediations,
  resolveWhitelistedCommand,
  validateRemediationMap,
} from '../src/remediation-executor.js';

test('resolveWhitelistedCommand maps whitelisted actions and rejects injection attempts', () => {
  assert.deepEqual(
    resolveWhitelistedCommand({ action: 'restart_service', targetService: 'nginx.service' }),
    { ok: true, bin: 'systemctl', args: ['restart', 'nginx.service'], summary: 'systemctl restart nginx.service' },
  );
  assert.deepEqual(
    resolveWhitelistedCommand({ action: 'clear_queue', targetService: 'worker@1' }),
    { ok: true, bin: 'systemctl', args: ['kill', '-s', 'HUP', 'worker@1'], summary: 'systemctl kill -s HUP worker@1' },
  );

  assert.equal(resolveWhitelistedCommand({ action: 'arbitrary_shell', targetService: 'nginx' }).ok, false);
  assert.equal(resolveWhitelistedCommand({ action: 'restart_service', targetService: 'nginx; rm -rf /' }).ok, false);
  assert.equal(resolveWhitelistedCommand({ action: 'restart_service', targetService: '../etc/passwd' }).ok, false);
  assert.equal(resolveWhitelistedCommand({ action: 'restart_service', targetService: '-f' }).ok, false);
  assert.equal(resolveWhitelistedCommand({ action: 'restart_service', targetService: '' }).ok, false);
});

test('validateRemediationMap and loadRemediationMap enforce binary allowlist and safe args', () => {
  const valid = validateRemediationMap({
    redis: {
      clear_queue: { bin: 'redis-cli', args: ['FLUSHDB'] },
    },
    'orders-api': {
      scale_service: { bin: 'supervisorctl', args: ['restart', 'orders-worker'] },
    },
  });
  assert.equal(valid.ok, true);
  assert.deepEqual(
    resolveWhitelistedCommand({ action: 'clear_queue', targetService: 'redis' }, { actionMap: valid.map }),
    { ok: true, bin: 'redis-cli', args: ['FLUSHDB'], summary: 'redis-cli FLUSHDB' },
  );
  assert.deepEqual(
    resolveWhitelistedCommand({ action: 'restart_service', targetService: 'redis' }, { actionMap: valid.map }),
    { ok: true, bin: 'systemctl', args: ['restart', 'redis'], summary: 'systemctl restart redis' },
  );

  assert.equal(
    validateRemediationMap({
      redis: { clear_queue: { bin: 'sh', args: ['-c', 'echo hi'] } },
    }).ok,
    false,
  );
  assert.equal(
    validateRemediationMap({
      redis: { clear_queue: { bin: '/bin/bash', args: ['x'] } },
    }).ok,
    false,
  );
  assert.equal(
    validateRemediationMap({
      redis: { clear_queue: { bin: 'redis-cli', args: ['FLUSHDB; whoami'] } },
    }).ok,
    false,
  );
  assert.equal(
    validateRemediationMap({
      redis: { drop_db: { bin: 'redis-cli', args: ['FLUSHALL'] } },
    }).ok,
    false,
  );

  const dir = mkdtempSync(path.join(tmpdir(), 'rem-map-'));
  try {
    const goodPath = path.join(dir, 'good.json');
    writeFileSync(goodPath, JSON.stringify({ nginx: { toggle_mode: { bin: 'nginx', args: ['-s', 'reload'] } } }));
    const loaded = loadRemediationMap(goodPath);
    assert.deepEqual(loaded.nginx.toggle_mode, { bin: 'nginx', args: ['-s', 'reload'] });

    const badPath = path.join(dir, 'bad.json');
    writeFileSync(badPath, JSON.stringify({ nginx: { restart_service: { bin: 'bash', args: ['-c', 'id'] } } }));
    assert.throws(() => loadRemediationMap(badPath), /Invalid remediation map/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('executeWhitelistedAction captures stdout on success and exitCode/stderr on failure', async () => {
  const ok = await executeWhitelistedAction(
    { action: 'restart_service', targetService: 'api-server' },
    {
      runCommand: async (bin, args) => {
        assert.equal(bin, 'systemctl');
        assert.deepEqual(args, ['restart', 'api-server']);
        return { stdout: 'restarted\n', stderr: '' };
      },
    },
  );
  assert.equal(ok.status, 'succeeded');
  assert.equal(ok.exitCode, 0);
  assert.equal(ok.stdout, 'restarted\n');

  const fail = await executeWhitelistedAction(
    { action: 'restart_service', targetService: 'api-server' },
    {
      runCommand: async () => {
        const err = new Error('Unit not found');
        err.code = 5;
        err.stdout = '';
        err.stderr = 'Failed to restart api-server.service: Unit not found.';
        throw err;
      },
    },
  );
  assert.equal(fail.status, 'failed');
  assert.equal(fail.exitCode, 5);
  assert.match(fail.stderr, /Unit not found/);

  const rejected = await executeWhitelistedAction({
    action: 'restart_service',
    targetService: 'nginx && whoami',
  });
  assert.equal(rejected.status, 'failed');
  assert.equal(rejected.commandSummary, '(rejected)');
});

test('pollAndExecuteRemediations polls pending items and reports outcomes using collector token', async () => {
  const requests = [];
  const outcomes = await pollAndExecuteRemediations({
    hostId: 'vm-1',
    backendUrl: 'http://127.0.0.1:8080',
    token: 'collector-secret',
    request: async (url, init) => {
      requests.push({ url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
      if (init.method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            executions: [{ id: '12', action: 'restart_service', targetService: 'api-server' }],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ execution: { id: '12', status: 'succeeded' } }) };
    },
    execute: async () => ({
      status: 'succeeded',
      commandSummary: 'systemctl restart api-server',
      exitCode: 0,
      stdout: 'ok',
      stderr: '',
      errorMessage: null,
    }),
  });

  assert.deepEqual(outcomes, [{ id: '12', status: 'succeeded' }]);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].headers.authorization, 'Bearer collector-secret');
  assert.match(requests[0].url, /\/remediations\/pending\?hostId=vm-1/);
  assert.match(requests[1].url, /\/remediations\/12\/result/);
  assert.equal(requests[1].body.status, 'succeeded');
});
