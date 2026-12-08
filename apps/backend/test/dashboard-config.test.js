import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { applyMigrations } from '../src/migrate.js';
import { ingestMetric } from '../src/storage.js';
import {
  MAX_PANELS,
  loadDashboardConfig,
  saveDashboardConfig,
  validateDashboardConfig,
} from '../src/dashboard-store.js';

test('validateDashboardConfig rejects invalid keys, duplicates, unknown metrics, and oversized panel lists', async () => {
  const known = new Set(['vm-1:cpu.utilization', 'vm-1:memory.used']);
  const checkExists = async (h, m) => known.has(`${h}:${m}`);

  const badKeys = await validateDashboardConfig({ timeRangeMs: 900000, panels: [], extra: 'x' }, checkExists);
  assert.equal(badKeys.valid, false);

  const dup = await validateDashboardConfig(
    {
      timeRangeMs: 900000,
      panels: [
        { hostId: 'vm-1', metricName: 'cpu.utilization', order: 0 },
        { hostId: 'vm-1', metricName: 'cpu.utilization', order: 1 },
      ],
    },
    checkExists,
  );
  assert.equal(dup.valid, false);

  const unknown = await validateDashboardConfig(
    {
      timeRangeMs: 900000,
      panels: [{ hostId: 'vm-1', metricName: 'bad.metric' }],
    },
    checkExists,
  );
  assert.equal(unknown.valid, false);

  const tooMany = await validateDashboardConfig(
    {
      timeRangeMs: 900000,
      panels: Array.from({ length: MAX_PANELS + 1 }, (_, i) => ({
        hostId: 'vm-1',
        metricName: `m.${i}`,
      })),
    },
    async () => true,
  );
  assert.equal(tooMany.valid, false);

  const emptyValid = await validateDashboardConfig({ timeRangeMs: 900000, panels: [] }, checkExists);
  assert.equal(emptyValid.valid, true);
  assert.deepEqual(emptyValid.config, { timeRangeMs: 900000, panels: [] });
});

test(
  'PostgreSQL persists saved dashboard configuration across connections',
  { skip: !process.env.TEST_DATABASE_URL && 'Set TEST_DATABASE_URL to run the PostgreSQL integration test' },
  async () => {
    const schemaName = `dash_test_${randomUUID().replaceAll('-', '')}`;
    const open = async () => {
      const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
      await client.connect();
      await client.query(`SET search_path TO ${schemaName}`);
      return client;
    };

    const setup = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
    await setup.connect();
    try {
      await setup.query(`CREATE SCHEMA ${schemaName}`);
      const writer = await open();
      try {
        await applyMigrations(writer);
        await ingestMetric(
          { hostId: 'vm-1', name: 'cpu.utilization', value: 40, unit: 'percent', timestamp: 1000 },
          writer,
        );
        await ingestMetric(
          { hostId: 'vm-1', name: 'memory.used', value: 120, unit: 'MiB', timestamp: 1000 },
          writer,
        );

        const validated = await validateDashboardConfig(
          {
            timeRangeMs: 3600000,
            panels: [
              { hostId: 'vm-1', metricName: 'memory.used', order: 5 },
              { hostId: 'vm-1', metricName: 'cpu.utilization', order: 1 },
            ],
          },
          async (hostId, name) => {
            const { rows } = await writer.query(
              'SELECT 1 FROM metrics WHERE host_id = $1 AND metric_name = $2 LIMIT 1',
              [hostId, name],
            );
            return rows.length > 0;
          },
        );
        assert.equal(validated.valid, true);
        await saveDashboardConfig(validated.config, writer);
      } finally {
        await writer.end();
      }

      const reader = await open();
      try {
        const loaded = await loadDashboardConfig(reader);
        assert.equal(loaded.timeRangeMs, 3600000);
        assert.deepEqual(loaded.panels, [
          { hostId: 'vm-1', metricName: 'cpu.utilization', order: 0 },
          { hostId: 'vm-1', metricName: 'memory.used', order: 1 },
        ]);
        assert.ok(loaded.updatedAt);
      } finally {
        await reader.end();
      }
    } finally {
      await setup.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
      await setup.end();
    }
  },
);
