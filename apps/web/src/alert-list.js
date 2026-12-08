import { escapeHtml } from './escape.js';

export function renderAlertList(alerts) {
  return `<ul>${alerts.map((alert) => `<li>${escapeHtml(alert.type ?? alert.alertType)}</li>`).join('')}</ul>`;
}
