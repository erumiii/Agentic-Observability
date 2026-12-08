import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMetricPicker } from '../src/metric-picker.js';
import { renderTimeSeriesChart } from '../src/chart.js';
import { renderDashboard } from '../src/dashboard.js';
import { renderAlertList } from '../src/alert-list.js';
import { escapeHtml } from '../src/escape.js';

test('renderMetricPicker marks selected metrics as checked', () => {
  const html = renderMetricPicker([
    { name: 'cpu.utilization', selected: true },
    { name: 'memory.used', selected: false },
  ]);

  assert.match(html, /cpu\.utilization/);
  assert.match(html, /checked/);
  assert.match(html, /memory\.used/);
});

test('renderTimeSeriesChart renders SVG polyline for samples and honest empty state when empty', () => {
  const emptyHtml = renderTimeSeriesChart({
    hostId: 'vm-empty',
    metricName: 'cpu.utilization',
    unit: 'percent',
    samples: [],
  });
  assert.match(emptyHtml, /No samples recorded/);
  assert.doesNotMatch(emptyHtml, /<svg/);

  const chartHtml = renderTimeSeriesChart({
    hostId: 'vm-1',
    metricName: 'cpu.utilization',
    unit: 'percent',
    samples: [
      { value: 25, timestamp: 1710000000000 },
      { value: 65, timestamp: 1710000015000 },
    ],
  });
  assert.match(chartHtml, /<svg/);
  assert.match(chartHtml, /<polyline/);
  assert.match(chartHtml, /65 percent/);
});

test('HTML in untrusted host or metric names is escaped and cannot execute', () => {
  const xssPayload = '<img src=x onerror=alert(1)><script>alert(1)</script>';
  assert.equal(escapeHtml(xssPayload).includes('<script>'), false);

  const chartHtml = renderTimeSeriesChart({
    hostId: xssPayload,
    metricName: xssPayload,
    unit: xssPayload,
    samples: [],
  });
  assert.equal(chartHtml.includes('<script>'), false);
  assert.equal(chartHtml.includes('<img'), false);
  assert.match(chartHtml, /&lt;script&gt;/);

  const dashHtml = renderDashboard({
    hosts: [xssPayload],
    alerts: [{ type: xssPayload }],
  });
  assert.equal(dashHtml.includes('<script>'), false);
  assert.equal(dashHtml.includes('<img'), false);

  const pickerHtml = renderMetricPicker([{ name: xssPayload, selected: true }]);
  assert.equal(pickerHtml.includes('<script>'), false);

  const alertsHtml = renderAlertList([{ type: xssPayload }]);
  assert.equal(alertsHtml.includes('<script>'), false);
});
