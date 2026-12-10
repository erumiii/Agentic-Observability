import { escapeHtml } from './escape.js';

export const CHART_TYPES = Object.freeze([
  { id: 'line', label: 'Line', description: 'Standard time-series trend line' },
  { id: 'stacked_area', label: 'Stacked Area', description: 'Cumulative contribution over time' },
  { id: 'bar', label: 'Bar', description: 'Period or resource comparison bars' },
  { id: 'pie', label: 'Pie', description: 'Proportional share across metrics' },
  { id: 'number', label: 'Number', description: 'Latest KPI readout and delta' },
  { id: 'gauge', label: 'Gauge', description: 'Circular arc with min/max thresholds' },
]);

const SERIES_COLORS = [
  { stroke: '#11a8cf', fill: '#1d3b42', cls: '0' },
  { stroke: '#f38f55', fill: '#4f3423', cls: '1' },
  { stroke: '#7bd882', fill: '#18271b', cls: '2' },
  { stroke: '#93aefb', fill: '#1b1e28', cls: '3' },
  { stroke: '#e6b44f', fill: '#262015', cls: '4' },
  { stroke: '#e57373', fill: '#3a1c1c', cls: '5' },
];

function seriesColor(index) {
  return SERIES_COLORS[index % SERIES_COLORS.length];
}

function formatNum(value) {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs >= 1000) return value.toFixed(1).replace(/\.0$/, '');
  if (abs >= 100) return value.toFixed(1);
  return value.toFixed(2).replace(/\.00$/, '');
}

function formatTimeShort(ts) {
  if (!Number.isFinite(ts)) return '';
  return new Date(ts).toISOString().slice(11, 19) + 'Z';
}

function sortSamples(samples) {
  if (!Array.isArray(samples)) return [];
  return [...samples]
    .filter((s) => s && Number.isFinite(s.value) && Number.isFinite(s.timestamp))
    .sort((a, b) => a.timestamp - b.timestamp);
}

/**
 * Align multiple time series onto evenly-spaced time slots using nearest/carry-forward sampling.
 */
function alignTimeSeries(seriesList, maxSlots = 28) {
  const timestamps = seriesList.flatMap((s) => s.samples.map((p) => p.timestamp));
  const minTs = Math.min(...timestamps);
  const maxTs = Math.max(...timestamps);

  if (minTs === maxTs) {
    return {
      slots: [minTs],
      matrix: seriesList.map((s) => [s.samples[s.samples.length - 1]?.value ?? 0]),
    };
  }

  const distinctTs = [...new Set(timestamps)].sort((a, b) => a - b);
  const slotCount = Math.max(2, Math.min(maxSlots, distinctTs.length));
  const slots = [];
  for (let i = 0; i < slotCount; i += 1) {
    slots.push(minTs + ((maxTs - minTs) * i) / (slotCount - 1));
  }

  const matrix = seriesList.map((s) => {
    const pts = s.samples;
    let cursor = 0;
    return slots.map((slotTs) => {
      while (cursor + 1 < pts.length && pts[cursor + 1].timestamp <= slotTs) {
        cursor += 1;
      }
      return pts[cursor]?.value ?? 0;
    });
  });

  return { slots, matrix };
}

