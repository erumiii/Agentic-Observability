import test from 'node:test';
import assert from 'node:assert/strict';
import { collectHostMetrics } from '../src/host-metrics.js';

test('collectHostMetrics returns normalized samples for cpu, memory, disk, and heartbeat', () => {
  const samples = collectHostMetrics({
    hostId: 'vm-1',
    cpuUtilization: 81.2,
    memoryUsedMb: 2048,
    memoryTotalMb: 4096,
    diskUsedGb: 120,
    diskTotalGb: 200,
    timestamp: 1710000000000,
  });

  assert.deepEqual(samples, [
    { hostId: 'vm-1', name: 'cpu.utilization', value: 81.2, unit: 'percent', timestamp: 1710000000000 },
    { hostId: 'vm-1', name: 'memory.used', value: 2048, unit: 'mb', timestamp: 1710000000000 },
    { hostId: 'vm-1', name: 'memory.total', value: 4096, unit: 'mb', timestamp: 1710000000000 },
    { hostId: 'vm-1', name: 'disk.used', value: 120, unit: 'gb', timestamp: 1710000000000 },
    { hostId: 'vm-1', name: 'disk.total', value: 200, unit: 'gb', timestamp: 1710000000000 },
    { hostId: 'vm-1', name: 'host.heartbeat', value: 1, unit: 'count', timestamp: 1710000000000 },
  ]);
});
