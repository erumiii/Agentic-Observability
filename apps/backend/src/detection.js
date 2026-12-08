export function detectAlerts(samples, now) {
  const alerts = [];

  if (samples.length === 0) {
    alerts.push({ type: 'missing_heartbeat' });
    return alerts;
  }
  if (now !== undefined && !samples.some((sample) => sample.name === 'host.heartbeat' && sample.timestamp >= now - 30000)) {
    alerts.push({ type: 'missing_heartbeat' });
  }

  const cpuSamples = samples.filter((sample) => sample.name === 'cpu.utilization');
  if (cpuSamples.length >= 3 && cpuSamples.every((sample) => sample.value >= 90)) {
    alerts.push({ type: 'cpu_high' });
  }

  return alerts;
}
