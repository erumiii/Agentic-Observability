import test from 'node:test';
import assert from 'node:assert/strict';
import { ingestMetric, queryMetrics } from '../src/storage.js';

const sample = { hostId: 'vm-1', name: 'cpu.utilization', value: 81.2, unit: 'percent', timestamp: 1710000000000 };

test('ingestMetric returns persisted database id', async () => {
  const db = { query: async (sql, values) => {
    assert.match(sql, /INSERT INTO metrics/);
    assert.deepEqual(values, ['vm-1', 'cpu.utilization', 81.2, 'percent', new Date(1710000000000)]);
    return { rows: [{ id: '42' }] };
  } };
  assert.equal(await ingestMetric(sample, db), '42');
});

test('queryMetrics filters host, name and half-open timestamp range', async () => {
  const db = { query: async (sql, values) => {
    assert.match(sql, /host_id\s*=\s*\$1/);
    assert.match(sql, /metric_name\s*=\s*\$2/);
    assert.match(sql, /timestamp\s*>=\s*\$3/);
    assert.match(sql, /timestamp\s*<\s*\$4/);
    assert.deepEqual(values, ['vm-1', 'cpu.utilization', new Date(1000), new Date(2000)]);
    return { rows: [{ id: '42', host_id: 'vm-1', metric_name: 'cpu.utilization', value: 81.2, unit: 'percent', timestamp: new Date(1500) }] };
  } };
  assert.deepEqual(await queryMetrics('vm-1', 'cpu.utilization', 1000, 2000, db), [
    { id: '42', hostId: 'vm-1', name: 'cpu.utilization', value: 81.2, unit: 'percent', timestamp: 1500 },
  ]);
});
