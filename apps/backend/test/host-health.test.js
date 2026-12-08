import test from 'node:test';
import assert from 'node:assert/strict';
import { createMetricsServer } from '../src/server.js';

test('host health endpoint surfaces stale heartbeat even when no new ingest arrives', async () => {
  let samples = [{ name: 'host.heartbeat', value: 1, timestamp: 1000 }];
  const server = createMetricsServer({ token: 'secret', now: () => 31000, query: async (hostId, name, from, to) => {
    assert.equal(hostId, 'vm-1');
    assert.equal(name, 'host.heartbeat');
    assert.deepEqual([from, to], [1000, 31001]);
    return samples.filter((sample) => sample.timestamp >= from && sample.timestamp < to);
  } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/hosts/vm-1/health`;
    const headers = { authorization: 'Bearer secret' };
    assert.equal((await fetch(url)).status, 401);
    assert.deepEqual(await (await fetch(url, { headers })).json(), { hostId: 'vm-1', status: 'healthy' });
    samples = [];
    assert.deepEqual(await (await fetch(url, { headers })).json(), { hostId: 'vm-1', status: 'stale' });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
