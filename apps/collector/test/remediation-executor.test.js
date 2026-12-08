import test from 'node:test';
import assert from 'node:assert/strict';
import {
  executeWhitelistedAction,
  pollAndExecuteRemediations,
  resolveWhitelistedCommand,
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
