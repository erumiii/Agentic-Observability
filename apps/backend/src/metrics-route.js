import { ingestMetric, queryMetrics } from './storage.js';

export async function handleMetricsIngest(sample, store = ingestMetric) {
  if (!sample || typeof sample.hostId !== 'string' || !sample.hostId.trim() ||
      typeof sample.name !== 'string' || !sample.name.trim() ||
      typeof sample.unit !== 'string' || !sample.unit.trim() ||
      typeof sample.value !== 'number' || !Number.isFinite(sample.value) ||
      !Number.isSafeInteger(sample.timestamp) || !Number.isFinite(new Date(sample.timestamp).getTime())) {
    return { status: 400, body: { error: 'Invalid metric sample' } };
  }
  try {
    const id = await store(sample);
    return { status: 201, body: { id } };
  } catch {
    return { status: 503, body: { error: 'Metrics storage unavailable' } };
  }
}

export async function handleMetricsQuery({ hostId, name, from, to }, query = queryMetrics) {
  if (typeof hostId !== 'string' || !hostId.trim() || typeof name !== 'string' || !name.trim() ||
      !Number.isSafeInteger(from) || !Number.isSafeInteger(to) ||
      !Number.isFinite(new Date(from).getTime()) || !Number.isFinite(new Date(to).getTime()) || from >= to) {
    return { status: 400, body: { error: 'Invalid metrics query' } };
  }
  try {
    return { status: 200, body: await query(hostId, name, from, to) };
  } catch {
    return { status: 503, body: { error: 'Metrics storage unavailable' } };
  }
}
