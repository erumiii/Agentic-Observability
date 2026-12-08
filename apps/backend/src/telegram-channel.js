import { createHash, timingSafeEqual } from 'node:crypto';
import { parseApprovalCommand } from './approval.js';

function sha256(value) {
  return createHash('sha256').update(String(value)).digest();
}

export function formatApprovalMessage(approval) {
  const serviceLine = approval.targetService ? `Service: ${approval.targetService}\n` : '';
  const expiresIso = new Date(approval.expiresAt).toISOString();
  return [
    `Approval Request #${approval.id}`,
    `Host: ${approval.hostId}`,
    `${serviceLine}Action: ${approval.action}`,
    `Diagnosis: ${approval.diagnosis}`,
    `Expires: ${expiresIso}`,
    `Reply with "/approve ${approval.id}" or "/reject ${approval.id} <reason>"`,
  ].join('\n');
}

export function createTelegramChannel({
  botToken,
  chatId,
  webhookSecret,
  allowedUserIds = [],
  apiBaseUrl = 'https://api.telegram.org',
  fetchImpl = fetch,
} = {}) {
  const normalizedChatId = chatId !== undefined && chatId !== null ? String(chatId).trim() : '';
  const allowedUsers = new Set(
    (Array.isArray(allowedUserIds) ? allowedUserIds : [])
      .map((id) => String(id).trim())
      .filter(Boolean),
  );

  return {
    name: 'telegram',

    isConfigured() {
      return Boolean(typeof botToken === 'string' && botToken.trim() && normalizedChatId);
    },

    verifyWebhookSecret(headerValue) {
      if (typeof webhookSecret !== 'string' || webhookSecret.length === 0) {
        return false;
      }
      if (typeof headerValue !== 'string' || headerValue.length === 0) {
        return false;
      }
      return timingSafeEqual(sha256(headerValue), sha256(webhookSecret));
    },

    async sendApprovalRequest(approval) {
      if (!this.isConfigured()) {
        throw new Error('Telegram channel is not configured');
      }
      const endpoint = `${apiBaseUrl.replace(/\/$/, '')}/bot${botToken.trim()}/sendMessage`;
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          chat_id: normalizedChatId,
          text: formatApprovalMessage(approval),
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload?.ok) {
        throw new Error(`Telegram sendMessage failed (${response.status})`);
      }
      return {
        messageId: payload.result?.message_id !== undefined ? String(payload.result.message_id) : null,
      };
    },

    parseWebhookUpdate(update) {
      const message = update?.message ?? update?.edited_message;
      if (!message || typeof message.text !== 'string') {
        return { ok: false, reason: 'no_text_message' };
      }

      if (!normalizedChatId || String(message.chat?.id ?? '') !== normalizedChatId) {
        return { ok: false, unauthorized: true, reason: 'unauthorized_chat' };
      }

      const senderId = message.from?.id !== undefined ? String(message.from.id) : '';
      if (allowedUsers.size > 0 && !allowedUsers.has(senderId)) {
        return { ok: false, unauthorized: true, reason: 'unauthorized_user' };
      }

      const parsed = parseApprovalCommand(message.text);
      if (!parsed) {
        return { ok: false, reason: 'not_an_approval_command' };
      }

      const actorLabel = message.from?.username || senderId || 'unknown';
      return {
        ok: true,
        approvalId: parsed.approvalId,
        decision: parsed.decision,
        note: parsed.note,
        actor: `telegram:${actorLabel}`,
      };
    },
  };
}
