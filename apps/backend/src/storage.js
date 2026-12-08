const metrics = [];

export function resetMetricsStore() {
  metrics.length = 0;
}

export async function ingestMetric(sample) {
  const id = `metric_${metrics.length + 1}`;
  metrics.push({ id, ...sample });
  return id;
}

export function listMetrics() {
  return metrics.slice();
}
