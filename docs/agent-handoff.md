# Agent Handoff Guide — Observability Platform + Hermes

Date: 2026-12-08

This document is the fastest way for a new agent to understand the project state and continue work without rereading the full session history.

## 1) Product goal
Build a self-hosted observability platform for a single Linux VM / single server.

MVP shape:
- metrics-first observability platform, not Grafana
- Hermes embedded in the platform
- Hermes analyzes stored metrics and suggests remediation
- remediation is approval-gated by a human
- engineer can use a dashboard to see metrics, alerts, and audit history
- later phases may add richer dashboarding, traces/logs, and broader automation

## 2) Hard decisions already made
These are the current project constraints and should be treated as baseline unless the user changes them.

- **Target runtime for MVP:** Linux VM / single server
- **Primary MVP data source:** metrics only
- **Collector role on the server:** lightweight metrics collector, not an AI agent
- **Hermes role:** central AI service in the platform backend
- **Human approval:** required before remediation actions
- **Engineer access:** dashboard must not share the collector ingest token
- **Storage:** PostgreSQL is the system of record for metrics, saved dashboard config, alerts, and audit events
- **Collector transport:** authenticated HTTP ingest to backend
- **No Grafana dependency:** the platform owns the dashboard experience

## 3) Current repository state
The repo contains a working backend, Linux collector, secured dashboard UI, and PostgreSQL persistence for Sprint 1–3.

### Backend
Implemented:
- authenticated metrics ingest listener (`POST /metrics/ingest`, `METRICS_TOKEN`)
- host health endpoint (`GET /hosts/<host-id>/health`, `METRICS_TOKEN`)
- separate engineer session auth (`POST /auth/login`, `POST /auth/logout`, `GET /auth/session` with HMAC-signed `HttpOnly; SameSite=Strict` cookie `obs_session`)
- read-only bounded engineer APIs (`GET /api/hosts`, `GET /api/metrics/catalog`, `GET /api/metrics/query`)
- persisted dashboard view config (`GET /api/dashboard`, `PUT /api/dashboard`, `dashboards` table)
- host metadata store (`GET/PUT /api/hosts/<host-id>/metadata`, `host_metadata` table)
- persisted alert transition evaluation (`missing_heartbeat`, `cpu_high`, `memory_high`, `disk_high`, `service_down`) with optional background evaluator (`startAlertEvaluator`) and audit history (`GET /api/alerts`, `GET /api/audit`, `alerts` and `audit_events` tables)
- Hermes raw-metrics context builder (`hermes-context.js`), pluggable BYOK OpenAI-compatible LLM adapter with strict whitelist validation & deterministic fallback (`hermes-llm.js`, `hermes.js`, `hermes-service.js`), and engineer APIs (`POST /api/alerts/:id/analyze`, `GET /api/hermes/analyses`, `hermes_analyses` table)
- persisted human approval workflow (`approval_requests` table, `approval.js`, `approval-service.js`, `telegram-channel.js`) with engineer APIs (`GET /api/approvals`, `POST /api/approvals`, `POST /api/approvals/:id/decision`) and authenticated Telegram webhook (`POST /webhooks/telegram`)
- safe whitelist remediation executor (`remediation_executions` table, `remediation-service.js`, `apps/collector/src/remediation-executor.js`) with engineer APIs (`GET /api/remediations`, `POST /api/approvals/:id/execute`) and collector polling endpoints (`GET /remediations/pending`, `POST /remediations/:id/result`)
- automated incident pipeline (`incident-pipeline.js`: `alert.opened -> Hermes -> Telegram approval request`, and `approval.approved -> queued remediation`, configurable via `AUTO_ANALYZE_ON_ALERT` and `AUTO_EXECUTE_ON_APPROVAL`)
- schema migration runner (`npm run migrate` / `apps/backend/src/migrate.js`)
- operational hardening: `/healthz`, `/readyz`, PostgreSQL metric retention pruning (`retention.js`), `Dockerfile`, `docker-compose.yml` + `deploy/Caddyfile` TLS proxy, and `.env.example`
- static asset serving for the self-hosted web UI (`GET /`, `/styles.css`, `/client.js`, `/chart.js`, `/escape.js`, `/favicon.ico`)

Important files:
- `apps/backend/src/server.js`
- `apps/backend/src/main.js`
- `apps/backend/src/auth.js`
- `apps/backend/src/storage.js`
- `apps/backend/src/dashboard-api.js`
- `apps/backend/src/dashboard-store.js`
- `apps/backend/src/alert-service.js`
- `apps/backend/src/audit-log.js`
- `apps/backend/src/detection.js`
- `apps/backend/src/metrics-route.js`
- `apps/backend/src/migrate.js`
- `apps/backend/sql/schema.sql`
- `apps/backend/sql/migrations/002_sprint3.sql`

### Web UI
Implemented:
- self-hosted dashboard under `apps/web/src/` (`index.html`, `styles.css`, `client.js`, `chart.js`, `escape.js`)
- engineer login view, host status cards, metric catalog discovery, add/remove/reorder metric panels, SVG time-series charts, persisted view saving, persisted alerts, and audit history
- XSS-safe HTML escaping for untrusted host/metric/alert text and CSP headers

