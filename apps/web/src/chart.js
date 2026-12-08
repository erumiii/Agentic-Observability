import { escapeHtml } from './escape.js';

function formatNum(value) {
  if (!Number.isFinite(value)) return '—';
  return Math.abs(value) >= 100 ? value.toFixed(1) : value.toFixed(2).replace(/\.00$/, '');
}

function formatTimeShort(ts) {
  if (!Number.isFinite(ts)) return '';
  return new Date(ts).toISOString().slice(11, 19) + 'Z';
}

/**
 * Render an accessible SVG time-series chart with an honest empty state.
 */
export function renderTimeSeriesChart({ hostId, metricName, unit = '', samples = [] }) {
  const safeHost = escapeHtml(hostId);
  const safeMetric = escapeHtml(metricName);
  const safeUnit = escapeHtml(unit);

  if (!Array.isArray(samples) || samples.length === 0) {
    return `<div class="chart-empty" data-empty="true">No samples recorded for ${safeMetric} on ${safeHost} in this time range.</div>`;
  }

  const width = 520;
  const height = 160;
  const padLeft = 46;
  const padRight = 14;
  const padTop = 14;
  const padBottom = 26;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const values = samples.map((s) => s.value);
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const latest = samples[samples.length - 1];
  const minTs = samples[0].timestamp;
  const maxTs = samples[samples.length - 1].timestamp;

  const valSpan = maxVal - minVal;
  const tsSpan = maxTs - minTs;

  const points = samples
    .map((sample, idx) => {
      const xRatio = tsSpan > 0 ? (sample.timestamp - minTs) / tsSpan : samples.length === 1 ? 0.5 : idx / (samples.length - 1);
      const yRatio = valSpan > 0 ? (sample.value - minVal) / valSpan : 0.5;
      const x = (padLeft + xRatio * plotW).toFixed(1);
      const y = (padTop + (1 - yRatio) * plotH).toFixed(1);
      return `${x},${y}`;
    })
    .join(' ');

  const lastCoords = points.split(' ').pop().split(',');
  const unitSuffix = safeUnit ? ` ${safeUnit}` : '';

  return `
    <div class="chart-wrap">
      <div class="chart-stats">
        <span>Latest: <strong>${escapeHtml(formatNum(latest.value))}${unitSuffix}</strong></span>
        <span>Min: ${escapeHtml(formatNum(minVal))}</span>
        <span>Max: ${escapeHtml(formatNum(maxVal))}</span>
        <span>Samples: ${samples.length}</span>
      </div>
      <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Time series for ${safeMetric} on ${safeHost}">
        <line x1="${padLeft}" y1="${padTop}" x2="${padLeft}" y2="${padTop + plotH}" class="chart-axis" />
        <line x1="${padLeft}" y1="${padTop + plotH}" x2="${padLeft + plotW}" y2="${padTop + plotH}" class="chart-axis" />
        <line x1="${padLeft}" y1="${padTop + plotH / 2}" x2="${padLeft + plotW}" y2="${padTop + plotH / 2}" class="chart-grid" />
        <text x="${padLeft - 6}" y="${padTop + 10}" text-anchor="end" class="chart-label">${escapeHtml(formatNum(maxVal))}</text>
        <text x="${padLeft - 6}" y="${padTop + plotH}" text-anchor="end" class="chart-label">${escapeHtml(formatNum(minVal))}</text>
        <text x="${padLeft}" y="${height - 6}" text-anchor="start" class="chart-label">${escapeHtml(formatTimeShort(minTs))}</text>
        <text x="${padLeft + plotW}" y="${height - 6}" text-anchor="end" class="chart-label">${escapeHtml(formatTimeShort(maxTs))}</text>
        ${samples.length > 1 ? `<polyline fill="none" stroke-width="2.2" class="chart-line" points="${points}" />` : ''}
        <circle cx="${lastCoords[0]}" cy="${lastCoords[1]}" r="3.5" class="chart-point" />
      </svg>
    </div>
  `;
}
