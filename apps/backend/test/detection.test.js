import test from 'node:test';
import assert from 'node:assert/strict';
import { detectAlerts } from '../src/detection.js';

test('detectAlerts flags sustained CPU pressure', () => {
  const alerts = detectAlerts([
    { name: 'cpu.utilization', value: 91, timestamp: 1 },
    { name: 'cpu.utilization', value: 93, timestamp: 2 },
    { name: 'cpu.utilization', value: 95, timestamp: 3 },
  ]);

  assert.ok(alerts.some((alert) => alert.type === 'cpu_high'));
});

test('detectAlerts flags a stale heartbeat', () => {
  const alerts = detectAlerts([]);

  assert.ok(alerts.some((alert) => alert.type === 'missing_heartbeat'));
});

test('detectAlerts marks last heartbeat stale after two collector intervals', () => {
  assert.equal(detectAlerts([{ name: 'host.heartbeat', value: 1, timestamp: 1000 }], 31001).some((alert) => alert.type === 'missing_heartbeat'), true);
  assert.equal(detectAlerts([{ name: 'host.heartbeat', value: 1, timestamp: 1000 }], 31000).some((alert) => alert.type === 'missing_heartbeat'), false);
});

test('detectAlerts flags memory_high from utilization or used/total pairs and recovers', () => {
  const highUtil = detectAlerts([
    { name: 'memory.utilization', value: 91, timestamp: 1 },
    { name: 'memory.utilization', value: 92, timestamp: 2 },
    { name: 'memory.utilization', value: 94, timestamp: 3 },
  ]);
  assert.ok(highUtil.some((a) => a.type === 'memory_high'));

  const pairedHigh = detectAlerts([
    { name: 'memory.used', value: 920, timestamp: 10 },
    { name: 'memory.total', value: 1000, timestamp: 10 },
    { name: 'memory.used', value: 930, timestamp: 20 },
    { name: 'memory.total', value: 1000, timestamp: 20 },
    { name: 'memory.used', value: 950, timestamp: 30 },
    { name: 'memory.total', value: 1000, timestamp: 30 },
  ]);
  assert.ok(pairedHigh.some((a) => a.type === 'memory_high'));

  const recovered = detectAlerts([
    { name: 'memory.used', value: 920, timestamp: 10 },
    { name: 'memory.total', value: 1000, timestamp: 10 },
    { name: 'memory.used', value: 930, timestamp: 20 },
    { name: 'memory.total', value: 1000, timestamp: 20 },
    { name: 'memory.used', value: 950, timestamp: 30 },
    { name: 'memory.total', value: 1000, timestamp: 30 },
    { name: 'memory.used', value: 600, timestamp: 40 },
    { name: 'memory.total', value: 1000, timestamp: 40 },
  ]);
  assert.equal(recovered.some((a) => a.type === 'memory_high'), false);
});

test('detectAlerts flags disk_high and service_down accurately', () => {
  const alerts = detectAlerts([
    { name: 'disk.used', value: 9200, timestamp: 10 },
    { name: 'disk.total', value: 10000, timestamp: 10 },
    { name: 'service.active', value: 0, timestamp: 10 },
  ]);
  assert.ok(alerts.some((a) => a.type === 'disk_high'));
  assert.ok(alerts.some((a) => a.type === 'service_down'));

  const healthy = detectAlerts([
    { name: 'disk.used', value: 5000, timestamp: 20 },
    { name: 'disk.total', value: 10000, timestamp: 20 },
    { name: 'service.active', value: 1, timestamp: 20 },
  ]);
  assert.equal(healthy.some((a) => a.type === 'disk_high'), false);
  assert.equal(healthy.some((a) => a.type === 'service_down'), false);
});
