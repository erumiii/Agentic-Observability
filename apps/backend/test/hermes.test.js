import test from 'node:test';
import assert from 'node:assert/strict';
import { WHITELIST_ACTIONS, analyzeIncident, proposeRemediation } from '../src/hermes.js';

test('proposeRemediation only returns a whitelisted action', () => {
  const proposal = proposeRemediation({ type: 'cpu_high' });

  assert.ok(WHITELIST_ACTIONS.includes(proposal.action));
});

test('analyzeIncident uses metric window, host metadata, and remediation history while enforcing whitelist', () => {
  const baseContext = {
    hostId: 'vm-1',
    windowMs: 900000,
    metricSummary: {
      'cpu.utilization': { unit: 'percent', count: 3, min: 92, max: 97, avg: 94.7, latest: 97, latestTimestamp: 3000, trend: 'rising' },
      'load.1m': { unit: 'load', count: 3, min: 3.8, max: 4.5, avg: 4.1, latest: 4.5, latestTimestamp: 3000, trend: 'rising' },
    },
    hostMetadata: { hostId: 'vm-1', hostname: 'vm-1', serviceName: 'api-server', environment: 'production' },
    recentAlerts: [{ id: '1', alertType: 'cpu_high', status: 'open' }],
    remediationHistory: [],
  };

  const firstCpu = analyzeIncident({
    alert: { id: '1', hostId: 'vm-1', alertType: 'cpu_high' },
    context: baseContext,
  });
  assert.equal(firstCpu.recommendedAction, 'restart_service');
  assert.equal(firstCpu.targetService, 'api-server');
  assert.equal(firstCpu.confidence, 'high');
  assert.equal(firstCpu.requiresApproval, true);
  assert.match(firstCpu.diagnosis, /97%/);
  assert.match(firstCpu.diagnosis, /api-server/);

  const escalatedCpu = analyzeIncident({
    alert: { id: '1', hostId: 'vm-1', alertType: 'cpu_high' },
    context: {
      ...baseContext,
      remediationHistory: [
        { id: '9', eventType: 'remediation.executed', details: { action: 'restart_service' }, summary: 'Executed restart_service' },
      ],
    },
  });
  assert.equal(escalatedCpu.recommendedAction, 'scale_service');
  assert.ok(WHITELIST_ACTIONS.includes(escalatedCpu.recommendedAction));

  const missingHb = analyzeIncident({
    alert: { id: '2', hostId: 'vm-1', alertType: 'missing_heartbeat' },
    context: { ...baseContext, metricSummary: {} },
  });
  assert.equal(missingHb.recommendedAction, null);
  assert.equal(missingHb.requiresApproval, true);

  const diskHigh = analyzeIncident({
    alert: { id: '3', hostId: 'vm-1', alertType: 'disk_high' },
    context: {
      ...baseContext,
      metricSummary: {
        'disk.used': { unit: 'bytes', latest: 950, latestTimestamp: 3000 },
        'disk.total': { unit: 'bytes', latest: 1000, latestTimestamp: 3000 },
      },
    },
  });
  assert.equal(diskHigh.recommendedAction, 'clear_queue');
  assert.ok(WHITELIST_ACTIONS.includes(diskHigh.recommendedAction));

  const serviceDown = analyzeIncident({
    alert: { id: '4', hostId: 'vm-1', alertType: 'service_down' },
    context: baseContext,
  });
  assert.equal(serviceDown.recommendedAction, 'restart_service');
  assert.equal(serviceDown.confidence, 'high');
});
