# Phase 3 — Sprint 11 Implementation Task List

Date: 2026-12-08
Decision Ref: `P3-04` (`docs/decisions/2026-12-08-phase-3-decisions.md`)

## Goal
Harden the Observability Platform + Hermes backend for production deployment with liveness/readiness probes, automated PostgreSQL metric retention pruning, non-root container packaging, and a TLS-terminated Docker Compose stack.

## Task 1 — Health & readiness probes
- Add `checkDatabaseReady` in `apps/backend/src/storage.js`.
- Expose unauthenticated `GET /healthz` (process liveness) and `GET /readyz` (PostgreSQL connectivity returning `200` or `503` without leaking connection strings or stack traces).
- **Done when:** container orchestrators and reverse proxies can probe process liveness and DB readiness safely.

## Task 2 — PostgreSQL metric retention pruning
- Add `pruneOldMetrics` in `apps/backend/src/storage.js` deleting only from `metrics` older than `METRICS_RETENTION_DAYS` (never deleting `alerts`, `hermes_analyses`, `approval_requests`, `remediation_executions`, or `audit_events`).
- Create `apps/backend/src/retention.js` (`runMetricsRetention`, `startRetentionScheduler`) recording `metrics.pruned` in `audit_events` whenever rows are deleted, and wire it in `main.js`.
- **Done when:** old metric samples are pruned without disturbing recent metrics or incident/audit history.

## Task 3 — Production container & TLS Compose stack
- Create `Dockerfile` (non-root `node` user, `npm ci --omit=dev`), `.dockerignore`, `deploy/Caddyfile`, `docker-compose.yml` (PostgreSQL + migrate + backend + Caddy TLS proxy), `.env.example`, and update `README.md`.
- **Done when:** `docker compose config --quiet` and `docker build` succeed cleanly.

## Task 4 — Tests & verification
- Add `apps/backend/test/ops-hardening.test.js` covering `/healthz`, `/readyz`, and isolated PostgreSQL retention pruning.
- Verify full `TEST_DATABASE_URL=... npm test` passes with 0 failures and 0 skipped tests.
