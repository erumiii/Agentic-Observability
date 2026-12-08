import test from 'node:test';
import assert from 'node:assert/strict';
import { createMetricsServer } from '../src/server.js';

async function startTestServer(overrides = {}) {
  const server = createMetricsServer({
    token: 'collector-secret-token',
    dashboardPassword: 'engineer-secret-pass',
    dashboardUsername: 'engineer',
    listHostsFn: async () => [],
    listCatalogFn: async () => [],
    loadDashboardFn: async () => ({ timeRangeMs: 900000, panels: [], updatedAt: null }),
    saveDashboardFn: async (cfg) => ({ ...cfg, updatedAt: '2026-12-08T00:00:00.000Z' }),
    metricExistsFn: async () => true,
    evaluateAllAlertsFn: async () => {},
    queryAlertsFn: async () => [],
    persistAuditFn: async (ev) => ({ id: '1', ...ev }),
    queryAuditFn: async () => [],
    ...overrides,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return {
    baseUrl,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test('unauthenticated reads and saves are denied and collector token cannot access engineer routes', async () => {
  const srv = await startTestServer();
  try {
    const routes = [
      ['GET', '/api/hosts'],
      ['GET', '/api/metrics/catalog'],
      ['GET', '/api/metrics/query?hostId=vm-1&name=cpu.utilization&from=1000&to=2000&limit=10'],
      ['GET', '/api/dashboard'],
      ['PUT', '/api/dashboard'],
      ['GET', '/api/alerts'],
      ['GET', '/api/audit'],
    ];

    for (const [method, path] of routes) {
      const noAuth = await fetch(`${srv.baseUrl}${path}`, {
        method,
        headers: method === 'PUT' ? { 'content-type': 'application/json' } : {},
        body: method === 'PUT' ? JSON.stringify({ timeRangeMs: 900000, panels: [] }) : undefined,
      });
      assert.equal(noAuth.status, 401, `expected 401 without cookie for ${method} ${path}`);

      const withCollectorToken = await fetch(`${srv.baseUrl}${path}`, {
        method,
        headers: {
          authorization: 'Bearer collector-secret-token',
          ...(method === 'PUT' ? { 'content-type': 'application/json' } : {}),
        },
        body: method === 'PUT' ? JSON.stringify({ timeRangeMs: 900000, panels: [] }) : undefined,
      });
      assert.equal(withCollectorToken.status, 401, `expected 401 with collector token for ${method} ${path}`);
    }
  } finally {
    await srv.close();
  }
});

test('authorized engineer gets HttpOnly SameSite=Strict cookie, can read/save view, and served UI contains no collector secret', async () => {
  const srv = await startTestServer();
  try {
    const htmlRes = await fetch(`${srv.baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    const jsRes = await fetch(`${srv.baseUrl}/client.js`);
    assert.equal(jsRes.status, 200);
    const js = await jsRes.text();
    assert.equal(html.includes('collector-secret-token'), false);
    assert.equal(js.includes('collector-secret-token'), false);
    assert.equal(js.includes('METRICS_TOKEN'), false);

    const badLogin = await fetch(`${srv.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'engineer', password: 'wrong' }),
    });
    assert.equal(badLogin.status, 401);

    const loginRes = await fetch(`${srv.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'engineer', password: 'engineer-secret-pass' }),
    });
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers.get('set-cookie');
    assert.ok(setCookie);
    assert.match(setCookie, /obs_session=/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    const cookieHeader = setCookie.split(';')[0];

    const readRes = await fetch(`${srv.baseUrl}/api/dashboard`, { headers: { cookie: cookieHeader } });
    assert.equal(readRes.status, 200);

    const saveRes = await fetch(`${srv.baseUrl}/api/dashboard`, {
      method: 'PUT',
      headers: { cookie: cookieHeader, 'content-type': 'application/json' },
      body: JSON.stringify({ timeRangeMs: 3600000, panels: [{ hostId: 'vm-1', metricName: 'cpu.utilization', order: 0 }] }),
    });
    assert.equal(saveRes.status, 200);
    const saved = await saveRes.json();
    assert.equal(saved.timeRangeMs, 3600000);
    assert.equal(saved.panels.length, 1);

    const logoutRes = await fetch(`${srv.baseUrl}/auth/logout`, { method: 'POST', headers: { cookie: cookieHeader } });
    assert.equal(logoutRes.status, 200);
    assert.match(logoutRes.headers.get('set-cookie'), /Max-Age=0/);
  } finally {
    await srv.close();
  }
});

test('dashboard auth fails closed when dashboardPassword is not configured', async () => {
  const srv = await startTestServer({ dashboardPassword: '' });
  try {
    const loginRes = await fetch(`${srv.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'engineer', password: '' }),
    });
    assert.equal(loginRes.status, 401);
  } finally {
    await srv.close();
  }
});
