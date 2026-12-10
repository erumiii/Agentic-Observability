import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMetricPicker } from '../src/metric-picker.js';
import { CHART_TYPES, renderMetricWidget, renderTimeSeriesChart } from '../src/chart.js';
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

test('renderMetricWidget supports all 6 chart models, multi-metric memory composition, thresholds, and XSS escaping', () => {
  assert.deepEqual(
    CHART_TYPES.map((t) => t.id),
    ['line', 'stacked_area', 'bar', 'pie', 'number', 'gauge'],
  );

  const multiSeries = [
    {
      metricName: 'memory.total',
      unit: 'MiB',
      samples: [
        { value: 8192, timestamp: 1710000000000 },
        { value: 8192, timestamp: 1710000015000 },
        { value: 8192, timestamp: 1710000030000 },
      ],
    },
    {
      metricName: 'memory.used',
      unit: 'MiB',
      samples: [
        { value: 3200, timestamp: 1710000000000 },
        { value: 4100, timestamp: 1710000015000 },
        { value: 7600, timestamp: 1710000030000 },
      ],
    },
  ];

  const lineHtml = renderMetricWidget({ hostId: 'vm-1', chartType: 'line', series: multiSeries });
  assert.match(lineHtml, /<polyline/);
  assert.match(lineHtml, /memory\.total/);
  assert.match(lineHtml, /memory\.used/);

  const stackedHtml = renderMetricWidget({ hostId: 'vm-1', chartType: 'stacked_area', series: multiSeries });
  assert.match(stackedHtml, /<polygon/);
  assert.match(stackedHtml, /of stack/);

  const barHtml = renderMetricWidget({ hostId: 'vm-1', chartType: 'bar', series: multiSeries });
  assert.match(barHtml, /<rect/);

  const pieHtml = renderMetricWidget({ hostId: 'vm-1', chartType: 'pie', series: multiSeries });
  assert.match(pieHtml, /<path/);
  assert.match(pieHtml, /%/);

  const numberHtml = renderMetricWidget({ hostId: 'vm-1', chartType: 'number', series: multiSeries });
  assert.match(numberHtml, /kpi-value/);
  assert.match(numberHtml, /7600/);

  const gaugeCritical = renderMetricWidget({ hostId: 'vm-1', chartType: 'gauge', series: multiSeries });
  assert.match(gaugeCritical, /Critical/);
  assert.match(gaugeCritical, /7600 MiB/);
  assert.match(gaugeCritical, /Capacity \(memory\.total\): 8192 MiB/);

  const gaugeNormal = renderMetricWidget({
    hostId: 'vm-1',
    chartType: 'gauge',
    series: [{ metricName: 'cpu.utilization', unit: 'percent', samples: [{ value: 35, timestamp: 1710000000000 }] }],
    gauge: { gaugeMin: 0, gaugeMax: 100, warnThreshold: 70, criticalThreshold: 90 },
  });
  assert.match(gaugeNormal, /Normal/);

  const gaugeWarn = renderMetricWidget({
    hostId: 'vm-1',
    chartType: 'gauge',
    series: [{ metricName: 'cpu.utilization', unit: 'percent', samples: [{ value: 78, timestamp: 1710000000000 }] }],
    gauge: { gaugeMin: 0, gaugeMax: 100, warnThreshold: 70, criticalThreshold: 90 },
  });
  assert.match(gaugeWarn, /Warning/);

  const emptyMulti = renderMetricWidget({
    hostId: '<script>evil</script>',
    chartType: 'gauge',
    series: [{ metricName: '<img src=x>', unit: 'percent', samples: [] }],
  });
  assert.match(emptyMulti, /data-empty="true"/);
  assert.equal(emptyMulti.includes('<script>'), false);
  assert.equal(emptyMulti.includes('<img'), false);
});
