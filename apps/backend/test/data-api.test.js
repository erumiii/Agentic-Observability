import test from 'node:test';
import assert from 'node:assert/strict';
import { createMetricsServer } from '../src/server.js';
import { queryMetrics } from '../src/storage.js';

async function loginCookie(baseUrl) {
  const res = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'engineer', password: 'secret-password' }),
  });
  return res.headers.get('set-cookie').split(';')[0];
}

test('read-only data APIs list hosts with heartbeat health, catalog, bounded queries, and reject invalid inputs', async () => {
  const samples = [
    { id: '1', hostId: 'vm-1', name: 'host.heartbeat', value: 1, unit: 'count', timestamp: 95000 },
    { id: '2', hostId: 'vm-1', name: 'cpu.utilization', value: 42.5, unit: 'percent', timestamp: 90000 },
    { id: '3', hostId: 'vm-1', name: 'cpu.utilization', value: 55.0, unit: 'percent', timestamp: 95000 },
    { id: '4', hostId: 'vm-2', name: 'memory.used', value: 512, unit: 'MiB', timestamp: 50000 },
  ];

  const server = createMetricsServer({
    token: 'ingest-token',
    dashboardPassword: 'secret-password',
    now: () => 100000,
    listHostsFn: async () => [
      { hostId: 'vm-1', lastHeartbeat: 95000, lastSampleAt: 95000 },
      { hostId: 'vm-2', lastHeartbeat: null, lastSampleAt: 50000 },
    ],
    query: async (hostId, name, from, to) =>
      samples.filter((s) => s.hostId === hostId && s.name === name && s.timestamp >= from && s.timestamp < to),
    listCatalogFn: async ({ hostId, limit }) => {
      const unique = [];
      const seen = new Set();
      for (const s of samples) {
        if (hostId && s.hostId !== hostId) continue;
        const key = `${s.hostId}:${s.name}:${s.unit}`;
        if (!seen.has(key)) {
          seen.add(key);
          unique.push({ hostId: s.hostId, name: s.name, unit: s.unit });
        }
      }
      return unique.slice(0, limit);
    },
    metricExistsFn: async (hostId, name) => samples.some((s) => s.hostId === hostId && s.name === name),
    queryBoundedFn: async ({ hostId, name, from, to, limit }) =>
      samples
        .filter((s) => s.hostId === hostId && s.name === name && s.timestamp >= from && s.timestamp < to)
        .slice(0, limit),
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const cookie = await loginCookie(baseUrl);

    const hostsRes = await fetch(`${baseUrl}/api/hosts`, { headers: { cookie } });
    assert.equal(hostsRes.status, 200);
    const hostsJson = await hostsRes.json();
    assert.deepEqual(
      hostsJson.hosts.map((h) => ({ hostId: h.hostId, status: h.status })),
      [
        { hostId: 'vm-1', status: 'healthy' },
        { hostId: 'vm-2', status: 'stale' },
      ],
    );

    const catRes = await fetch(`${baseUrl}/api/metrics/catalog?hostId=vm-1`, { headers: { cookie } });
    assert.equal(catRes.status, 200);
    const catJson = await catRes.json();
    assert.equal(catJson.metrics.length, 2);

    const okQuery = await fetch(
      `${baseUrl}/api/metrics/query?hostId=vm-1&name=cpu.utilization&from=80000&to=100000&limit=1`,
      { headers: { cookie } },
    );
    assert.equal(okQuery.status, 200);
    const okData = await okQuery.json();
    assert.equal(okData.samples.length, 1);
    assert.equal(okData.samples[0].value, 42.5);

    const emptyQuery = await fetch(
      `${baseUrl}/api/metrics/query?hostId=vm-1&name=cpu.utilization&from=1000&to=2000&limit=10`,
      { headers: { cookie } },
    );
    assert.equal(emptyQuery.status, 200);
    assert.deepEqual((await emptyQuery.json()).samples, []);

    const unknownMetric = await fetch(
      `${baseUrl}/api/metrics/query?hostId=vm-1&name=does.not.exist&from=1000&to=2000&limit=10`,
      { headers: { cookie } },
    );
    assert.equal(unknownMetric.status, 404);

    const missingLimit = await fetch(
      `${baseUrl}/api/metrics/query?hostId=vm-1&name=cpu.utilization&from=1000&to=2000`,
      { headers: { cookie } },
    );
    assert.equal(missingLimit.status, 400);

    const hugeLimit = await fetch(
      `${baseUrl}/api/metrics/query?hostId=vm-1&name=cpu.utilization&from=1000&to=2000&limit=99999`,
      { headers: { cookie } },
    );
    assert.equal(hugeLimit.status, 400);

    const reversedRange = await fetch(
      `${baseUrl}/api/metrics/query?hostId=vm-1&name=cpu.utilization&from=5000&to=1000&limit=10`,
      { headers: { cookie } },
    );
    assert.equal(reversedRange.status, 400);

    const hugeRange = await fetch(
      `${baseUrl}/api/metrics/query?hostId=vm-1&name=cpu.utilization&from=0&to=9000000000&limit=10`,
      { headers: { cookie } },
    );
    assert.equal(hugeRange.status, 400);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Hermes direct queryMetrics signature remains independent of dashboard config', () => {
  assert.equal(typeof queryMetrics, 'function');
  assert.equal(queryMetrics.length, 4);
});
