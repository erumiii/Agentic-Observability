# Phase 2 — Sprint 6 Implementation Task List

Date: 2026-12-08

## Goal
Hermes-proposed actions can execute safely on the target Linux VM **only** after human approval (`approval_requests.status = 'approved'`) and **only** via a strict non-shell command whitelist, with every execution outcome and failure captured in PostgreSQL and `audit_events`.

## Starting point
- `approval.js` enforces `canExecuteRemediation(approval)` and `approval_requests` persists human `approved` / `rejected` / `expired` decisions (`apps/backend/sql/migrations/004_sprint5_approvals.sql`).
- No remediation executor, execution persistence table, or collector execution polling exists yet.

## Task 1 — Remediation executions migration
- Add `005_sprint6_remediations.sql` creating `remediation_executions` linked to `approval_requests(id)` (unique `approval_id` so one approval cannot execute twice).
- **Done when:** queued, running, succeeded, and failed execution records survive backend restarts.

## Task 2 — Collector-side safe whitelist executor
- Create `apps/collector/src/remediation-executor.js` implementing `resolveWhitelistedCommand`, `executeWhitelistedAction` (using `execFile`, never a shell), and `pollAndExecuteRemediations`.
- Reject non-whitelisted actions and unsafe service names (spaces, quotes, shell metacharacters, paths).
- **Done when:** only fixed `systemctl` commands for whitelisted actions and validated service names can run, and exit codes/stdout/stderr are captured.

## Task 3 — Backend remediation service
- Create `apps/backend/src/remediation-service.js` enforcing `canExecuteRemediation` before queueing execution (`403` + `remediation.blocked` audit event if not approved), preventing duplicate execution (`409`), claiming queued tasks for a host, and recording `succeeded`/`failed` outcomes in `remediation_executions` and `audit_events`.
- **Done when:** unapproved/rejected/expired approvals are blocked and every execution lifecycle step is auditable.

## Task 4 — Backend APIs & Dashboard UI
- Expose engineer endpoints `GET /api/remediations` and `POST /api/approvals/:id/execute` (engineer session cookie only), and collector endpoints `GET /remediations/pending` and `POST /remediations/:id/result` (`METRICS_TOKEN` bearer auth only).
- Add `"Queue Execution"` on approved requests and a `"Remediation Executions"` panel in `apps/web/src/`.
- **Done when:** an engineer can trigger an approved remediation from the UI and inspect its output/status.

## Task 5 — Tests, verification & commit
- Add unit tests for whitelist/injection rejection and collector polling (`apps/collector/test/remediation-executor.test.js`), plus auth boundary and isolated PostgreSQL integration tests (`apps/backend/test/remediation.test.js`).
- Run full `TEST_DATABASE_URL=... npm test` with 0 failures and 0 skipped tests.

## Deliberately deferred
Running the full Sprint 7 end-to-end incident demonstration flow on a live Linux VM (`docs/phase-2/sprints.md`).
