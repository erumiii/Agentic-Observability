import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { ingestMetric, queryMetrics } from '../src/storage.js';

test('PostgreSQL persists metrics across connections and restricts host, metric and time range', { skip: !process.env.TEST_DATABASE_URL && 'Set TEST_DATABASE_URL to run the PostgreSQL integration test' }, async () => {
  const schemaName = `schema_test_${randomUUID().replaceAll('-', '')}`;
  const schema = readFileSync(new URL('../sql/schema.sql', import.meta.url), 'utf8');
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
      await writer.query(schema);
      await ingestMetric({ hostId: 'vm-1', name: 'cpu.utilization', value: 81.2, unit: 'percent', timestamp: 1000 }, writer);
      await ingestMetric({ hostId: 'vm-1', name: 'cpu.utilization', value: 93, unit: 'percent', timestamp: 1500 }, writer);
      await ingestMetric({ hostId: 'vm-2', name: 'cpu.utilization', value: 90, unit: 'percent', timestamp: 1500 }, writer);
      await ingestMetric({ hostId: 'vm-1', name: 'memory.used', value: 42, unit: 'mb', timestamp: 1500 }, writer);
    } finally {
      await writer.end();
    }
    const reader = await open();
    try {
      assert.deepEqual((await queryMetrics('vm-1', 'cpu.utilization', 1200, 2000, reader)).map((row) => row.value), [93]);
    } finally {
      await reader.end();
    }
  } finally {
    await setup.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
    await setup.end();
  }
});
