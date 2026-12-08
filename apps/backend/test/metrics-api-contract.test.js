import test from 'node:test';
import assert from 'node:assert/strict';
import { handleMetricsIngest, handleMetricsQuery } from '../src/metrics-route.js';

const sample = { hostId: 'vm-1', name: 'cpu.utilization', value: 81.2, unit: 'percent', timestamp: 1710000000000 };

test('ingest preserves 201 and id for a valid sample', async () => {
  const result = await handleMetricsIngest(sample, async (input) => {
    assert.deepEqual(input, sample);
    return '42';
  });
  assert.deepEqual(result, { status: 201, body: { id: '42' } });
});

test('ingest rejects invalid samples without writing to storage', async () => {
  let called = false;
  const result = await handleMetricsIngest({ ...sample, value: NaN }, async () => { called = true; });
  assert.deepEqual(result, { status: 400, body: { error: 'Invalid metric sample' } });
  assert.equal(called, false);
});

test('ingest returns 503 when database is unavailable', async () => {
  const result = await handleMetricsIngest(sample, async () => { throw new Error('connection unavailable'); });
  assert.deepEqual(result, { status: 503, body: { error: 'Metrics storage unavailable' } });
});

test('ingest rejects missing host and out-of-range timestamp', async () => {
  const store = async () => { throw new Error('should not write'); };
  assert.equal((await handleMetricsIngest({ ...sample, hostId: ' ' }, store)).status, 400);
  assert.equal((await handleMetricsIngest({ ...sample, timestamp: 9000000000000000 }, store)).status, 400);
});

test('query rejects reversed and non-date ranges before storage access', async () => {
  const query = async () => { throw new Error('should not query'); };
  assert.equal((await handleMetricsQuery({ hostId: 'vm-1', name: 'cpu.utilization', from: 2000, to: 1000 }, query)).status, 400);
  assert.equal((await handleMetricsQuery({ hostId: 'vm-1', name: 'cpu.utilization', from: 0, to: 9000000000000000 }, query)).status, 400);
});

test('query returns filtered rows through the same backend boundary', async () => {
  const result = await handleMetricsQuery({ hostId: 'vm-1', name: 'cpu.utilization', from: 1000, to: 2000 }, async (...args) => {
    assert.deepEqual(args, ['vm-1', 'cpu.utilization', 1000, 2000]);
    return [{ ...sample, timestamp: 1500 }];
  });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, [{ ...sample, timestamp: 1500 }]);
});
