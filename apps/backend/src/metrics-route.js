import { ingestMetric } from './storage.js';

export async function handleMetricsIngest(sample) {
  const id = await ingestMetric(sample);
  return { status: 201, body: { id } };
}
