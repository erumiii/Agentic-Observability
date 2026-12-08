# Phase 2 — Sprint 5 Implementation Task List

Date: 2026-12-08

## Goal
Engineers can send approval requests containing Hermes incident context to one chat channel (**Telegram**), approve or reject them via Telegram or the authenticated dashboard, and persist all decisions in PostgreSQL so no remediation can ever execute before approval.

## Starting point
- Hermes diagnoses and whitelisted action recommendations are persisted in `hermes_analyses` (`apps/backend/sql/migrations/003_sprint4_hermes.sql`).
- `apps/backend/src/approval.js` is a small in-memory stub without persistence, expiration, command parsing, or chat channel integration.

## Task 1 — Approvals migration
- Add `004_sprint5_approvals.sql` creating `approval_requests` linked to `hermes_analyses` and `alerts` with status (`pending`, `approved`, `rejected`, `expired`), channel tracking, actor, note, and expiration timestamps.
- **Done when:** approval requests and decisions survive backend restarts in PostgreSQL.

## Task 2 — Approval gate & Telegram channel integration
- Upgrade `approval.js` with `parseApprovalCommand` and `canExecuteRemediation` (strictly requiring `status === 'approved'` and a `WHITELIST_ACTIONS` action).
- Create `telegram-channel.js` to format incident context messages, send via Telegram Bot API (`sendMessage`), verify `X-Telegram-Bot-Api-Secret-Token` fail-closed with `timingSafeEqual`, and enforce allowed `chatId` and `allowedUserIds`.
- **Done when:** unauthorized Telegram webhook calls, wrong chat IDs, and unauthorized senders are rejected.

## Task 3 — Persisted approval service
- Create `approval-service.js` to request approval for a Hermes analysis (rejecting non-whitelisted/null actions and duplicate pending requests), deliver to Telegram if configured, record `approve`/`reject` decisions (rejecting expired or already-decided requests), and write `approval.*` events to `audit_events`.
- **Done when:** every request, notification, approval, and rejection is persisted and auditable.

## Task 4 — Engineer APIs & Dashboard UI
- Expose `GET /api/approvals`, `POST /api/approvals`, `POST /api/approvals/:id/decision` (engineer session cookie only, never `METRICS_TOKEN`), and `POST /webhooks/telegram` (Telegram webhook secret header only).
- Add `"Request Approval"` on Hermes recommendations and an `"Approval Queue"` section with Approve/Reject controls in `apps/web/src/`.
- **Done when:** an engineer can request approval from the UI and decide via Telegram or the UI.

## Task 5 — Tests & verification
- Add unit, auth boundary, Telegram webhook, and isolated PostgreSQL integration tests in `apps/backend/test/approval.test.js`.
- Verify full `TEST_DATABASE_URL=... npm test` passes with 0 failures and 0 skipped tests.

## Deliberately deferred
Executing the approved whitelist action on the target VM (Sprint 6) and the end-to-end incident execution demo (Sprint 7).
