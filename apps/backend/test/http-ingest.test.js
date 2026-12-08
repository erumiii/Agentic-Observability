import test from 'node:test';
import assert from 'node:assert/strict';
import { createMetricsServer } from '../src/server.js';

test('HTTP ingest rejects unauthorized requests and persists an authorized collector sample', async () => {
  const saved = [];
  const server = createMetricsServer({ token: 'secret', store: async (sample) => { saved.push(sample); return '42'; } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/metrics/ingest`;
    const sample = { hostId: 'vm-1', name: 'host.heartbeat', value: 1, unit: 'count', timestamp: 1710000000000 };
    const noAuth = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sample) });
    assert.equal(noAuth.status, 401);
    assert.equal(saved.length, 0);
    const authorized = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer secret', 'content-type': 'application/json' }, body: JSON.stringify(sample) });
    assert.equal(authorized.status, 201);
    assert.deepEqual(await authorized.json(), { id: '42' });
    assert.deepEqual(saved, [sample]);
    const invalid = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer secret', 'content-type': 'application/json' }, body: JSON.stringify({ ...sample, value: 'not a number' }) });
    assert.equal(invalid.status, 400);
    assert.equal(saved.length, 1);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