function renderLegendRow(seriesList, extraByIndex = []) {
  return `
    <div class="chart-legend-list">
      ${seriesList
        .map((s, idx) => {
          const c = seriesColor(s.colorIndex ?? idx);
          const latest = s.samples[s.samples.length - 1];
          const unitSuffix = s.unit ? ` ${escapeHtml(s.unit)}` : '';
          const extra = extraByIndex[idx] ? ` · ${extraByIndex[idx]}` : '';
          return `
            <div class="chart-legend-row">
              <span class="legend-series">
                <span class="legend-swatch legend-swatch-${c.cls}" aria-hidden="true"></span>
                <span class="legend-name">${escapeHtml(s.metricName)}</span>
              </span>
              <span class="chart-stats">
                <span>Latest: <strong>${escapeHtml(formatNum(latest?.value))}${unitSuffix}</strong>${extra}</span>
              </span>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderLineWidget(hostId, seriesList) {
  const width = 520;
  const height = 160;
  const padLeft = 46;
  const padRight = 12;
  const padTop = 10;
  const padBottom = 24;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const baseY = (padTop + plotH).toFixed(1);

  const allSamples = seriesList.flatMap((s) => s.samples);
  const allValues = allSamples.map((s) => s.value);
  const minVal = Math.min(...allValues);
  const maxVal = Math.max(...allValues);
  const midVal = minVal + (maxVal - minVal) / 2;
  const minTs = Math.min(...allSamples.map((s) => s.timestamp));
  const maxTs = Math.max(...allSamples.map((s) => s.timestamp));
  const valSpan = maxVal - minVal;
  const tsSpan = maxTs - minTs;
  const singleSeries = seriesList.length === 1;

  const seriesSvg = seriesList
    .map((s, idx) => {
      const c = seriesColor(s.colorIndex ?? idx);
      const pts = s.samples.map((sample, sIdx) => {
        const xRatio =
          tsSpan > 0
            ? (sample.timestamp - minTs) / tsSpan
            : s.samples.length === 1
              ? 0.5
              : sIdx / (s.samples.length - 1);
        const yRatio = valSpan > 0 ? (sample.value - minVal) / valSpan : 0.5;
        const x = (padLeft + xRatio * plotW).toFixed(1);
        const y = (padTop + (1 - yRatio) * plotH).toFixed(1);
        return { x, y };
      });
      const pointsAttr = pts.map((p) => `${p.x},${p.y}`).join(' ');
      const firstPt = pts[0];
      const lastPt = pts[pts.length - 1];
      const areaPoints = `${firstPt.x},${baseY} ${pointsAttr} ${lastPt.x},${baseY}`;

      return `
        ${singleSeries && pts.length > 1 ? `<polygon fill="${c.fill}" fill-opacity="0.7" points="${areaPoints}" />` : ''}
        ${pts.length > 1 ? `<polyline fill="none" stroke="${c.stroke}" stroke-width="2" points="${pointsAttr}" />` : ''}
        <circle cx="${lastPt.x}" cy="${lastPt.y}" r="3.5" fill="${c.stroke}" />
      `;
    })
    .join('');

  const units = [...new Set(seriesList.map((s) => s.unit).filter(Boolean))];
  const unitLabel = units.length === 1 ? escapeHtml(units[0]) : units.length > 1 ? escapeHtml(units.join(' / ')) : '';

  const safeHost = escapeHtml(hostId);
  const safeMetricsLabel = seriesList.map((s) => escapeHtml(s.metricName)).join(', ');

  if (singleSeries) {
    const s = seriesList[0];
    const c = seriesColor(s.colorIndex ?? 0);
    const vals = s.samples.map((p) => p.value);
    const latest = s.samples[s.samples.length - 1];
    const unitSuffix = s.unit ? ` ${escapeHtml(s.unit)}` : '';
    return `
      <div class="chart-wrap">
        ${unitLabel ? `<div class="chart-unit">${unitLabel}</div>` : ''}
        <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Line chart for ${safeMetricsLabel} on ${safeHost}">
          <line x1="${padLeft}" y1="${padTop}" x2="${padLeft + plotW}" y2="${padTop}" class="chart-grid" />
          <line x1="${padLeft}" y1="${(padTop + plotH / 2).toFixed(1)}" x2="${padLeft + plotW}" y2="${(padTop + plotH / 2).toFixed(1)}" class="chart-grid" />
          <line x1="${padLeft}" y1="${baseY}" x2="${padLeft + plotW}" y2="${baseY}" class="chart-grid" />
          <text x="${padLeft - 6}" y="${padTop + 9}" text-anchor="end" class="chart-label">${escapeHtml(formatNum(maxVal))}</text>
          <text x="${padLeft - 6}" y="${(padTop + plotH / 2 + 4).toFixed(1)}" text-anchor="end" class="chart-label">${escapeHtml(formatNum(midVal))}</text>
          <text x="${padLeft - 6}" y="${baseY}" text-anchor="end" class="chart-label">${escapeHtml(formatNum(minVal))}</text>
          <text x="${padLeft}" y="${height - 6}" text-anchor="start" class="chart-label">${escapeHtml(formatTimeShort(minTs))}</text>
          <text x="${padLeft + plotW}" y="${height - 6}" text-anchor="end" class="chart-label">${escapeHtml(formatTimeShort(maxTs))}</text>
          ${seriesSvg}
        </svg>
        <div class="chart-legend">
          <span class="legend-series">
            <span class="legend-swatch legend-swatch-${c.cls}" aria-hidden="true"></span>
            <span class="legend-name">${escapeHtml(s.metricName)}</span>
          </span>
          <span class="chart-stats">
            <span>Latest: <strong>${escapeHtml(formatNum(latest.value))}${unitSuffix}</strong></span>
            <span>Min: ${escapeHtml(formatNum(Math.min(...vals)))}</span>
            <span>Max: ${escapeHtml(formatNum(Math.max(...vals)))}</span>
            <span>Samples: ${s.samples.length}</span>
          </span>
        </div>
      </div>
    `;
  }

  return `
    <div class="chart-wrap">
      ${unitLabel ? `<div class="chart-unit">${unitLabel}</div>` : ''}
      <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Line chart for ${safeMetricsLabel} on ${safeHost}">
        <line x1="${padLeft}" y1="${padTop}" x2="${padLeft + plotW}" y2="${padTop}" class="chart-grid" />
        <line x1="${padLeft}" y1="${(padTop + plotH / 2).toFixed(1)}" x2="${padLeft + plotW}" y2="${(padTop + plotH / 2).toFixed(1)}" class="chart-grid" />
        <line x1="${padLeft}" y1="${baseY}" x2="${padLeft + plotW}" y2="${baseY}" class="chart-grid" />
        <text x="${padLeft - 6}" y="${padTop + 9}" text-anchor="end" class="chart-label">${escapeHtml(formatNum(maxVal))}</text>
        <text x="${padLeft - 6}" y="${(padTop + plotH / 2 + 4).toFixed(1)}" text-anchor="end" class="chart-label">${escapeHtml(formatNum(midVal))}</text>
        <text x="${padLeft - 6}" y="${baseY}" text-anchor="end" class="chart-label">${escapeHtml(formatNum(minVal))}</text>
        <text x="${padLeft}" y="${height - 6}" text-anchor="start" class="chart-label">${escapeHtml(formatTimeShort(minTs))}</text>
        <text x="${padLeft + plotW}" y="${height - 6}" text-anchor="end" class="chart-label">${escapeHtml(formatTimeShort(maxTs))}</text>
        ${seriesSvg}
      </svg>
      ${renderLegendRow(seriesList)}
    </div>
  `;
}

function renderStackedAreaWidget(hostId, seriesList) {
  const width = 520;
  const height = 160;
  const padLeft = 46;
  const padRight = 12;
  const padTop = 10;
  const padBottom = 24;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const baseY = padTop + plotH;

  const { slots, matrix } = alignTimeSeries(seriesList, 32);
  const clamped = matrix.map((arr) => arr.map((v) => Math.max(0, v)));

  const cumulativeBottom = [];
  const cumulativeTop = [];
  for (let sIdx = 0; sIdx < seriesList.length; sIdx += 1) {
    const prevTop = sIdx === 0 ? slots.map(() => 0) : cumulativeTop[sIdx - 1];
    cumulativeBottom.push(prevTop);
    cumulativeTop.push(prevTop.map((v, tIdx) => v + clamped[sIdx][tIdx]));
  }

  const maxStacked = Math.max(1, ...cumulativeTop[cumulativeTop.length - 1]);
  const midVal = maxStacked / 2;
  const minTs = slots[0];
  const maxTs = slots[slots.length - 1];

  const xAt = (tIdx) => {
    const ratio = slots.length === 1 ? 0.5 : tIdx / (slots.length - 1);
    return (padLeft + ratio * plotW).toFixed(1);
  };
  const yAt = (val) => (padTop + (1 - val / maxStacked) * plotH).toFixed(1);

  const areaBands = seriesList
    .map((s, sIdx) => {
      const c = seriesColor(sIdx);
      const topPts = slots.map((_, tIdx) => `${xAt(tIdx)},${yAt(cumulativeTop[sIdx][tIdx])}`);
      if (slots.length === 1) {
        const y0 = yAt(cumulativeBottom[sIdx][0]);
        const y1 = yAt(cumulativeTop[sIdx][0]);
        const cx = Number(xAt(0));
        return `<rect x="${(cx - 18).toFixed(1)}" y="${y1}" width="36" height="${Math.max(2, Number(y0) - Number(y1)).toFixed(1)}" fill="${c.fill}" stroke="${c.stroke}" stroke-width="1.5" />`;
      }
      const botPtsRev = slots
        .map((_, tIdx) => `${xAt(tIdx)},${yAt(cumulativeBottom[sIdx][tIdx])}`)
        .reverse();
      return `
        <polygon fill="${c.fill}" fill-opacity="0.78" points="${topPts.join(' ')} ${botPtsRev.join(' ')}" />
        <polyline fill="none" stroke="${c.stroke}" stroke-width="2" points="${topPts.join(' ')}" />
      `;
    })
    .join('');

  const lastSlotIdx = slots.length - 1;
  const latestTotal = cumulativeTop[cumulativeTop.length - 1][lastSlotIdx] || 0;
  const shares = seriesList.map((_, sIdx) => {
    const val = clamped[sIdx][lastSlotIdx];
    const pct = latestTotal > 0 ? ((val / latestTotal) * 100).toFixed(1) : '0.0';
    return `${pct}% of stack`;
  });

  const units = [...new Set(seriesList.map((s) => s.unit).filter(Boolean))];
  const unitLabel = units.length === 1 ? escapeHtml(units[0]) : '';

  return `
    <div class="chart-wrap">
      ${unitLabel ? `<div class="chart-unit">${unitLabel} (stacked total: ${escapeHtml(formatNum(latestTotal))})</div>` : ''}
      <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Stacked area chart for ${escapeHtml(hostId)}">
        <line x1="${padLeft}" y1="${padTop}" x2="${padLeft + plotW}" y2="${padTop}" class="chart-grid" />
        <line x1="${padLeft}" y1="${(padTop + plotH / 2).toFixed(1)}" x2="${padLeft + plotW}" y2="${(padTop + plotH / 2).toFixed(1)}" class="chart-grid" />
        <line x1="${padLeft}" y1="${baseY.toFixed(1)}" x2="${padLeft + plotW}" y2="${baseY.toFixed(1)}" class="chart-grid" />
        <text x="${padLeft - 6}" y="${padTop + 9}" text-anchor="end" class="chart-label">${escapeHtml(formatNum(maxStacked))}</text>
        <text x="${padLeft - 6}" y="${(padTop + plotH / 2 + 4).toFixed(1)}" text-anchor="end" class="chart-label">${escapeHtml(formatNum(midVal))}</text>
        <text x="${padLeft - 6}" y="${baseY.toFixed(1)}" text-anchor="end" class="chart-label">0</text>
        <text x="${padLeft}" y="${height - 6}" text-anchor="start" class="chart-label">${escapeHtml(formatTimeShort(minTs))}</text>
        <text x="${padLeft + plotW}" y="${height - 6}" text-anchor="end" class="chart-label">${escapeHtml(formatTimeShort(maxTs))}</text>
        ${areaBands}
      </svg>
      ${renderLegendRow(seriesList, shares)}
    </div>
  `;
}

function renderBarWidget(hostId, seriesList) {
  const width = 520;
  const height = 168;
  const padLeft = 46;
  const padRight = 12;
  const padTop = 10;
  const padBottom = 26;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const baseY = padTop + plotH;

  const bucketCount = seriesList.length > 1 ? 6 : 10;
  const { slots, matrix } = alignTimeSeries(seriesList, bucketCount);
  const allVals = matrix.flat();
  const maxVal = Math.max(1, ...allVals, 0);
  const midVal = maxVal / 2;

  const groupCount = slots.length;
  const groupW = plotW / groupCount;
  const groupInnerW = groupW * 0.76;
  const barGap = seriesList.length > 1 ? 2 : 0;
  const barW = Math.max(4, (groupInnerW - barGap * (seriesList.length - 1)) / seriesList.length);

  const barsSvg = slots
    .map((slotTs, gIdx) => {
      const groupStartX = padLeft + gIdx * groupW + (groupW - groupInnerW) / 2;
      const rects = seriesList
        .map((_, sIdx) => {
          const val = Math.max(0, matrix[sIdx][gIdx]);
          const barH = Math.max(val > 0 ? 2 : 0, (val / maxVal) * plotH);
          const x = groupStartX + sIdx * (barW + barGap);
          const y = baseY - barH;
          const c = seriesColor(sIdx);
          return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="2" fill="${c.stroke}" />`;
        })
        .join('');

      const showLabel = gIdx === 0 || gIdx === slots.length - 1 || (slots.length <= 6 && gIdx % 2 === 0);
      const label = showLabel
        ? `<text x="${(padLeft + (gIdx + 0.5) * groupW).toFixed(1)}" y="${height - 6}" text-anchor="middle" class="chart-label">${escapeHtml(formatTimeShort(slotTs))}</text>`
        : '';
      return rects + label;
    })
    .join('');

  const units = [...new Set(seriesList.map((s) => s.unit).filter(Boolean))];
  const unitLabel = units.length === 1 ? escapeHtml(units[0]) : '';

  return `
    <div class="chart-wrap">
      ${unitLabel ? `<div class="chart-unit">${unitLabel}</div>` : ''}
      <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Bar chart for ${escapeHtml(hostId)}">
        <line x1="${padLeft}" y1="${padTop}" x2="${padLeft + plotW}" y2="${padTop}" class="chart-grid" />
        <line x1="${padLeft}" y1="${(padTop + plotH / 2).toFixed(1)}" x2="${padLeft + plotW}" y2="${(padTop + plotH / 2).toFixed(1)}" class="chart-grid" />
        <line x1="${padLeft}" y1="${baseY.toFixed(1)}" x2="${padLeft + plotW}" y2="${baseY.toFixed(1)}" class="chart-grid" />
        <text x="${padLeft - 6}" y="${padTop + 9}" text-anchor="end" class="chart-label">${escapeHtml(formatNum(maxVal))}</text>
        <text x="${padLeft - 6}" y="${(padTop + plotH / 2 + 4).toFixed(1)}" text-anchor="end" class="chart-label">${escapeHtml(formatNum(midVal))}</text>
        <text x="${padLeft - 6}" y="${baseY.toFixed(1)}" text-anchor="end" class="chart-label">0</text>
        ${barsSvg}
      </svg>
      ${renderLegendRow(seriesList)}
    </div>
  `;
}

function polarToCartesian(cx, cy, r, angleDeg) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeArcSlice(cx, cy, rOuter, rInner, startDeg, endDeg) {
  const outerStart = polarToCartesian(cx, cy, rOuter, startDeg);
  const outerEnd = polarToCartesian(cx, cy, rOuter, endDeg);
  const innerEnd = polarToCartesian(cx, cy, rInner, endDeg);
  const innerStart = polarToCartesian(cx, cy, rInner, startDeg);
  const largeArc = endDeg - startDeg > 180 ? 1 : 0;

  return [
    `M ${outerStart.x.toFixed(2)} ${outerStart.y.toFixed(2)}`,
    `A ${rOuter} ${rOuter} 0 ${largeArc} 1 ${outerEnd.x.toFixed(2)} ${outerEnd.y.toFixed(2)}`,
    `L ${innerEnd.x.toFixed(2)} ${innerEnd.y.toFixed(2)}`,
    `A ${rInner} ${rInner} 0 ${largeArc} 0 ${innerStart.x.toFixed(2)} ${innerStart.y.toFixed(2)}`,
    'Z',
  ].join(' ');
}

function renderPieWidget(hostId, seriesList) {
  let slices = seriesList.map((s, idx) => {
    const latest = s.samples[s.samples.length - 1];
    return {
      label: s.metricName,
      value: Math.max(0, latest?.value ?? 0),
      unit: s.unit,
      color: seriesColor(idx).stroke,
      cls: seriesColor(idx).cls,
    };
  });

  if (slices.length === 1 && /percent|%/i.test(slices[0].unit || '') && slices[0].value <= 100) {
    const remaining = Math.max(0, 100 - slices[0].value);
    slices.push({
      label: 'Remaining capacity',
      value: remaining,
      unit: slices[0].unit,
      color: '#2d2b27',
      cls: 'muted',
    });
  }

  const total = slices.reduce((sum, item) => sum + item.value, 0);
  if (total <= 0) {
    return `<div class="chart-empty" data-empty="true">All latest values are 0 for ${escapeHtml(hostId)}, so proportions cannot be plotted yet.</div>`;
  }

  const cx = 80;
  const cy = 80;
  const rOuter = 68;
  const rInner = 40;
  let cursorDeg = 0;

  const paths = slices
    .map((slice) => {
      if (slice.value <= 0) return '';
      const spanDeg = (slice.value / total) * 360;
      if (spanDeg >= 359.9) {
        return `<circle cx="${cx}" cy="${cy}" r="${(rOuter + rInner) / 2}" fill="none" stroke="${slice.color}" stroke-width="${rOuter - rInner}" />`;
      }
      const startDeg = cursorDeg;
      const endDeg = cursorDeg + spanDeg;
      cursorDeg = endDeg;
      return `<path d="${describeArcSlice(cx, cy, rOuter, rInner, startDeg, endDeg)}" fill="${slice.color}" stroke="#1a1916" stroke-width="1.5" />`;
    })
    .join('');

  const primaryUnit = slices[0].unit ? ` ${escapeHtml(slices[0].unit)}` : '';

  return `
    <div class="pie-layout">
      <svg class="pie-svg" viewBox="0 0 160 160" role="img" aria-label="Pie chart for ${escapeHtml(hostId)}">
        ${paths}
        <text x="${cx}" y="${cy - 2}" text-anchor="middle" class="pie-center-value">${escapeHtml(formatNum(total))}</text>
        <text x="${cx}" y="${cy + 14}" text-anchor="middle" class="pie-center-label">${slices[0].unit ? escapeHtml(slices[0].unit) : 'Total'}</text>
      </svg>
      <div class="pie-legend">
        ${slices
          .map((slice) => {
            const pct = ((slice.value / total) * 100).toFixed(1);
            const swatchCls = slice.cls === 'muted' ? 'legend-swatch-muted' : `legend-swatch-${slice.cls}`;
            return `
              <div class="pie-legend-row">
                <span class="legend-series">
                  <span class="legend-swatch ${swatchCls}" aria-hidden="true"></span>
                  <span class="legend-name">${escapeHtml(slice.label)}</span>
                </span>
                <span class="chart-stats">
                  <strong>${escapeHtml(formatNum(slice.value))}${primaryUnit}</strong>
                  <span>(${pct}%)</span>
                </span>
              </div>
            `;
          })
          .join('')}
      </div>
    </div>
  `;
}

function renderNumberWidget(seriesList) {
  return `
    <div class="kpi-grid">
      ${seriesList
        .map((s, idx) => {
          const c = seriesColor(idx);
          const vals = s.samples.map((p) => p.value);
          const first = s.samples[0];
          const latest = s.samples[s.samples.length - 1];
          const delta = latest.value - first.value;
          const deltaSign = delta > 0 ? '+' : '';
          const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
          const unitSuffix = s.unit ? ` ${escapeHtml(s.unit)}` : '';
          return `
            <div class="kpi-card">
              <div class="kpi-header">
                <span class="legend-series">
                  <span class="legend-swatch legend-swatch-${c.cls}" aria-hidden="true"></span>
                  <span class="kpi-metric">${escapeHtml(s.metricName)}</span>
                </span>
                <span class="kpi-delta">${deltaSign}${escapeHtml(formatNum(delta))}${unitSuffix}</span>
              </div>
              <div class="kpi-value">${escapeHtml(formatNum(latest.value))}<span class="kpi-unit">${unitSuffix}</span></div>
              <div class="kpi-meta">Min: ${escapeHtml(formatNum(Math.min(...vals)))} · Avg: ${escapeHtml(formatNum(avg))} · Max: ${escapeHtml(formatNum(Math.max(...vals)))} · At ${escapeHtml(formatTimeShort(latest.timestamp))}</div>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

function describeGaugeArc(cx, cy, r, startDeg, endDeg) {
  const start = polarToCartesian(cx, cy, r, startDeg);
  const end = polarToCartesian(cx, cy, r, endDeg);
  const largeArc = endDeg - startDeg > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

function resolveGaugeParams(seriesList, gauge = {}) {
  const totalSeries = seriesList.find((s) => /\.total$/i.test(s.metricName));
  const usedSeries =
    seriesList.find((s) => s !== totalSeries && /(used|active|load|utilization)/i.test(s.metricName)) ??
    seriesList.find((s) => s !== totalSeries) ??
    seriesList[0];

  const primary = usedSeries;
  const primaryLatest = primary.samples[primary.samples.length - 1].value;
  const totalLatest = totalSeries ? totalSeries.samples[totalSeries.samples.length - 1].value : null;

  const isPercent = /percent|%/i.test(primary.unit || '');
  const min = Number.isFinite(gauge.gaugeMin) ? gauge.gaugeMin : 0;

  let max;
  if (Number.isFinite(gauge.gaugeMax)) {
    max = gauge.gaugeMax;
  } else if (isPercent) {
    max = 100;
  } else if (Number.isFinite(totalLatest) && totalLatest > min && totalSeries !== primary) {
    max = totalLatest;
  } else {
    const observedMax = Math.max(...primary.samples.map((p) => p.value), primaryLatest, min + 1);
    max = Math.max(observedMax * 1.2, 100);
  }

  const span = Math.max(1e-6, max - min);
  const warn = Number.isFinite(gauge.warnThreshold) ? gauge.warnThreshold : min + span * 0.7;
  const critical = Number.isFinite(gauge.criticalThreshold) ? gauge.criticalThreshold : min + span * 0.9;

  return {
    primary,
    totalSeries: totalSeries !== primary ? totalSeries : null,
    value: primaryLatest,
    totalValue: totalLatest,
    min,
    max,
    warn,
    critical,
  };
}

function renderGaugeWidget(hostId, seriesList, gauge = {}) {
  const { primary, totalSeries, value, totalValue, min, max, warn, critical } = resolveGaugeParams(seriesList, gauge);
  const span = Math.max(1e-6, max - min);
  const clampedRatio = Math.max(0, Math.min(1, (value - min) / span));
  const warnRatio = Math.max(0, Math.min(1, (warn - min) / span));
  const critRatio = Math.max(warnRatio, Math.min(1, (critical - min) / span));

  let stateLabel = 'Normal';
  let stateClass = 'status-healthy';
  let arcColor = '#7bd882';
  if (value >= critical) {
    stateLabel = 'Critical';
    stateClass = 'badge-open';
    arcColor = '#d13211';
  } else if (value >= warn) {
    stateLabel = 'Warning';
    stateClass = 'badge-pending';
    arcColor = '#e6b44f';
  }

  // Arc sweeps from 250 deg (-110 deg) clockwise across 220 deg to 110 deg (rendered as 250 -> 470 deg).
  const startDeg = 250;
  const totalSweep = 220;
  const valueEndDeg = startDeg + clampedRatio * totalSweep;
  const warnStartDeg = startDeg + warnRatio * totalSweep;
  const critStartDeg = startDeg + critRatio * totalSweep;
  const endDeg = startDeg + totalSweep;

  const cx = 130;
  const cy = 112;
  const r = 82;
  const unitSuffix = primary.unit ? ` ${escapeHtml(primary.unit)}` : '';
  const pctOfMax = (clampedRatio * 100).toFixed(1);

  return `
    <div class="gauge-wrap">
      <svg class="gauge-svg" viewBox="0 0 260 156" role="img" aria-label="Gauge for ${escapeHtml(primary.metricName)} on ${escapeHtml(hostId)}">
        <path d="${describeGaugeArc(cx, cy, r, startDeg, endDeg)}" fill="none" stroke="#2d2b27" stroke-width="14" stroke-linecap="round" />
        ${warnStartDeg < critStartDeg ? `<path d="${describeGaugeArc(cx, cy, r + 12, warnStartDeg, critStartDeg)}" fill="none" stroke="#e6b44f" stroke-width="3" stroke-opacity="0.65" />` : ''}
        ${critStartDeg < endDeg ? `<path d="${describeGaugeArc(cx, cy, r + 12, critStartDeg, endDeg)}" fill="none" stroke="#d13211" stroke-width="3" stroke-opacity="0.75" />` : ''}
        ${clampedRatio > 0.005 ? `<path d="${describeGaugeArc(cx, cy, r, startDeg, valueEndDeg)}" fill="none" stroke="${arcColor}" stroke-width="14" stroke-linecap="round" />` : ''}
        <text x="${cx}" y="${cy - 4}" text-anchor="middle" class="gauge-value">${escapeHtml(formatNum(value))}${unitSuffix}</text>
        <text x="${cx}" y="${cy + 16}" text-anchor="middle" class="gauge-sub">${escapeHtml(primary.metricName)} (${pctOfMax}%)</text>
        <text x="34" y="146" text-anchor="start" class="chart-label">${escapeHtml(formatNum(min))}</text>
        <text x="226" y="146" text-anchor="end" class="chart-label">${escapeHtml(formatNum(max))}</text>
      </svg>
      <div class="gauge-footer">
        <span class="badge ${stateClass}">${stateLabel}</span>
        <span class="chart-stats">
          <span>Warn: ${escapeHtml(formatNum(warn))}</span>
          <span>Critical: ${escapeHtml(formatNum(critical))}</span>
          ${totalSeries && Number.isFinite(totalValue) ? `<span>Capacity (${escapeHtml(totalSeries.metricName)}): ${escapeHtml(formatNum(totalValue))}${unitSuffix}</span>` : ''}
        </span>
      </div>
    </div>
  `;
}

/**
 * Render a configurable multi-series / multi-model metric widget.
 */
export function renderMetricWidget({ hostId, chartType = 'line', series = [], gauge = {} }) {
  const safeHost = escapeHtml(hostId);
  const normalized = (Array.isArray(series) ? series : []).map((s, idx) => ({
    metricName: s?.metricName ?? 'metric',
    unit: s?.unit ?? '',
    samples: sortSamples(s?.samples),
    colorIndex: s?.colorIndex ?? idx,
  }));

  const activeSeries = normalized.filter((s) => s.samples.length > 0);
  if (activeSeries.length === 0) {
    const names = normalized.map((s) => escapeHtml(s.metricName)).join(', ') || 'selected metrics';
    return `<div class="chart-empty" data-empty="true">No samples recorded for ${names} on ${safeHost} in this time range.</div>`;
  }

  switch (chartType) {
    case 'stacked_area':
      return renderStackedAreaWidget(hostId, activeSeries);
    case 'bar':
      return renderBarWidget(hostId, activeSeries);
    case 'pie':
      return renderPieWidget(hostId, activeSeries);
    case 'number':
      return renderNumberWidget(activeSeries);
    case 'gauge':
      return renderGaugeWidget(hostId, activeSeries, gauge);
    case 'line':
    default:
      return renderLineWidget(hostId, activeSeries);
  }
}

/**
 * Render a single-metric SVG time-series chart (kept backwards-compatible for existing tests and callers).
 */
export function renderTimeSeriesChart({
  hostId,
  metricName,
  unit = '',
  samples = [],
  seriesVariant = 'cyan',
}) {
  const colorIndex = seriesVariant === 'orange' ? 1 : 0;
  return renderMetricWidget({
    hostId,
    chartType: 'line',
    series: [{ metricName, unit, samples, colorIndex }],
  });
}
