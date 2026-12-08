import { db } from './database.js';
import { pruneOldMetrics } from './storage.js';
import { persistAuditEvent } from './audit-log.js';

export const DEFAULT_RETENTION_DAYS = 30;
export const DEFAULT_RETENTION_INTERVAL_MS = 6 * 60 * 60 * 1000;

export async function runMetricsRetention({
  retentionDays = DEFAULT_RETENTION_DAYS,
  now = Date.now(),
  client = db,
} = {}) {
  const deletedCount = await pruneOldMetrics({ retentionDays, now }, client);
  if (deletedCount > 0) {
    await persistAuditEvent(
      {
        eventType: 'metrics.pruned',
        hostId: null,
        actor: 'system',
        summary: `Pruned ${deletedCount} metric sample(s) older than ${retentionDays} day(s)`,
        details: { deletedCount, retentionDays },
        createdAt: now,
      },
      client,
    );
  }
  return { deletedCount, retentionDays };
}

export function startRetentionScheduler({
  retentionDays = DEFAULT_RETENTION_DAYS,
  intervalMs = DEFAULT_RETENTION_INTERVAL_MS,
  run = runMetricsRetention,
  now = Date.now,
  onError = (err) => console.error('[retention] Pruning failed:', err?.message ?? err),
} = {}) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await run({ retentionDays, now: now() });
    } catch (error) {
      onError(error);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  return {
    stop() {
      clearInterval(timer);
    },
  };
}
