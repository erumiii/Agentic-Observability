# Phase 3 — Sprint 10 Implementation Task List

Date: 2026-12-08
Decision Ref: `P3-03` (`docs/decisions/2026-12-08-phase-3-decisions.md`)

## Goal
Allow Linux VM operators to configure explicit per-service remediation commands (for `restart_service`, `scale_service`, `clear_queue`, `toggle_mode`) via a read-only config file (`REMEDIATION_MAP_PATH`), while strictly enforcing `ALLOWED_BINARIES`, argument safety, and `execFile` (`shell: false`).

## Task 1 — Safe remediation map validation & loader
- Update `apps/collector/src/remediation-executor.js` with `ALLOWED_BINARIES`, `validateRemediationMap`, and `loadRemediationMap`.
- Reject shells (`sh`, `bash`, `cmd`, `powershell`), relative/absolute binary paths, unknown actions, unsafe service names, and shell metacharacters or `..` in arguments.
- **Done when:** invalid maps fail fast at collector startup and cannot introduce arbitrary commands.

## Task 2 — Collector wiring & documentation
- Update `resolveWhitelistedCommand`, `executeWhitelistedAction`, and `pollAndExecuteRemediations` to accept `actionMap` and fall back cleanly to default `systemctl` commands when a service/action is not overridden.
- Load `REMEDIATION_MAP_PATH` in `apps/collector/src/main.js` and document it in `README.md` and `apps/collector/README.md`.
- **Done when:** collector uses custom allowlisted commands when configured and defaults to `systemctl` otherwise.

## Task 3 — Tests & verification
- Expand `apps/collector/test/remediation-executor.test.js` for custom safe mappings, default fallback, shell/injection rejection, and file loading.
- Verify full `TEST_DATABASE_URL=... npm test` passes with 0 failures and 0 skipped tests.
