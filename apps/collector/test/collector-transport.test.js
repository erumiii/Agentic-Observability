import test from 'node:test';
import assert from 'node:assert/strict';
import { sendMetrics, runCollector } from '../src/collector.js';

test('sendMetrics posts each sample in one collection cycle using the existing ingest contract', async () => {
  const received = [];
  const samples = [{ hostId: 'vm-1', name: 'host.heartbeat', value: 1, unit: 'count', timestamp: 1710000000000 }, { hostId: 'vm-1', name: 'load.1m', value: 1.5, unit: 'count', timestamp: 1710000000000 }];
  await sendMetrics(samples, 'http://127.0.0.1:4000', 'secret', async (url, options) => {
    received.push({ url, authorization: options.headers.authorization, sample: JSON.parse(options.body) });
    return { ok: true, status: 201 };
  });
  assert.deepEqual(received, samples.map((sample) => ({ url: 'http://127.0.0.1:4000/metrics/ingest', authorization: 'Bearer secret', sample })));
});

test('sendMetrics reports rejected ingest rather than silently losing samples', async () => {
  await assert.rejects(() => sendMetrics([{ hostId: 'vm-1', name: 'host.heartbeat', value: 1, unit: 'count', timestamp: 1710000000000 }], 'http://127.0.0.1:4000', 'secret', async () => ({ ok: false, status: 503 })), /503/);
});

test('runCollector collects one coherent batch and stops on shutdown', async () => {
  const shutdown = new AbortController();
  const sent = [];
  await runCollector({ hostId: 'vm-1', backendUrl: 'http://127.0.0.1:4000', token: 'secret', serviceName: 'nginx.service', signal: shutdown.signal,
    collect: async (config) => {
      assert.deepEqual(config, { hostId: 'vm-1', serviceName: 'nginx.service' });
      return [{ hostId: 'vm-1', name: 'host.heartbeat', value: 1, unit: 'count', timestamp: 1710000000000 }];
    },
    send: async (batch) => { sent.push(batch); shutdown.abort(); },
  });
  assert.equal(sent.length, 1);
});
