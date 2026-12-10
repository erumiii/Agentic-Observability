# Observability Platform + Hermes

Self-hosted, metrics-first observability and human-gated remediation platform for single Linux VMs — built without Grafana, with zero external UI libraries, and only one Node runtime dependency (`pg`).

## Overview

**Observability Platform + Hermes** monitors Linux server telemetry (CPU, memory, disk, network, heartbeat, and optional `systemd` unit health), detects threshold/heartbeat incidents automatically, diagnoses root causes with **Hermes** (pluggable BYOK OpenAI-compatible LLM or deterministic rule fallback), and executes only human-approved, allowlisted actions without ever spawning a shell.

```text
Linux VM Collector ──(METRICS_TOKEN)──▶ Backend API + Evaluator ──▶ PostgreSQL 16
   (metrics +                              │                           │
    remediation poller)                    ▼                           ▼
                                     Hermes Analyzer             Self-Hosted Web UI
                                    (BYOK LLM / Rules)         (6 Chart Models, Cookie Auth)
                                           │                           ▲
                                           ▼                           │
                                 Telegram / Web Approval ────(Caddy TLS HTTPS)
```

### Core Capabilities
- **Self-Hosted Operations Console:** Dark monochrome dashboard supporting 6 SVG chart models (**Line**, **Stacked Area**, **Bar**, **Pie**, **Number**, **Gauge**), multi-metric composition in a single widget (for example, `memory.total` + `memory.used`), inline panel title renaming, persisted views, and configurable auto-refresh.
- **Automated Incident Detection:** Background and on-demand evaluator for `missing_heartbeat`, `cpu_high`, `memory_high`, `disk_high`, and `service_down`.
- **Hermes Incident Diagnosis:** Reads raw PostgreSQL metrics independently of saved dashboard panels, supports BYOK OpenAI-compatible endpoints (`HERMES_LLM_URL`) with strict whitelist enforcement, and automatically falls back to deterministic rules when unconfigured or invalid.
- **Human Approval Gate:** Requires explicit engineer approval from the Web UI or Telegram webhook (`POST /webhooks/telegram`) before any remediation is queued.
- **Safe Non-Shell Remediation:** The Linux collector polls approved work and executes only allowlisted binaries (`execFile`, `shell: false`) configured directly or via a read-only `REMEDIATION_MAP_PATH` JSON map, recording stdout/stderr/exit code and full audit history.
- **Operational Readiness:** Automated DB migrations (`npm run migrate`), `/healthz` & `/readyz` probes, configurable metric retention pruning (`METRICS_RETENTION_DAYS`), and Docker Compose packaging with Caddy automatic HTTPS.

---

## Tech Stack

| Layer | Technology | Notes |
|---|---|---|
| **Runtime & Backend** | Node.js 22+ (ESM, `node:http`) | Zero framework bloat; only runtime dependency is `pg` |
| **Database** | PostgreSQL 16 | Stores metrics, dashboards, host metadata, alerts, Hermes analyses, approvals, remediations, and audit events |
| **Frontend UI** | Vanilla HTML5 / CSS3 / ES Modules | Custom SVG chart engine (`Line`, `Stacked Area`, `Bar`, `Pie`, `Number`, `Gauge`); no Grafana, no bundler |
| **Host Collector** | Node.js Linux agent + `systemd` | Samples `/proc`, `df`, and `systemctl`; polls/executes allowlisted remediations |
| **Reverse Proxy & TLS** | Caddy 2 (`caddy:2-alpine`) | Automatic HTTPS reverse proxy to backend port `8080` |
| **Packaging** | Docker & Docker Compose | Non-root `node:22-slim` container + PostgreSQL + automated migration service |
| **Testing** | Native `node --test` | Unit, UI, PostgreSQL integration, and repeatable end-to-end incident flow tests |
| **Optional Integrations** | OpenAI-compatible Chat Completions & Telegram Bot API | BYOK LLM diagnosis + `/approve` / `/reject` chat workflow |

---

## Quick Start (Plug & Play with Docker Compose)

### Prerequisites
- Docker and Docker Compose v2
- A Linux VM target (or Docker `node:22-slim` container for local testing) to run the collector

### 1. Configure Environment Variables

Copy `.env.example` to `.env` and fill in your credentials:

```bash
cp .env.example .env
```

Minimum required variables in `.env`:

| Variable | Purpose |
|---|---|
| `POSTGRES_PASSWORD` | Password for the PostgreSQL database |
| `METRICS_TOKEN` | Secret bearer token used exclusively by the Linux collector |
| `DASHBOARD_PASSWORD` | Engineer login password for the web dashboard |
| `DASHBOARD_DOMAIN` | Public domain (e.g. `obs.example.com`) for Caddy HTTPS, or `localhost` for local testing |

### 2. Start the Platform

```bash
docker compose up -d --build
```

This starts PostgreSQL (`postgres`), runs database migrations once (`migrate`), launches the backend (`backend`), and serves HTTPS on ports `80` and `443` via Caddy (`caddy`).

