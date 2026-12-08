# Phase 3 — Sprint 8 Implementation Task List

Date: 2026-12-08
Decision Ref: `P3-01` (`docs/decisions/2026-12-08-phase-3-decisions.md`)

## Goal
Automate the incident pipeline transitions up to and immediately following the human approval gate so engineers no longer have to click manually between `alert.opened`, Hermes analysis, Telegram approval delivery, and queueing approved remediation execution.

## Task 1 — Alert-opened pipeline hook
- Extend `evaluateHostAlerts` / `evaluateAllHostAlerts` in `apps/backend/src/alert-service.js` with an optional `onAlertOpened` callback fired **only** when a brand-new `open` alert row is inserted (never on repeated evaluations of an already-open alert).
- Isolate pipeline errors in `try/catch` and record `pipeline.error` to `audit_events` so alert state persistence never breaks.
- **Done when:** repeated alert evaluations never trigger duplicate Hermes analyses or Telegram notifications.

## Task 2 — Incident pipeline orchestrator
- Create `apps/backend/src/incident-pipeline.js` (`handleOpenedAlert`, `handleApprovedRemediation`, `createIncidentPipeline`).
- On `alert.opened`: call `analyzeAlertById` and, when `recommendedAction` is non-null, call `requestApprovalForAnalysis` (delivering to Telegram if configured).
- On `approval.approved`: call `executeApprovedRemediation` to queue the whitelisted command (logging `remediation.auto_queue_skipped` if `targetService` is not configured rather than failing the approval).
- **Done when:** `missing_heartbeat` (`recommendedAction: null`) auto-analyzes without requesting approval, while `cpu_high` / `disk_high` / `memory_high` / `service_down` auto-request approval and `reject` never queues execution.

## Task 3 — Server & configuration wiring
- Wire `autoAnalyzeOnAlert` and `autoExecuteOnApproval` in `server.js`, `dashboard-api.js`, and `main.js` (enabled by default in `main.js` via `AUTO_ANALYZE_ON_ALERT` and `AUTO_EXECUTE_ON_APPROVAL`, configurable off via `'false'`).
- **Done when:** both the background `startAlertEvaluator` and `GET /api/alerts` + `/webhooks/telegram` + `/api/approvals/:id/decision` drive the automated pipeline cleanly.

## Task 4 — Tests & verification
- Add `apps/backend/test/incident-pipeline.test.js` covering automated `alert.opened -> Hermes -> Telegram -> approve -> queued`, deduplication on repeated evaluation, `missing_heartbeat` skipping approval, and `reject` skipping execution.
- Verify full `TEST_DATABASE_URL=... npm test` passes with 0 failures and 0 skipped tests.
