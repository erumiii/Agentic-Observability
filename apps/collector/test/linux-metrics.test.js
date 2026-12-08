import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCpu, parseMemory, parseNetwork, readLinuxMetrics } from '../src/linux-metrics.js';

test('CPU utilization uses delta rather than cumulative boot-time percentage', () => {
  assert.equal(parseCpu('cpu  100 0 100 800 0 0 0 0 0 0', 'cpu  120 0 120 810 0 0 0 0 0 0'), 80);
});

test('memory used excludes reclaimable memory and network ignores loopback', () => {
  assert.deepEqual(parseMemory('MemTotal: 4096000 kB\nMemAvailable: 2048000 kB\n'), { usedMb: 2000, totalMb: 4000 });
  assert.deepEqual(parseNetwork('Inter-| Receive | Transmit\n face |bytes packets |bytes packets\n lo: 300 0 0 0 0 0 0 0 400 0 0 0 0 0 0 0\n eth0: 1000 0 0 0 0 0 0 0 2000 0 0 0 0 0 0 0\n'), { receivedBytes: 1000, transmittedBytes: 2000 });
});

test('one Linux collection cycle emits finite ingest-compatible host metrics and heartbeat', async () => {
  const cpu = ['cpu  100 0 100 800 0 0 0 0 0 0', 'cpu  120 0 120 810 0 0 0 0 0 0'];
  const files = {
    '/proc/meminfo': 'MemTotal: 4096000 kB\nMemAvailable: 2048000 kB\n',
    '/proc/net/dev': 'lo: 300 0 0 0 0 0 0 0 400 0 0 0 0 0 0 0\neth0: 1000 0 0 0 0 0 0 0 2000 0 0 0 0 0 0 0',
  };
  const samples = await readLinuxMetrics({ hostId: 'vm-1', timestamp: 1710000000000, readFile: async (path) => path === '/proc/stat' ? cpu.shift() : files[path], disk: async () => 'Size Used Available\n214748364800 128849018880 85899345920\n', wait: async () => {}, load: () => [1.5] });
  assert.deepEqual(Object.fromEntries(samples.map(({ name, value }) => [name, value])), {
    'cpu.utilization': 80, 'memory.used': 2000, 'memory.total': 4000,
    'disk.used': 120, 'disk.total': 200, 'network.rx_bytes': 1000,
    'network.tx_bytes': 2000, 'load.1m': 1.5, 'host.heartbeat': 1,
  });
  assert.ok(samples.every((sample) => sample.hostId === 'vm-1' && sample.timestamp === 1710000000000 && typeof sample.unit === 'string' && Number.isFinite(sample.value)));
});

test('configured systemd unit health is emitted without hiding a stopped service', async () => {
  const cpu = ['cpu  100 0 100 800 0 0 0 0 0 0', 'cpu  120 0 120 810 0 0 0 0 0 0'];
  const files = { '/proc/meminfo': 'MemTotal: 4096000 kB\nMemAvailable: 2048000 kB\n', '/proc/net/dev': 'eth0: 1000 0 0 0 0 0 0 0 2000 0 0 0 0 0 0 0' };
  const samples = await readLinuxMetrics({ hostId: 'vm-1', timestamp: 1710000000000, serviceName: 'nginx.service', serviceActive: async (unit) => { assert.equal(unit, 'nginx.service'); return false; }, readFile: async (path) => path === '/proc/stat' ? cpu.shift() : files[path], disk: async () => 'Size Used Available\n214748364800 128849018880 85899345920\n', wait: async () => {}, load: () => [1.5] });
  assert.deepEqual(samples.find((sample) => sample.name === 'service.active'), { hostId: 'vm-1', name: 'service.active', value: 0, unit: 'boolean', timestamp: 1710000000000 });
});
