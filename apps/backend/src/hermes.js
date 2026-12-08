export function proposeRemediation(alert) {
  if (alert.type === 'cpu_high') {
    return { action: 'restart_service' };
  }

  return { action: 'restart_service' };
}
