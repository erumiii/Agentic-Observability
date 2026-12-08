import { WHITELIST_ACTIONS } from './hermes.js';

const WHITELIST_SET = new Set(WHITELIST_ACTIONS);
const COMMAND_RE = /^\/?(approve|reject)\s+(\d+)(?:\s+([\s\S]+))?$/i;

export function createApprovalRequest(action) {
  return { status: 'pending', action };
}

export function applyApprovalDecision(request, decision) {
  return { ...request, status: decision === 'approve' ? 'approved' : 'rejected' };
}

/**
 * Parse a chat command such as "approve 12" or "/reject 12 noisy spike".
 */
export function parseApprovalCommand(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  const match = COMMAND_RE.exec(trimmed);
  if (!match) return null;

  const decision = match[1].toLowerCase();
  const approvalId = match[2];
  const note = match[3] ? match[3].trim() : null;
  return {
    decision,
    approvalId,
    note: note || null,
  };
}

/**
 * Execution gate enforced before any remediation runs:
 * requires an explicitly approved request with a whitelisted action.
 */
export function canExecuteRemediation(approval) {
  if (!approval || typeof approval !== 'object') {
    return { allowed: false, reason: 'missing_approval' };
  }
  if (approval.status !== 'approved') {
    return { allowed: false, reason: `approval_status_${approval.status ?? 'unknown'}` };
  }
  if (!WHITELIST_SET.has(approval.action)) {
    return { allowed: false, reason: 'action_not_whitelisted' };
  }
  return { allowed: true };
}
