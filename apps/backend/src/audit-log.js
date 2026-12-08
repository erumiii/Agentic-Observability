const events = [];

export function recordAuditEvent(event) {
  events.push(event);
  return event;
}

export function listAuditEvents() {
  return events.slice();
}
