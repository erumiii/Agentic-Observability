import test from 'node:test';
import assert from 'node:assert/strict';
import { proposeRemediation } from '../src/hermes.js';

test('proposeRemediation only returns a whitelisted action', () => {
  const proposal = proposeRemediation({ type: 'cpu_high' });

  assert.ok(['restart_service', 'scale_service', 'clear_queue', 'toggle_mode'].includes(proposal.action));
});
