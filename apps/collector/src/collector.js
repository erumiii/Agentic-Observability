import { setTimeout as sleep } from 'node:timers/promises';
import { readLinuxMetrics } from './linux-metrics.js';

export async function sendMetrics(samples, backendUrl, token, request = fetch) {
  for (const sample of samples) {
    const response = await request(new URL('/metrics/ingest', backendUrl).toString(), {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(sample), signal: AbortSignal.timeout(10000),
    });
    if (response.status !== 201) throw new Error(`Metrics ingest failed: HTTP ${response.status}`);
  }
}

export async function runCollector({
  hostId,
  backendUrl,
  token,
  serviceName,
  intervalMs = 15000,
  signal,
  collect = readLinuxMetrics,
  send = sendMetrics,
  pollRemediations = null,
}) {
  while (!signal?.aborted) {
    await send(await collect({ hostId, serviceName }), backendUrl, token);
    if (pollRemediations && !signal?.aborted) {
      await pollRemediations({ hostId, backendUrl, token });
    }
    if (signal?.aborted) break;
    try {
      await sleep(intervalMs, undefined, { signal });
    } catch (error) {
      if (!signal?.aborted) throw error;
    }
  }
}
