import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMetricPicker } from '../src/metric-picker.js';

test('renderMetricPicker marks selected metrics as checked', () => {
  const html = renderMetricPicker([
    { name: 'cpu.utilization', selected: true },
    { name: 'memory.used', selected: false },
  ]);

  assert.match(html, /cpu\.utilization/);
  assert.match(html, /checked/);
  assert.match(html, /memory\.used/);
});
