import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMetricsServer } from '../src/server.js';

async function startServer() {
  const server = createMetricsServer({
    token: 'collector-secret-token',
    dashboardPassword: 'engineer-secret-pass',
    dashboardUsername: 'engineer',
    listHostsFn: async () => [],
    listCatalogFn: async () => [],
    loadDashboardFn: async () => ({ timeRangeMs: 900000, panels: [], updatedAt: null }),
    saveDashboardFn: async (cfg) => cfg,
    metricExistsFn: async () => true,
    evaluateAllAlertsFn: async () => {},
    queryAlertsFn: async () => [],
    persistAuditFn: async (ev) => ev,
    queryAuditFn: async () => [],
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test('scripts/install-collector.sh uses LF line endings, supports --uninstall, and contains no secrets', () => {
  const script = readFileSync('scripts/install-collector.sh', 'utf8');
  assert.equal(script.includes('\r'), false, 'installer script must use LF line endings only');
  assert.match(script, /^#!\/usr\/bin\/env bash\n/);
  assert.match(script, /--uninstall/);
  assert.match(script, /--purge/);
  assert.equal(script.includes('collector-secret-token'), false);
  assert.equal(script.includes('dev-collector-token'), false);
});

test('GET /collector/install.sh and Bearer-authenticated /collector/files/<name> enforce allowlist and prevent traversal', async () => {
  const srv = await startServer();
  try {
    const installRes = await fetch(`${srv.baseUrl}/collector/install.sh`);
    assert.equal(installRes.status, 200);
    assert.match(installRes.headers.get('content-type') ?? '', /text\/x-shellscript/);
    const installText = await installRes.text();
    assert.match(installText, /^#!\/usr\/bin\/env bash\n/);
    assert.equal(installText.includes('collector-secret-token'), false);
    assert.equal(installText.includes('engineer-secret-pass'), false);

    // Unauthenticated collector file request must be rejected.
    const noAuth = await fetch(`${srv.baseUrl}/collector/files/main.js`);
    assert.equal(noAuth.status, 401);

    // Engineer cookie must NOT access collector distribution files either (or lacks bearer token).
    const loginRes = await fetch(`${srv.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'engineer', password: 'engineer-secret-pass' }),
    });
    const cookieHeader = loginRes.headers.get('set-cookie').split(';')[0];
    const cookieAttempt = await fetch(`${srv.baseUrl}/collector/files/main.js`, {
      headers: { cookie: cookieHeader },
    });
    assert.equal(cookieAttempt.status, 401);

    // Valid Bearer METRICS_TOKEN can download every allowlisted collector file.
    const expectedFiles = [
      'collector.js',
      'host-metrics.js',
      'linux-metrics.js',
      'main.js',
      'protocol.js',
      'remediation-executor.js',
      'observability-collector.service',
    ];
    for (const fileName of expectedFiles) {
      const okRes = await fetch(`${srv.baseUrl}/collector/files/${fileName}`, {
        headers: { authorization: 'Bearer collector-secret-token' },
      });
      assert.equal(okRes.status, 200, `expected 200 for ${fileName}`);
      const content = await okRes.text();
      assert.ok(content.length > 0);
    }

    // Disallowed filenames and path traversal attempts must return 404.
    const blockedPaths = [
      '/collector/files/secret.env',
      '/collector/files/..%2fbackend%2fsrc%2fauth.js',
      '/collector/files/auth.js',
      '/collector/files/src/main.js',
    ];
    for (const badPath of blockedPaths) {
      const badRes = await fetch(`${srv.baseUrl}${badPath}`, {
        headers: { authorization: 'Bearer collector-secret-token' },
      });
      assert.equal(badRes.status, 404, `expected 404 for ${badPath}`);
    }
  } finally {
    await srv.close();
  }
});
