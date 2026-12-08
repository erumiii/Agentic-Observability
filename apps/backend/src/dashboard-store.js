import { db } from './database.js';
import { metricExists } from './storage.js';

export const DEFAULT_DASHBOARD_ID = 'default';
export const MAX_PANELS = 12;
export const MIN_TIME_RANGE_MS = 60_000;
export const MAX_TIME_RANGE_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_TIME_RANGE_MS = 900_000;

const ALLOWED_TOP_LEVEL_KEYS = new Set(['timeRangeMs', 'panels']);
const ALLOWED_PANEL_KEYS = new Set(['hostId', 'metricName', 'order']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function defaultDashboardConfig() {
  return {
    timeRangeMs: DEFAULT_TIME_RANGE_MS,
    panels: [],
  };
}

/**
 * Validate and normalize a saved dashboard configuration object.
 * Rejects unknown keys, duplicate panels, panel counts above MAX_PANELS,
 * out-of-bounds timeRangeMs, and metrics that do not exist in storage.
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
    if (typeof panel.metricName !== 'string' || !panel.metricName.trim()) {
      return { valid: false, error: `Panel at index ${index} requires a non-empty metricName` };
    }

    let order = index;
    if (panel.order !== undefined) {
      if (!Number.isSafeInteger(panel.order) || panel.order < 0) {
        return { valid: false, error: `Panel at index ${index} order must be a non-negative integer` };
      }
      order = panel.order;
    }

    const hostId = panel.hostId.trim();
    const metricName = panel.metricName.trim();
    const dedupeKey = `${hostId}\u0000${metricName}`;
    if (seen.has(dedupeKey)) {
      return { valid: false, error: `Duplicate panel for ${hostId} / ${metricName}` };
    }
    seen.add(dedupeKey);

    const exists = await checkMetricExists(hostId, metricName);
    if (!exists) {
      return { valid: false, error: `Unknown metric ${metricName} for host ${hostId}` };
    }

    staged.push({ hostId, metricName, order, index });
  }

  staged.sort((a, b) => (a.order !== b.order ? a.order - b.order : a.index - b.index));

  const panels = staged.map((panel, normalizedOrder) => ({
    hostId: panel.hostId,
    metricName: panel.metricName,
    order: normalizedOrder,
  }));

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
