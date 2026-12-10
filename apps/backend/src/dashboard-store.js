import { db } from './database.js';
import { metricExists } from './storage.js';

export const DEFAULT_DASHBOARD_ID = 'default';
export const MAX_PANELS = 12;
export const MAX_PANEL_METRICS = 6;
export const MAX_TITLE_LENGTH = 80;
export const MIN_TIME_RANGE_MS = 60_000;
export const MAX_TIME_RANGE_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_TIME_RANGE_MS = 900_000;
export const ALLOWED_CHART_TYPES = Object.freeze([
  'line',
  'stacked_area',
  'bar',
  'pie',
  'number',
  'gauge',
]);

const ALLOWED_TOP_LEVEL_KEYS = new Set(['timeRangeMs', 'panels']);
const ALLOWED_PANEL_KEYS = new Set([
  'hostId',
  'metricName',
  'metricNames',
  'chartType',
  'title',
  'gaugeMin',
  'gaugeMax',
  'warnThreshold',
  'criticalThreshold',
  'order',
]);
const ALLOWED_CHART_TYPE_SET = new Set(ALLOWED_CHART_TYPES);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateOptionalFiniteNumber(value, fieldName, index) {
  if (value === undefined || value === null) {
    return { ok: true, value: undefined };
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { ok: false, error: `Panel at index ${index} ${fieldName} must be a finite number` };
  }
  return { ok: true, value };
}

export function defaultDashboardConfig() {
  return {
    timeRangeMs: DEFAULT_TIME_RANGE_MS,
    panels: [],
  };
}

/**
 * Validate and normalize a saved dashboard configuration object.
 * Supports both legacy single-metric panels ({ hostId, metricName, order })
 * and multi-metric / multi-model panels ({ hostId, metricNames, chartType, ... }).
 */
