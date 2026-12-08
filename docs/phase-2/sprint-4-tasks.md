# Phase 2 — Sprint 4 Implementation Task List

Date: 2026-12-08

## Goal
Hermes can analyze alerts using raw stored metrics across a recent time window, host metadata, recent alert history, and prior remediation history, producing a specific diagnosis and whitelisted action recommendation ready for Sprint 5 human approval.

## Starting point
- PostgreSQL persists `metrics`, `dashboards`, `alerts`, and `audit_events` (`apps/backend/sql/`).
- `apps/backend/src/detection.js` only checks `missing_heartbeat` and `cpu_high`, and alert evaluation only runs on-demand via `/api/alerts` or `/hosts/:id/health`.
- `apps/backend/src/hermes.js` is a minimal stub returning `{ action: 'restart_service' }` without inspecting metric windows, host metadata, alert history, or prior remediations.

## Task 1 — Host metadata & Hermes analyses migration
- Add migration `003_sprint4_hermes.sql` for `host_metadata` and `hermes_analyses`.
- Provide authenticated read/write APIs for host metadata (`GET/PUT /api/hosts/:hostId/metadata`) so engineers can attach target service/environment context.
- **Done when:** metadata and Hermes analyses persist across backend restarts in PostgreSQL.

## Task 2 — Improved detection & background evaluator
- Expand `detectAlerts` to evaluate `missing_heartbeat`, `cpu_high`, `memory_high`, `disk_high`, and `service_down` consistently without breaking existing rules.
- Update `alert-service.js` to evaluate all 5 rules against stored raw metrics and add an optional periodic background evaluator (`startAlertEvaluator`) wired into `main.js`.
- **Done when:** sustained CPU, sustained high memory, disk pressure, stopped service, and stale heartbeat all open/deduplicate/resolve cleanly in PostgreSQL.

## Task 3 — Hermes context builder
- Add `queryAllHostMetricsWindow` in `storage.js` so Hermes reads all stored metrics for a host independently of the engineer's saved dashboard panels.
- Create `hermes-context.js` to summarize the recent metric window (count, min, max, avg, latest, trend), host metadata, recent alerts, and prior remediation audit events.
- **Done when:** Hermes sees full raw host context even if the engineer's dashboard has zero or filtered panels.

## Task 4 — Hermes diagnosis & persistence
- Upgrade `hermes.js` with `analyzeIncident({ alert, context })` enforcing `WHITELIST_ACTIONS` (or `null` when manual check is required) and adapting recommendations based on prior remediation history.
- Create `hermes-service.js` to run analysis for an alert, persist it in `hermes_analyses`, and log `hermes.analyzed` in `audit_events`.
- **Done when:** every analysis is persisted, auditable, approval-gated (`requiresApproval: true`), and never recommends non-whitelisted actions.

## Task 5 — Engineer APIs, UI integration & tests
- Expose `POST /api/alerts/:id/analyze` and `GET /api/hermes/analyses` behind engineer session auth (never `METRICS_TOKEN`).
- Add `"Analyze with Hermes"` actions on alerts and a `"Hermes Diagnoses & Recommendations"` section in `apps/web/src/`.
- Verify unit, UI, and isolated PostgreSQL integration tests pass with `TEST_DATABASE_URL`.

## Deliberately deferred
Chat approval channel integration (Sprint 5), remediation execution on the VM (Sprint 6), and end-to-end incident execution demo (Sprint 7).
