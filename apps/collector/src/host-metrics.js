import { buildMetricPayload } from './protocol.js';

export function collectHostMetrics({ hostId, cpuUtilization, memoryUsedMb, memoryTotalMb, diskUsedGb, diskTotalGb, timestamp }) {
  return [
    buildMetricPayload({ hostId, name: 'cpu.utilization', value: cpuUtilization, unit: 'percent', timestamp }),
    buildMetricPayload({ hostId, name: 'memory.used', value: memoryUsedMb, unit: 'mb', timestamp }),
    buildMetricPayload({ hostId, name: 'memory.total', value: memoryTotalMb, unit: 'mb', timestamp }),
    buildMetricPayload({ hostId, name: 'disk.used', value: diskUsedGb, unit: 'gb', timestamp }),
    buildMetricPayload({ hostId, name: 'disk.total', value: diskTotalGb, unit: 'gb', timestamp }),
    buildMetricPayload({ hostId, name: 'host.heartbeat', value: 1, unit: 'count', timestamp }),
  ];
}
