export function renderAlertList(alerts) {
  return `<ul>${alerts.map((alert) => `<li>${alert.type}</li>`).join('')}</ul>`;
}