Verify readiness:

```bash
curl -sk https://localhost/healthz
curl -sk https://localhost/readyz
```

Expected responses: `{"status":"ok"}` and `{"status":"ready"}`.

### 3. Open the Dashboard & Build Widgets

1. Visit `https://<DASHBOARD_DOMAIN>` (or `https://localhost` when running locally — accept Caddy's self-signed local certificate in your browser).
2. Sign in with `DASHBOARD_USERNAME` (default: `engineer`) and `DASHBOARD_PASSWORD`.
3. Create a metric widget using the 3-step builder:
   - **1. Select Instance** (and optional custom widget title)
   - **2. Select Chart Model** (`Line`, `Stacked Area`, `Bar`, `Pie`, `Number`, or `Gauge`)
   - **3. Select Metric Components** (check 1–6 discovered metrics, e.g. `memory.total` + `memory.used`) -> **Add Panel**
4. Click any widget title to rename it inline, switch chart models from the widget header dropdown, and click **Save View** to persist to PostgreSQL.

### 4. Connect a Linux Host Collector

On the Linux VM you want to monitor, follow [`apps/collector/README.md`](apps/collector/README.md) to install and run the collector as a `systemd` service, or run it directly:

```bash
BACKEND_URL=https://<DASHBOARD_DOMAIN> METRICS_TOKEN=<your-metrics-token> node apps/collector/src/main.js
```

To quickly test locally on Windows/macOS using a temporary Linux container attached to the Compose network:

```bash
docker run -d --rm --name obs-collector \
  --network agentic-observability_internal \
  -v "$(pwd):/app:ro" -w /app \
  -e BACKEND_URL=http://backend:8080 \
  -e METRICS_TOKEN=<your-metrics-token> \
  -e HOST_ID=demo-vm \
  node:22-slim node apps/collector/src/main.js
```

*(If you run Compose with a custom project name `-p <name>`, set `--network <name>_internal`.)*

### 5. Optional Integrations

All optional features work safely out of the box when left blank:

- **Hermes BYOK LLM:** Set `HERMES_LLM_URL` (e.g. OpenAI or local Ollama `/v1/chat/completions`), optional `HERMES_LLM_API_KEY`, and `HERMES_LLM_MODEL`. Non-whitelisted outputs automatically fall back to deterministic rules.
- **Telegram Approval Channel:** Set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `TELEGRAM_WEBHOOK_SECRET`, and `TELEGRAM_ALLOWED_USER_IDS`, then point your bot webhook to `https://<DASHBOARD_DOMAIN>/webhooks/telegram`.
- **Automated Pipeline & Retention:** `AUTO_ANALYZE_ON_ALERT=true` and `AUTO_EXECUTE_ON_APPROVAL=true` run the full alert-to-queue flow automatically; `METRICS_RETENTION_DAYS=30` prunes old `metrics` rows while preserving `alerts`, approvals, remediations, and `audit_events` (`0` disables).
- **Whitelisted Remediation Execution:** Set `ENABLE_REMEDIATION=true` on the collector and optionally `REMEDIATION_MAP_PATH` pointing to a read-only JSON action map (uses `execFile` with `ALLOWED_BINARIES` only).

---

## Local Development & Testing (Without Docker Compose)

Run migrations and start the backend locally against a PostgreSQL instance:

```powershell
$env:DATABASE_URL="postgres://postgres:postgres@127.0.0.1:5432/postgres"
npm run migrate

$env:METRICS_TOKEN="collector-ingest-token"
$env:DASHBOARD_PASSWORD="change-me-engineer-password"
$env:DASHBOARD_USERNAME="engineer"
node apps/backend/src/main.js
```

Run unit, UI, and documentation tests:

```powershell
npm test
```

Run the full test suite including isolated PostgreSQL integration tests and the repeatable end-to-end incident flow (`tests/e2e/incident-flow.test.js`):

```powershell
$env:TEST_DATABASE_URL="postgres://postgres:postgres@127.0.0.1:5432/postgres"
npm test
```

---

## Security Architecture & Documentation

- **Strict Credential Isolation:** `METRICS_TOKEN` is accepted only on collector endpoints (`/metrics/ingest`, `/hosts/:id/health`, `/remediations/*`) and is never accepted on `/api/*` or exposed to browser assets. Engineer sessions use `HttpOnly; SameSite=Strict` HMAC-signed cookies (`DASHBOARD_SECURE_COOKIE=true` behind HTTPS).
- **No Arbitrary Command Execution:** Collector remediation strictly rejects shells and unallowlisted binaries (`execFile`, `shell: false`).
- **Human-in-the-Loop Gate:** No remediation executes without a persisted `approved` record in `approval_requests`.

Architecture, product decisions, and implementation plans live in:
- [`docs/decisions/`](docs/decisions/)
- [`docs/superpowers/plans/2026-12-08-observability-platform-mvp.md`](docs/superpowers/plans/2026-12-08-observability-platform-mvp.md)
- [`docs/agent-handoff.md`](docs/agent-handoff.md)
