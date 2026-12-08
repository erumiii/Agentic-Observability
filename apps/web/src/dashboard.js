export function renderDashboard({ hosts = [], alerts = [] } = {}) {
  return `<main><section>${hosts.map((host) => `<article>${host}</article>`).join('')}</section><aside>${alerts.map((alert) => `<div>${alert.type}</div>`).join('')}</aside></main>`;
}
