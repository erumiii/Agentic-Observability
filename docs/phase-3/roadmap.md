# Phase 3 Roadmap — Production Hardening, Automated Pipeline & LLM Hermes

Date: 2026-12-08

Phase 3 hardens the single-VM Observability + Hermes platform for daily production operations and closes the automation and LLM gaps identified after Phase 2.

## Goal
Make the single-VM platform hands-free up to the human approval gate, smarter in incident diagnosis, adaptable to real service operations, and deployable as a TLS-protected stack:
- new alerts automatically trigger Hermes diagnosis and Telegram approval requests (deduplicated)
- human approval automatically queues the approved whitelisted remediation for the collector
- Hermes supports pluggable LLM diagnosis with strict whitelist validation and deterministic fallback
- collector whitelist action mappings can be safely tailored per service without shell access
- backend ships with container packaging, TLS reverse proxy config, health/readiness probes, and PostgreSQL metric retention pruning

## Scope
In scope:
- automated incident pipeline (`alert.opened -> Hermes -> Telegram -> approved -> queued`)
- pluggable Hermes LLM adapter with strict `WHITELIST_ACTIONS` guard and fallback
- safe, allowlisted action-mapping config for collector `execFile` execution
- `/healthz`, `/readyz`, PostgreSQL metric retention pruning, `Dockerfile`, and `docker-compose.yml` (with TLS reverse proxy)

Out of scope (deferred unless explicitly decided later):
- multi-tenant RBAC
- distributed tracing
- logs correlation engine
- auto-remediation without human approval

## Sprints

### Sprint 8 — Automated Incident Pipeline (`P3-01`)
- Trigger Hermes analysis (`analyzeAlertById`) and Telegram approval request (`requestApprovalForAnalysis`) automatically when an alert opens, with strict deduplication per alert.
- Automatically queue whitelisted execution (`executeApprovedRemediation`) when an approval transitions to `approved` (configurable via `AUTO_ANALYZE_ON_ALERT` and `AUTO_EXECUTE_ON_APPROVAL`).
- Verify zero duplicate analyses/requests/executions and complete audit logging.

### Sprint 9 — Pluggable Hermes LLM Adapter (`P3-02`)
- Add a provider-agnostic LLM client adapter in `apps/backend/src/hermes-llm.js` called by `hermes-service.js` when configured (`HERMES_LLM_URL` / `HERMES_LLM_API_KEY` / `HERMES_LLM_MODEL`).
- Strictly validate LLM JSON responses against `WHITELIST_ACTIONS` (or `null`), falling back cleanly to deterministic `analyzeIncident` on timeout, malformed output, or non-whitelisted output.
- Record whether diagnosis came from `llm` or `rules` in `context_summary` and `audit_events`.

### Sprint 10 — Configurable Safe Action Mapping (`P3-03`)
- Allow operators to define per-service command mappings for `restart_service`, `scale_service`, `clear_queue`, and `toggle_mode` in a static config file (`REMEDIATION_MAP_PATH`), still restricted to an explicit binary allowlist and `execFile` (`shell: false`).
- Reject any config entry containing shell binaries (`sh`, `bash`, `cmd`, `powershell`), relative paths, or unsafe arguments.

### Sprint 11 — Production Packaging & Retention (`P3-04`)
- Add `GET /healthz` (process liveness) and `GET /readyz` (PostgreSQL connectivity check).
- Add bounded PostgreSQL metric retention pruning (`pruneOldMetrics`, `METRICS_RETENTION_DAYS`) that never deletes `alerts`, `approval_requests`, `remediation_executions`, or `audit_events`.
- Add `Dockerfile`, `docker-compose.yml` (PostgreSQL + Backend + Caddy TLS reverse proxy), and production deployment guide in `README.md`.

## Exit Criteria
Phase 3 is complete when:
- an ingested metric spike flows automatically to a Telegram approval message and, once approved, executes without manual dashboard clicks
- Hermes LLM mode enforces `WHITELIST_ACTIONS` and safely falls back to deterministic rules when unavailable
- custom safe collector action mappings pass injection and allowlist tests
- `/healthz`, `/readyz`, retention pruning, and container build/startup pass verification
