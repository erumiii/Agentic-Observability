export function detectAlerts(samples) {
  const alerts = [];

  if (samples.length === 0) {
    alerts.push({ type: 'missing_heartbeat' });
    return alerts;
  }

  const cpuSamples = samples.filter((sample) => sample.name === 'cpu.utilization');
  if (cpuSamples.length >= 3 && cpuSamples.every((sample) => sample.value >= 90)) {
    alerts.push({ type: 'cpu_high' });
  }

  return alerts;
}
