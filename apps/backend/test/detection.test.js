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
