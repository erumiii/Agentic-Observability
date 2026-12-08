# Phase 3 — Sprint 9 Implementation Task List

Date: 2026-12-08
Decision Ref: `P3-02` (`docs/decisions/2026-12-08-phase-3-decisions.md`)

## Goal
Allow operators to bring their own OpenAI-compatible LLM key/endpoint (`HERMES_LLM_URL`, `HERMES_LLM_API_KEY`, `HERMES_LLM_MODEL`) to enrich Hermes incident diagnoses, while strictly enforcing `WHITELIST_ACTIONS` on LLM output and falling back cleanly to the deterministic rule analyzer whenever the LLM is unconfigured, unreachable, or returns invalid/non-whitelisted actions.

## Task 1 — Pluggable LLM client adapter
- Create `apps/backend/src/hermes-llm.js` (`parseLlmDiagnosisResponse`, `createHermesLlmClient`).
- Support OpenAI-compatible `/v1/chat/completions` endpoints with optional `apiKey` (supporting both hosted providers and local Ollama).
- Validate JSON structure, `confidence` (`low | medium | high`), `diagnosis` length, and strict `WHITELIST_ACTIONS` / `null` membership.
- **Done when:** malformed JSON or non-whitelisted actions from the LLM are rejected without throwing.

## Task 2 — Backend integration & deterministic fallback
- Update `hermes-service.js` to accept `llmClient`, use LLM output when valid (`analysisSource: 'llm'`), and fall back to `analyzeIncident` (`analysisSource: 'rules_fallback'`) while logging `hermes.llm_fallback` in `audit_events` if the LLM fails or proposes a disallowed action.
- Wire `llmClient` through `incident-pipeline.js`, `dashboard-api.js`, `server.js`, and `main.js`.
- **Done when:** missing or failing LLM configuration never interrupts incident analysis or approval workflows.

## Task 3 — Documentation & tests
- Document `HERMES_LLM_URL`, `HERMES_LLM_API_KEY`, `HERMES_LLM_MODEL`, and `HERMES_LLM_TIMEOUT_MS` in `README.md`.
- Add unit and isolated PostgreSQL integration tests in `apps/backend/test/hermes-llm.test.js`.
- Verify full `TEST_DATABASE_URL=... npm test` passes with 0 failures and 0 skipped tests.
