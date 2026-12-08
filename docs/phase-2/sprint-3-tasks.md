# Phase 2 — Sprint 3 Implementation Task List

Date: 2026-12-08

## Goal
An engineer can open a real, single-VM dashboard, discover available metrics, choose panels, save the view, and return to it later. Alerts and audit history must show persisted events, not demo data. Hermes' internal access to all stored metrics must remain independent of the engineer's saved view.

## Starting point
- PostgreSQL currently stores metric samples only (`apps/backend/sql/schema.sql`).
- The backend HTTP server exposes authenticated ingest and on-demand host health, but no metrics catalog, time-range query, dashboard settings, alerts, or audit endpoints.
- `apps/web/src/` contains HTML string renderers, not a running web app. `apps/backend/src/audit-log.js` keeps events only in memory.
- The collector token is an ingestion credential; **never put it in browser code or browser storage**. Keep the engineer UI on loopback until it has separate access control.

## Task 1 — Read-only data APIs
- Add authenticated, bounded endpoints to list known hosts and metric names/units from PostgreSQL and query one host/metric over a selected time range. Require a positive limit and stable ordering; reject invalid ranges and unknown metrics cleanly.
- Return host heartbeat status using the existing `/hosts/<host-id>/health` rule. A host with no heartbeat is stale, not healthy.
- Tests: multiple hosts/metrics, empty results, time boundaries, unauthenticated access, large ranges/limits.
- **Done when:** the UI can obtain host and metric choices from stored data without hardcoded names; dashboard queries do not change Hermes' direct metrics access.

## Task 2 — Saved dashboard configuration
- Add a PostgreSQL migration for a single-engineer saved dashboard with panel metric name, host, order, and time range. Store a small configuration object, not metric samples or arbitrary query expressions.
- Add endpoints to load and save the view; validate referenced metrics and cap panel count. Do not expose the ingestion token to the browser.
- Tests: save/reload through a new DB connection, invalid panel, duplicate panel, empty dashboard, and unauthorized update.
- **Done when:** engineer choices survive backend restart and cannot inject SQL or request unbounded queries.

Security prerequisite: implement Task 5 before exposing the API and browser routes in Tasks 1–4; develop their contracts without publishing them to unauthenticated clients.

## Task 3 — Running dashboard UI
- Replace the static string-only UI with a running web page that lists hosts, displays current health, lets the engineer add/remove/reorder metric panels, and plots selected time-series over a bounded range. Keep keyboard-accessible controls and escape untrusted host/metric text.
- Use the repository's existing Node stack and a small chart implementation; choose a library only if native charting would cost more code. Provide clear empty, loading, and error states.
- Tests: selecting a metric changes the chart, saving and reopening preserves panels, empty host shows no invented data, HTML from metric names cannot execute.
- **Done when:** an engineer can configure, reopen, and use the dashboard in a browser against live PostgreSQL metrics.

## Task 4 — Actual alert and audit views
- Persist alert transitions and audit events in PostgreSQL. Evaluate existing CPU and heartbeat rules using stored host metrics; deduplicate repeated alerts and record both opening and resolution. Never fabricate alerts from static fixtures in the running UI.
- Expose bounded read-only alert and audit endpoints and render the records in the dashboard; show an honest empty state until events exist. Approval/remediation history appears only once those actions are implemented in later sprints.
- Tests: sustained CPU opens once, stale heartbeat becomes visible without new ingest, recovery closes the alert, repeated evaluation does not duplicate events, persisted history survives restart.
- **Done when:** alert queue and audit history show real persisted records linked to host and time, including an empty state when appropriate.

## Task 5 — Engineer access boundary
- Give the engineer UI its own server-side authentication mechanism, separate from `METRICS_TOKEN`; keep credentials out of URLs and browser storage. Bind to loopback by default and document a TLS reverse proxy requirement before remote use.
- Tests: unauthenticated reads and saves are denied, collector token cannot manage dashboard settings, authorized engineer can save and read a view.
- **Done when:** opening the dashboard does not grant the browser collector-ingest privileges.

## Task 6 — End-to-end acceptance and operating guide
- Run backend, collector, PostgreSQL, and the UI together. In a real browser: select a metric, watch fresh samples arrive, save, reload, and confirm the view survives restart. Check stale host, open/closed alert, and audit state against stored data.
- Document local startup, schema migration, credentials, and browser access in the repository. Keep tests deterministic and isolated so one run cannot delete another run's data.
- **Done when:** the dashboard works without Grafana, and the browser and PostgreSQL tests pass after the last edit.

## Deliberately deferred
No Grafana-level query editor, traces, logs, multi-tenant roles, automatic remediation, or fabricated approval events. The real approval and remediation workflow remains in later sprints.
