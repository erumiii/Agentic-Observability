# Phase 2 — Sprint 7 Implementation Task List

Date: 2026-12-08

## Goal
Prove the full Phase 2 incident loop end to end — from host metric spike and alert opening, through Hermes context-aware diagnosis, human approval via Telegram, whitelisted remediation execution by the collector, recovery resolution, audit trail completeness, and live dashboard visibility without Grafana — and ensure the flow runs repeatably without manual repair.

## Task 1 — Repeatable end-to-end incident test
- Create `tests/e2e/incident-flow.test.js` using an isolated random PostgreSQL schema and real HTTP server boundary.
- Drive the complete incident loop: metric ingestion -> `cpu_high` alert opened -> Hermes analysis -> Telegram approval request -> blocked premature execution (`403`) -> Telegram webhook `/approve` -> queued execution -> collector `pollAndExecuteRemediations` -> recovery ingest -> `cpu_high` resolved -> full audit trail verification.
- Run a second consecutive spike cycle without manual repair and verify Hermes adapts to recommend `scale_service`.
- **Done when:** `TEST_DATABASE_URL=... npm test` runs the repeated E2E loop cleanly with 0 failures.

## Task 2 — Live full-stack & Chrome browser verification
- Run PostgreSQL 16, `npm run migrate`, `node apps/backend/src/main.js`, and drive a full incident loop on `http://127.0.0.1:8080`.
- Verify in real Chrome that Monitored Hosts, saved SVG chart panels, resolved alerts, Hermes diagnoses, approved requests, succeeded remediations, and full audit history all render accurately with 0 console errors.
- **Done when:** the live dashboard shows the complete incident loop end to end without Grafana.

## Task 3 — Phase 2 completion docs & commit
- Update `README.md` and `docs/agent-handoff.md` with Sprint 7 E2E instructions and Phase 2 completion summary.
- Run final full `npm test` (with `TEST_DATABASE_URL`) after the last edit and commit cleanly.
