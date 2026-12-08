function byTimestampAsc(a, b) {
  return (a.timestamp ?? 0) - (b.timestamp ?? 0);
}

function pairRatioPercent(usedSamples, totalSamples) {
  if (usedSamples.length === 0 || totalSamples.length === 0) return [];
  const totalByTs = new Map(totalSamples.map((s) => [s.timestamp, s.value]));
  const latestTotal = totalSamples[totalSamples.length - 1].value;
  const percentages = [];

  for (const used of usedSamples) {
    const total = totalByTs.get(used.timestamp) ?? latestTotal;
    if (typeof total === 'number' && total > 0 && Number.isFinite(used.value)) {
      percentages.push((used.value / total) * 100);
    }
  }
  return percentages;
}

export function detectAlerts(samples, now, options = {}) {
  const {
    heartbeatWindowMs = 30000,
    cpuThreshold = 90,
    memoryThreshold = 90,
    diskThreshold = 90,
  } = options;

  const alerts = [];

  if (samples.length === 0) {
    alerts.push({ type: 'missing_heartbeat' });
    return alerts;
  }

  if (
    now !== undefined &&
    !samples.some((sample) => sample.name === 'host.heartbeat' && sample.timestamp >= now - heartbeatWindowMs)
  ) {
    alerts.push({ type: 'missing_heartbeat' });
  }

  const cpuSamples = samples.filter((sample) => sample.name === 'cpu.utilization').sort(byTimestampAsc);
  const recentCpu = cpuSamples.slice(-3);
  if (recentCpu.length >= 3 && recentCpu.every((sample) => sample.value >= cpuThreshold)) {
    alerts.push({ type: 'cpu_high' });
  }

  const memUtilSamples = samples.filter((sample) => sample.name === 'memory.utilization').sort(byTimestampAsc);
  const recentMemUtil = memUtilSamples.slice(-3);
  if (recentMemUtil.length >= 3 && recentMemUtil.every((sample) => sample.value >= memoryThreshold)) {
    alerts.push({ type: 'memory_high' });
  } else {
    const memUsed = samples.filter((sample) => sample.name === 'memory.used').sort(byTimestampAsc).slice(-3);
    const memTotal = samples.filter((sample) => sample.name === 'memory.total').sort(byTimestampAsc).slice(-3);
    const memPercents = pairRatioPercent(memUsed, memTotal);
    if (memPercents.length >= 3 && memPercents.every((pct) => pct >= memoryThreshold)) {
      alerts.push({ type: 'memory_high' });
    }
  }

  const diskUsed = samples.filter((sample) => sample.name === 'disk.used').sort(byTimestampAsc).slice(-1);
  const diskTotal = samples.filter((sample) => sample.name === 'disk.total').sort(byTimestampAsc).slice(-1);
  const diskPercents = pairRatioPercent(diskUsed, diskTotal);
  if (diskPercents.length >= 1 && diskPercents[diskPercents.length - 1] >= diskThreshold) {
    alerts.push({ type: 'disk_high' });
  }

  const serviceSamples = samples.filter((sample) => sample.name === 'service.active').sort(byTimestampAsc);
  if (serviceSamples.length >= 1 && serviceSamples[serviceSamples.length - 1].value === 0) {
    alerts.push({ type: 'service_down' });
  }

  return alerts;
}
