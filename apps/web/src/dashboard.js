import { escapeHtml } from './escape.js';

export function renderDashboard({ hosts = [], alerts = [] } = {}) {
  const hostsHtml = hosts
    .map((host) => `<article>${escapeHtml(typeof host === 'string' ? host : host.hostId)}</article>`)
    .join('');
  const alertsHtml = alerts
    .map((alert) => `<div>${escapeHtml(alert.type ?? alert.alertType)}</div>`)
    .join('');
  return `<main><section>${hostsHtml}</section><aside>${alertsHtml}</aside></main>`;
}
