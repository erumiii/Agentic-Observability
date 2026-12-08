export function buildMetricPayload({ hostId, name, value, unit, timestamp }) {
  return { hostId, name, value, unit, timestamp };
}