export async function validateDashboardConfig(input, checkMetricExists = metricExists) {
  if (!isPlainObject(input)) {
    return { valid: false, error: 'Dashboard configuration must be a JSON object' };
  }

  for (const key of Object.keys(input)) {
    if (!ALLOWED_TOP_LEVEL_KEYS.has(key)) {
      return { valid: false, error: `Unknown dashboard property: ${key}` };
    }
  }

  const timeRangeMs = input.timeRangeMs ?? DEFAULT_TIME_RANGE_MS;
  if (
    !Number.isSafeInteger(timeRangeMs) ||
    timeRangeMs < MIN_TIME_RANGE_MS ||
    timeRangeMs > MAX_TIME_RANGE_MS
  ) {
    return {
      valid: false,
      error: `timeRangeMs must be an integer between ${MIN_TIME_RANGE_MS} and ${MAX_TIME_RANGE_MS}`,
    };
  }

  if (!Array.isArray(input.panels)) {
    return { valid: false, error: 'panels must be an array' };
  }

  if (input.panels.length > MAX_PANELS) {
    return { valid: false, error: `panels cannot exceed ${MAX_PANELS}` };
  }

  const seen = new Set();
  const staged = [];

  for (let index = 0; index < input.panels.length; index += 1) {
    const panel = input.panels[index];
    if (!isPlainObject(panel)) {
      return { valid: false, error: `Panel at index ${index} must be an object` };
    }
    for (const key of Object.keys(panel)) {
      if (!ALLOWED_PANEL_KEYS.has(key)) {
        return { valid: false, error: `Unknown panel property: ${key}` };
      }
    }

    if (typeof panel.hostId !== 'string' || !panel.hostId.trim()) {
      return { valid: false, error: `Panel at index ${index} requires a non-empty hostId` };
    }
    const hostId = panel.hostId.trim();

    let metricNames;
    if (panel.metricNames !== undefined) {
      if (!Array.isArray(panel.metricNames) || panel.metricNames.length === 0) {
        return { valid: false, error: `Panel at index ${index} metricNames must be a non-empty array` };
      }
      if (panel.metricNames.length > MAX_PANEL_METRICS) {
        return {
          valid: false,
          error: `Panel at index ${index} metricNames cannot exceed ${MAX_PANEL_METRICS}`,
        };
      }
      const seenInPanel = new Set();
      metricNames = [];
      for (const rawName of panel.metricNames) {
        if (typeof rawName !== 'string' || !rawName.trim()) {
          return { valid: false, error: `Panel at index ${index} metricNames entries must be non-empty strings` };
        }
        const trimmed = rawName.trim();
        if (seenInPanel.has(trimmed)) {
          return { valid: false, error: `Duplicate metric ${trimmed} inside panel at index ${index}` };
        }
        seenInPanel.add(trimmed);
        metricNames.push(trimmed);
      }
      if (panel.metricName !== undefined) {
        if (typeof panel.metricName !== 'string' || panel.metricName.trim() !== metricNames[0]) {
          return {
            valid: false,
            error: `Panel at index ${index} metricName must match metricNames[0]`,
          };
        }
      }
    } else {
      if (typeof panel.metricName !== 'string' || !panel.metricName.trim()) {
        return { valid: false, error: `Panel at index ${index} requires a non-empty metricName` };
      }
      metricNames = [panel.metricName.trim()];
    }

    const chartType = panel.chartType === undefined ? 'line' : panel.chartType;
    if (typeof chartType !== 'string' || !ALLOWED_CHART_TYPE_SET.has(chartType)) {
      return {
        valid: false,
        error: `Panel at index ${index} chartType must be one of: ${ALLOWED_CHART_TYPES.join(', ')}`,
      };
    }

    let title;
    if (panel.title !== undefined && panel.title !== null) {
      if (typeof panel.title !== 'string') {
        return { valid: false, error: `Panel at index ${index} title must be a string` };
      }
      const trimmedTitle = panel.title.trim();
      if (trimmedTitle.length > MAX_TITLE_LENGTH) {
        return {
          valid: false,
          error: `Panel at index ${index} title cannot exceed ${MAX_TITLE_LENGTH} characters`,
        };
      }
      if (trimmedTitle.length > 0) {
        title = trimmedTitle;
      }
    }

    const minRes = validateOptionalFiniteNumber(panel.gaugeMin, 'gaugeMin', index);
    if (!minRes.ok) return { valid: false, error: minRes.error };
    const maxRes = validateOptionalFiniteNumber(panel.gaugeMax, 'gaugeMax', index);
    if (!maxRes.ok) return { valid: false, error: maxRes.error };
    const warnRes = validateOptionalFiniteNumber(panel.warnThreshold, 'warnThreshold', index);
    if (!warnRes.ok) return { valid: false, error: warnRes.error };
    const critRes = validateOptionalFiniteNumber(panel.criticalThreshold, 'criticalThreshold', index);
    if (!critRes.ok) return { valid: false, error: critRes.error };

    if (minRes.value !== undefined && maxRes.value !== undefined && minRes.value >= maxRes.value) {
      return { valid: false, error: `Panel at index ${index} gaugeMin must be less than gaugeMax` };
    }
    if (warnRes.value !== undefined && critRes.value !== undefined && warnRes.value > critRes.value) {
      return {
        valid: false,
        error: `Panel at index ${index} warnThreshold must be <= criticalThreshold`,
      };
    }

    let order = index;
    if (panel.order !== undefined) {
      if (!Number.isSafeInteger(panel.order) || panel.order < 0) {
        return { valid: false, error: `Panel at index ${index} order must be a non-negative integer` };
      }
      order = panel.order;
    }

    const dedupeKey = `${hostId}\u0000${chartType}\u0000${[...metricNames].sort().join('\u0001')}`;
    if (seen.has(dedupeKey)) {
      return { valid: false, error: `Duplicate ${chartType} panel for ${hostId} / ${metricNames.join(', ')}` };
    }
    seen.add(dedupeKey);

    for (const metricName of metricNames) {
      const exists = await checkMetricExists(hostId, metricName);
      if (!exists) {
        return { valid: false, error: `Unknown metric ${metricName} for host ${hostId}` };
      }
    }

    const isLegacyShape =
      panel.metricNames === undefined &&
      panel.chartType === undefined &&
      panel.title === undefined &&
      panel.gaugeMin === undefined &&
      panel.gaugeMax === undefined &&
      panel.warnThreshold === undefined &&
      panel.criticalThreshold === undefined;

    staged.push({
      hostId,
      metricName: metricNames[0],
      metricNames,
      chartType,
      title,
      gaugeMin: minRes.value,
      gaugeMax: maxRes.value,
      warnThreshold: warnRes.value,
      criticalThreshold: critRes.value,
      isLegacyShape,
      order,
      index,
    });
  }

  staged.sort((a, b) => (a.order !== b.order ? a.order - b.order : a.index - b.index));

  const panels = staged.map((panel, normalizedOrder) => {
    if (panel.isLegacyShape) {
      return {
        hostId: panel.hostId,
        metricName: panel.metricName,
        order: normalizedOrder,
      };
    }
    const normalized = {
      hostId: panel.hostId,
      metricName: panel.metricName,
      metricNames: panel.metricNames,
      chartType: panel.chartType,
      order: normalizedOrder,
    };
    if (panel.title !== undefined) normalized.title = panel.title;
    if (panel.gaugeMin !== undefined) normalized.gaugeMin = panel.gaugeMin;
    if (panel.gaugeMax !== undefined) normalized.gaugeMax = panel.gaugeMax;
    if (panel.warnThreshold !== undefined) normalized.warnThreshold = panel.warnThreshold;
    if (panel.criticalThreshold !== undefined) normalized.criticalThreshold = panel.criticalThreshold;
    return normalized;
  });

  return {
    valid: true,
    config: {
      timeRangeMs,
      panels,
    },
  };
}

export async function loadDashboardConfig(client = db) {
  const { rows } = await client.query(
    'SELECT config, updated_at FROM dashboards WHERE id = $1',
    [DEFAULT_DASHBOARD_ID],
  );
  if (rows.length === 0) {
    return {
      ...defaultDashboardConfig(),
      updatedAt: null,
    };
  }
  const row = rows[0];
  const cfg = row.config ?? {};
  return {
    timeRangeMs: Number.isSafeInteger(cfg.timeRangeMs) ? cfg.timeRangeMs : DEFAULT_TIME_RANGE_MS,
    panels: Array.isArray(cfg.panels) ? cfg.panels : [],
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : null,
  };
}

export async function saveDashboardConfig(config, client = db) {
  const { rows } = await client.query(
    `INSERT INTO dashboards (id, config, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (id) DO UPDATE
       SET config = EXCLUDED.config,
           updated_at = NOW()
     RETURNING config, updated_at`,
    [DEFAULT_DASHBOARD_ID, JSON.stringify(config)],
  );
  const row = rows[0];
  return {
    timeRangeMs: row.config.timeRangeMs,
    panels: row.config.panels,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : null,
  };
}
