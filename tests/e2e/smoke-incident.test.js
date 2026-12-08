import test from 'node:test';
import assert from 'node:assert/strict';
import { runSmokeIncident } from '../../apps/backend/src/smoke.js';

test('runSmokeIncident detects an alert, requests approval, and records remediation', async () => {
  const result = await runSmokeIncident();

  assert.equal(result.alertRaised, true);
  assert.equal(result.approvalRequested, true);
  assert.equal(result.remediationExecuted, true);
  assert.equal(result.auditRecorded, true);
});
