import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';

test('schema stores historical metrics and supports host, metric, and time-window lookup', { skip: !process.env.TEST_DATABASE_URL && 'Set TEST_DATABASE_URL to run the PostgreSQL schema test' }, () => {
  const schema = readFileSync(new URL('../sql/schema.sql', import.meta.url), 'utf8');
  const name = `schema_test_${randomUUID().replaceAll('-', '')}`;
  const sql = `BEGIN;
    CREATE SCHEMA ${name};
    SET LOCAL search_path TO ${name};
    ${schema}
    INSERT INTO metrics (host_id, metric_name, value, unit, timestamp) VALUES
      ('vm-1', 'cpu.utilization', 81.2, 'percent', '2026-12-08 12:00:00+00'),
      ('vm-1', 'cpu.utilization', 93, 'percent', '2026-12-08 12:05:00+00'),
      ('vm-2', 'cpu.utilization', 90, 'percent', '2026-12-08 12:05:00+00');
    SELECT value FROM metrics WHERE host_id = 'vm-1' AND metric_name = 'cpu.utilization'
      AND timestamp >= '2026-12-08 12:04:00+00' AND timestamp < '2026-12-08 12:06:00+00';
    ROLLBACK;`;
  const result = spawnSync('psql', [process.env.TEST_DATABASE_URL, '-X', '-v', 'ON_ERROR_STOP=1', '-qAt'], { input: sql, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.equal(result.stdout.trim(), '93');
});
