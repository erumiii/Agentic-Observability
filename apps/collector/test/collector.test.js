import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMetricPayload } from '../src/protocol.js';

test('buildMetricPayload includes host id, metric name, value, unit, and timestamp', () => {
  const payload = buildMetricPayload({
    hostId: 'vm-1',
    name: 'cpu.utilization',
    value: 81.2,
    unit: 'percent',
    timestamp: 1710000000000,
  });

  assert.deepEqual(payload, {
    hostId: 'vm-1',
    name: 'cpu.utilization',
    value: 81.2,
    unit: 'percent',
    timestamp: 1710000000000,
  });
});
