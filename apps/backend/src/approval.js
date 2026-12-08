export function createApprovalRequest(action) {
  return { status: 'pending', action };
}

export function applyApprovalDecision(request, decision) {
  return { ...request, status: decision === 'approve' ? 'approved' : 'rejected' };
}