### Collector
Implemented:
- Linux host metrics sampling (`apps/collector/src/linux-metrics.js`)
- heartbeat metric + optional systemd service health sampling
- periodic batch sending to backend ingest (`apps/collector/src/collector.js`, `apps/collector/src/main.js`)
- systemd unit file (`apps/collector/observability-collector.service`) and `apps/collector/README.md`

### Documentation / decisions
- `docs/decisions/README.md`
- `docs/decisions/2026-12-08-observability-platform-decisions.md`
- `docs/decisions/2026-12-08-observability-platform-architecture.md`
- `docs/phase-2/roadmap.md`
- `docs/phase-2/sprints.md`
- `docs/phase-2/sprint-1-tasks.md`
- `docs/phase-2/sprint-2-tasks.md`
- `docs/phase-2/sprint-3-tasks.md`
- `docs/superpowers/plans/2026-12-08-observability-platform-mvp.md`
- `README.md` (Sprint 3 operating guide, migrations, credentials, TLS reverse proxy requirement)

## 4) What is already verified
- `TEST_DATABASE_URL=<postgres url> npm test`: all unit, UI, PostgreSQL integration, and repeatable E2E incident flow tests (`tests/e2e/incident-flow.test.js`) pass with 0 failures and 0 skipped.
- Live E2E verification in Chrome against PostgreSQL 16 + `node apps/backend/src/main.js` + `vm-demo` incident loop:
  - unauthenticated login screen -> authenticated dashboard -> saved SVG chart panels (`cpu.utilization` spike 98% -> recovery 28%) -> `cpu_high` opened/resolved -> Hermes diagnosis (`restart_service`) -> Telegram `/approve` -> whitelisted remediation `succeeded` -> complete `audit_events` sequence.

## 5) Important behavior and constraints
- The collector is **not** an AI agent.
- Hermes is **not** running inside every server.
- Alert evaluation runs both periodically via `startAlertEvaluator` (in `main.js`, configurable with `ALERT_EVAL_INTERVAL_MS`) and on-demand when `GET /api/alerts` is called.
- Do **not** expose `METRICS_TOKEN` to browser code or allow it on `/api/*` engineer routes.
- Keep `LISTEN_HOST=127.0.0.1` locally; place behind a TLS reverse proxy and set `DASHBOARD_SECURE_COOKIE=true` before remote access.

## 6) Sprint status
- **Sprint 1:** Done (PostgreSQL metrics storage).
- **Sprint 2:** Done (Linux collector + authenticated ingest).
- **Sprint 3:** Done (engineer auth boundary, read-only APIs, persisted dashboard config, running web UI, persisted alerts/audit, operating guide, and E2E browser verification).
- **Sprint 4:** Done (multi-rule threshold detection, background evaluator, Hermes raw-metrics context builder, host metadata, persisted diagnoses/recommendations, and dashboard UI integration).
- **Sprint 5:** Done (persisted approval queue, `canExecuteRemediation` execution gate, Telegram channel integration + secret-authenticated webhook, and Approval Queue UI).
- **Sprint 6:** Done (whitelist-only `execFile` remediation executor, approval-gated execution queue, failure/stdout/stderr capture, audit events, and Remediation Executions UI).
- **Sprint 7:** Done (repeatable E2E incident flow test `tests/e2e/incident-flow.test.js`, full Chrome dashboard walkthrough, and Phase 2 completion).
- **Sprint 8:** Done (automated incident pipeline `P3-01`: auto-Hermes + Telegram request on `alert.opened` and auto-queue on `approval.approved`, deduplicated).
- **Sprint 9:** Done (pluggable BYOK OpenAI-compatible LLM adapter `P3-02` with strict `WHITELIST_ACTIONS` enforcement and deterministic fallback).
- **Sprint 10:** Done (configurable allowlisted remediation action mapping `P3-03` via `REMEDIATION_MAP_PATH` with `ALLOWED_BINARIES` and `execFile`).
- **Sprint 11:** Done (production packaging & retention `P3-04`: `/healthz`, `/readyz`, `pruneOldMetrics` retention scheduler, `Dockerfile`, and `docker-compose.yml` + Caddy TLS proxy).

## 7) Known gaps / next work
All Phase 2 and Phase 3 exit criteria (`docs/phase-2/roadmap.md`, `docs/phase-3/roadmap.md`, and `docs/decisions/2026-12-08-phase-3-decisions.md`) are satisfied and verified. Any future Phase 4 scope (e.g. multi-host fleet RBAC, distributed traces, or logs correlation) should start from a new decision record in `docs/decisions/`.

## 8) Relevant test commands
- `npm test` (unit + UI tests; PG integration tests skip without `TEST_DATABASE_URL`)
- `TEST_DATABASE_URL=<postgres url> npm test` (full suite including isolated schema-per-test PostgreSQL integration tests)
- `DATABASE_URL=<postgres url> npm run migrate` (apply base schema + Sprint 3 migrations)
