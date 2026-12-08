# Observability Platform + Hermes

MVP: single Linux VM, metrics only, approval-gated Hermes remediation.

See `docs/decisions/` for the product and architecture decisions.
See `docs/superpowers/plans/2026-12-08-observability-platform-mvp.md` for the implementation plan.

## Operating Guide (Sprint 3)

### 1. Database & Schema Migrations

Set `DATABASE_URL` to a PostgreSQL connection string and apply all schemas and migrations (base `metrics` table plus Sprint 3 `dashboards`, `alerts`, and `audit_events` tables):

```powershell
$env:DATABASE_URL="postgres://postgres:postgres@127.0.0.1:5432/postgres"
npm run migrate
```

### 2. Credentials & Network Security

The collector and the engineer dashboard use **separate credentials**:

- `METRICS_TOKEN`: Bearer token used only by the Linux collector (`POST /metrics/ingest`) and host health checks (`GET /hosts/<host-id>/health`). Never expose this token to browser code or browser storage.
- `DASHBOARD_PASSWORD` (required for engineer login) and `DASHBOARD_USERNAME` (optional, defaults to `engineer`): Server-side credentials for the dashboard UI (`POST /auth/login`). Sessions use an `HttpOnly; SameSite=Strict` HMAC-signed cookie (`obs_session`).
- `DASHBOARD_SESSION_SECRET` (optional): Custom HMAC signing secret for session cookies.
- `LISTEN_HOST` (optional, defaults to `127.0.0.1`) and `PORT` (optional, defaults to `8080`).
- `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `TELEGRAM_WEBHOOK_SECRET`, and `TELEGRAM_ALLOWED_USER_IDS` (optional, Sprint 5): Enable sending human approval requests to Telegram and receiving `/approve <id>` or `/reject <id>` webhook callbacks on `POST /webhooks/telegram`.
- `ENABLE_REMEDIATION=true` (optional on collector, Sprint 6): Enables polling `GET /remediations/pending` and executing **only** approved whitelisted `systemctl` actions on the Linux VM.
- `REMEDIATION_MAP_PATH` (optional on collector, Sprint 10): Path to a read-only JSON file mapping `<targetService>.<whitelistedAction>` to `{ "bin": "<allowed-binary>", "args": [...] }` (`ALLOWED_BINARIES` only, `execFile` without shell; falls back to `systemctl`).
- `AUTO_ANALYZE_ON_ALERT` and `AUTO_EXECUTE_ON_APPROVAL` (optional, default `true` in `main.js`, Sprint 8): Automatically trigger Hermes analysis + Telegram approval request when a new alert opens, and queue whitelisted execution as soon as an engineer approves.
- `HERMES_LLM_URL`, `HERMES_LLM_API_KEY` (optional for local Ollama), `HERMES_LLM_MODEL`, and `HERMES_LLM_TIMEOUT_MS` (optional, Sprint 9): BYOK OpenAI-compatible chat-completions endpoint for Hermes diagnosis. Unconfigured, failing, or non-whitelisted LLM responses fall back automatically to deterministic rules.
- `METRICS_RETENTION_DAYS` (optional, default `30`, Sprint 11) and `METRICS_RETENTION_INTERVAL_MS`: Automatically prunes expired rows from `metrics` while preserving `alerts`, approvals, remediations, and `audit_events` (`0` disables).

> **Security requirement:** Keep `LISTEN_HOST=127.0.0.1` for local use. Before exposing the dashboard remotely, place it behind a **TLS reverse proxy** (HTTPS) and set `DASHBOARD_SECURE_COOKIE=true`.

### 3. Production Deployment (Docker Compose + Caddy TLS)

Copy `.env.example` to `.env`, set strong secrets, and launch PostgreSQL + automated migrations + backend + Caddy TLS proxy:

```bash
cp .env.example .env
docker compose up -d --build
```

Health & readiness probes:
- `GET /healthz` -> `200 { "status": "ok" }` (process liveness)
- `GET /readyz` -> `200 { "status": "ready" }` or `503 { "status": "unavailable" }` (PostgreSQL connectivity)

### 4. Local Startup

Start the backend (which serves the ingest listener, engineer APIs, and the self-hosted web UI):

```powershell
$env:DATABASE_URL="postgres://postgres:postgres@127.0.0.1:5432/postgres"
$env:METRICS_TOKEN="collector-ingest-token"
$env:DASHBOARD_PASSWORD="change-me-engineer-password"
$env:DASHBOARD_USERNAME="engineer"
node apps/backend/src/main.js
```

Start the Linux collector on the monitored Linux VM (see `apps/collector/README.md` for systemd setup):

```bash
BACKEND_URL=http://127.0.0.1:8080 METRICS_TOKEN=collector-ingest-token node apps/collector/src/main.js
```

### 5. Browser Access

Open `http://127.0.0.1:8080/` in a browser and sign in with `DASHBOARD_USERNAME` and `DASHBOARD_PASSWORD`.

From the dashboard you can:
- Inspect monitored hosts and `healthy` / `stale` heartbeat status
- Discover collected metrics per host from PostgreSQL without hardcoded metric names
- Add, remove, and reorder metric time-series panels and adjust the time range
- Save the dashboard view (`PUT /api/dashboard`) so it persists across backend restarts
- View persisted open/resolved alerts (`missing_heartbeat`, `cpu_high`) and audit history

### 6. Running Tests

Run unit and UI tests:

```powershell
npm test
```

Run the full suite including isolated PostgreSQL integration tests and the repeatable end-to-end incident flow (`tests/e2e/incident-flow.test.js`, covering metric spike -> alert -> Hermes analysis -> Telegram approval -> whitelisted remediation -> recovery -> audit trail):

```powershell
$env:TEST_DATABASE_URL="postgres://postgres:postgres@127.0.0.1:5432/postgres"
npm test
```

All Phase 2 milestones (Sprints 1–7) are complete: single-VM metrics collection, PostgreSQL persistence, secured self-hosted dashboard without Grafana, Hermes context-aware diagnosis, Telegram approval gate, whitelist-only remediation execution, and end-to-end incident verification.
