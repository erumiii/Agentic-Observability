import test from 'node:test';
import assert from 'node:assert/strict';
import { handleMetricsIngest } from '../src/metrics-route.js';
import { resetMetricsStore, listMetrics } from '../src/storage.js';

test('handleMetricsIngest stores a sample and returns 201', async () => {
  resetMetricsStore();

  const response = await handleMetricsIngest({
    hostId: 'vm-1',
    name: 'cpu.utilization',
    value: 81.2,
    unit: 'percent',
    timestamp: 1710000000000,
  });

  assert.equal(response.status, 201);
  assert.equal(response.body.id, 'metric_1');
  assert.equal(listMetrics().length, 1);
});
