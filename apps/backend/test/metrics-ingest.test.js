import test from 'node:test';
import assert from 'node:assert/strict';
import { ingestMetric, resetMetricsStore } from '../src/storage.js';

test('ingestMetric stores one metric sample and returns an id', async () => {
  resetMetricsStore();

  const id = await ingestMetric({
    hostId: 'vm-1',
    name: 'memory.used',
    value: 2048,
    unit: 'mb',
    timestamp: 1710000000000,
  });

  assert.equal(typeof id, 'string');
  assert.ok(id.length > 0);
});
