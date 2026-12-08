import { db } from './database.js';
import { analyzeAlertById } from './hermes-service.js';
import { requestApprovalForAnalysis } from './approval-service.js';
import { executeApprovedRemediation } from './remediation-service.js';
import { persistAuditEvent } from './audit-log.js';

/**
 * Automatically run Hermes analysis when a new alert opens and, if a
 * whitelisted remediation action is recommended, request human approval.
 */
export async function handleOpenedAlert(
  alert,
  { now = Date.now(), channel = null, llmClient = null, client = db } = {},
) {
  const analysis = await analyzeAlertById(alert.id, { now, llmClient, client });
  if (!analysis || !analysis.recommendedAction) {
    return { analysis, approval: null };
  }

  const reqResult = await requestApprovalForAnalysis(analysis.id, {
    requestedBy: 'hermes',
    now,
    channel,
    client,
  });
  return {
    analysis,
    approval: reqResult.ok ? reqResult.approval : null,
  };
}

/**
 * Automatically queue an approved whitelisted remediation for collector pickup.
 * If targetService is missing/unconfigured (400), log a skip audit event instead
 * of failing the approval decision itself.
 */
export async function handleApprovedRemediation(
  approval,
  { now = Date.now(), client = db } = {},
) {
  const result = await executeApprovedRemediation(approval.id, {
    triggeredBy: approval.decidedBy || 'approval-pipeline',
    now,
    client,
  });
  if (!result.ok && result.status === 400) {
    await persistAuditEvent(
      {
        eventType: 'remediation.auto_queue_skipped',
        hostId: approval.hostId,
        actor: 'system',
        summary: `Skipped auto-queue for approval #${approval.id}: ${result.error}`,
        details: { approvalId: approval.id, action: approval.action, reason: result.error },
        createdAt: now,
      },
      client,
    );
    return null;
  }
  return result.ok ? result.execution : null;
}

export function createIncidentPipeline({
  autoAnalyzeOnAlert = false,
  autoExecuteOnApproval = false,
  telegramChannel = null,
  llmClient = null,
} = {}) {
  return {
    onAlertOpened: autoAnalyzeOnAlert
      ? async (alert, { now, client }) =>
          handleOpenedAlert(alert, { now, channel: telegramChannel, llmClient, client })
      : null,
    onApprovalDecided: autoExecuteOnApproval
      ? async (approval, { now, client }) => handleApprovedRemediation(approval, { now, client })
      : null,
  };
}
