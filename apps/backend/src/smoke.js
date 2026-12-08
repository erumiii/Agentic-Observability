import { resetMetricsStore, ingestMetric } from './storage.js';
import { handleMetricsIngest } from './metrics-route.js';
import { detectAlerts } from './detection.js';
import { proposeRemediation } from './hermes.js';
import { createApprovalRequest, applyApprovalDecision } from './approval.js';
import { recordAuditEvent, listAuditEvents } from './audit-log.js';

export async function runSmokeIncident() {
  resetMetricsStore();

  await handleMetricsIngest({ hostId: 'vm-1', name: 'cpu.utilization', value: 91, unit: 'percent', timestamp: 1 });
  await handleMetricsIngest({ hostId: 'vm-1', name: 'cpu.utilization', value: 93, unit: 'percent', timestamp: 2 });
  await handleMetricsIngest({ hostId: 'vm-1', name: 'cpu.utilization', value: 95, unit: 'percent', timestamp: 3 });

  const samples = [
    { name: 'cpu.utilization', value: 91, timestamp: 1 },
    { name: 'cpu.utilization', value: 93, timestamp: 2 },
    { name: 'cpu.utilization', value: 95, timestamp: 3 },
  ];

  const alerts = detectAlerts(samples);
  const alertRaised = alerts.length > 0;
  const proposal = proposeRemediation(alerts[0] || { type: 'cpu_high' });
  const request = createApprovalRequest(proposal.action);
  const approved = applyApprovalDecision(request, 'approve');

  recordAuditEvent({ type: 'alert', alerts });
  recordAuditEvent({ type: 'approval', status: approved.status, action: approved.action });
  recordAuditEvent({ type: 'remediation', executed: approved.status === 'approved', action: approved.action });

  return {
    alertRaised,
    approvalRequested: request.status === 'pending',
    remediationExecuted: approved.status === 'approved',
    auditRecorded: listAuditEvents().length >= 3,
  };
}
