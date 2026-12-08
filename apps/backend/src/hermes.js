export const WHITELIST_ACTIONS = [
  'restart_service',
  'scale_service',
  'clear_queue',
  'toggle_mode',
];

const WHITELIST_SET = new Set(WHITELIST_ACTIONS);

function enforceWhitelist(action) {
  if (action === null || action === undefined) return null;
  if (!WHITELIST_SET.has(action)) {
    throw new Error(`Action "${action}" is not in WHITELIST_ACTIONS`);
  }
  return action;
}

function hasRecentAction(remediationHistory = [], actionName) {
  return remediationHistory.some(
    (entry) =>
      entry?.details?.action === actionName ||
      String(entry?.summary ?? '').includes(actionName),
  );
}

export function proposeRemediation(alert) {
  const type = alert?.type ?? alert?.alertType;
  if (type === 'disk_high') return { action: 'clear_queue' };
  if (type === 'cpu_high' || type === 'memory_high' || type === 'service_down') {
    return { action: 'restart_service' };
  }
  return { action: 'restart_service' };
}

/**
 * Analyze an alert with full host metric window, host metadata, alert history,
 * and prior remediation history. Never recommends an action outside WHITELIST_ACTIONS.
 */
export function analyzeIncident({ alert, context = {} } = {}) {
  const alertType = alert?.alertType ?? alert?.type ?? 'unknown';
  const hostId = alert?.hostId ?? context?.hostId ?? 'unknown-host';
  const metrics = context?.metricSummary ?? {};
  const meta = context?.hostMetadata ?? {};
  const recentAlerts = Array.isArray(context?.recentAlerts) ? context.recentAlerts : [];
  const remediationHistory = Array.isArray(context?.remediationHistory) ? context.remediationHistory : [];
  const targetService = meta.serviceName ?? null;
  const serviceLabel = targetService ? `service "${targetService}"` : 'the primary service';
  const priorRestart = hasRecentAction(remediationHistory, 'restart_service');

  let diagnosis;
  let recommendedAction = null;
  let confidence = 'medium';

  if (alertType === 'cpu_high') {
    const cpu = metrics['cpu.utilization'];
    const load = metrics['load.1m'];
    const cpuDesc = cpu ? `latest ${cpu.latest}% (avg ${cpu.avg}%, trend ${cpu.trend})` : 'sustained >= 90%';
    const loadDesc = load ? `; 1m load is ${load.latest}` : '';

    if (priorRestart) {
      recommendedAction = 'scale_service';
      confidence = 'medium';
      diagnosis = `Host ${hostId} shows sustained high CPU (${cpuDesc}${loadDesc}) even after a prior restart_service remediation; escalate to scaling ${serviceLabel} (${recentAlerts.length} recent alert(s) on host).`;
    } else {
      recommendedAction = 'restart_service';
      confidence = targetService ? 'high' : 'medium';
      diagnosis = `Host ${hostId} (${meta.environment ?? 'production'}) has sustained high CPU (${cpuDesc}${loadDesc}). Recommend approval-gated restart of ${serviceLabel}.`;
    }
  } else if (alertType === 'memory_high') {
    const memUtil = metrics['memory.utilization'];
    const memUsed = metrics['memory.used'];
    const memTotal = metrics['memory.total'];
    let memDesc = 'sustained >= 90%';
    if (memUtil) {
      memDesc = `latest ${memUtil.latest}% (avg ${memUtil.avg}%, trend ${memUtil.trend})`;
    } else if (memUsed && memTotal && memTotal.latest > 0) {
      const pct = ((memUsed.latest / memTotal.latest) * 100).toFixed(1);
      memDesc = `${memUsed.latest}/${memTotal.latest} ${memUsed.unit} (${pct}%)`;
    }

    if (priorRestart) {
      recommendedAction = 'clear_queue';
      confidence = 'medium';
      diagnosis = `Host ${hostId} has persistent memory pressure (${memDesc}) after a recent restart; recommend clearing cached/queued buffers for ${serviceLabel}.`;
    } else {
      recommendedAction = 'restart_service';
      confidence = targetService ? 'high' : 'medium';
      diagnosis = `Host ${hostId} has sustained high memory pressure (${memDesc}). Recommend approval-gated restart of ${serviceLabel} to reclaim memory.`;
    }
  } else if (alertType === 'disk_high') {
    const diskUsed = metrics['disk.used'];
    const diskTotal = metrics['disk.total'];
    const diskDesc =
      diskUsed && diskTotal && diskTotal.latest > 0
        ? `${((diskUsed.latest / diskTotal.latest) * 100).toFixed(1)}% (${diskUsed.latest}/${diskTotal.latest} ${diskUsed.unit})`
        : '>= 90%';
    recommendedAction = 'clear_queue';
    confidence = 'medium';
    diagnosis = `Host ${hostId} disk utilization reached ${diskDesc}. Recommend clearing queued/spool data after human approval.`;
  } else if (alertType === 'service_down') {
    recommendedAction = 'restart_service';
    confidence = targetService ? 'high' : 'medium';
    diagnosis = `Host ${hostId} reports ${serviceLabel} is inactive (service.active = 0). Recommend approval-gated service restart.`;
  } else if (alertType === 'missing_heartbeat') {
    const hb = metrics['host.heartbeat'];
    const hbDesc = hb
      ? `last heartbeat observed at ${new Date(hb.latestTimestamp).toISOString()}`
      : 'no heartbeat observed in the recent metric window';
    recommendedAction = null;
    confidence = 'medium';
    diagnosis = `Host ${hostId} missed its heartbeat window (${hbDesc}). Manual host, network, or collector check is required before remote remediation.`;
  } else {
    recommendedAction = null;
    confidence = 'low';
    diagnosis = `Unrecognized alert type "${alertType}" on ${hostId}; manual engineer inspection required.`;
  }

  return {
    hostId,
    alertType,
    diagnosis,
    recommendedAction: enforceWhitelist(recommendedAction),
    targetService,
    confidence,
    requiresApproval: true,
    evidence: {
      windowMs: context?.windowMs ?? 900_000,
      metricNames: Object.keys(metrics),
      recentAlertCount: recentAlerts.length,
      priorRemediationCount: remediationHistory.length,
    },
  };
}
