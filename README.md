# Observability Platform + Hermes

Self-hosted, metrics-first observability and human-gated remediation platform for Linux VMs — built without Grafana, with zero external UI libraries, and only one Node runtime dependency (`pg`).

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
- **Self-Hosted Operations Console:** Dark monochrome dashboard supporting 6 SVG chart models (**Line**, **Stacked Area**, **Bar**, **Pie**, **Number**, **Gauge**), multi-metric composition in a single widget (for example, `memory.total` + `memory.used`), inline panel title renaming, drag-and-drop widget reordering, persisted views, and configurable auto-refresh.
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
| **Database** | PostgreSQL 16 | Stores metrics, engineer users, dashboards, host metadata, alerts, Hermes analyses, approvals, remediations, and audit events |
| **Frontend UI** | Vanilla HTML5 / CSS3 / ES Modules | Custom SVG chart engine (`Line`, `Stacked Area`, `Bar`, `Pie`, `Number`, `Gauge`); no Grafana, no bundler |
| **Host Collector** | Node.js Linux agent + `systemd` | Samples `/proc`, `df`, and `systemctl`; polls/executes allowlisted remediations |
| **Reverse Proxy & TLS** | Caddy 2 (`caddy:2-alpine`) | Automatic HTTPS reverse proxy to backend port `8080` |
| **Packaging** | Docker & Docker Compose | Non-root `node:22-slim` container + PostgreSQL + automated migration service |
| **Testing** | Native `node --test` | Unit, UI, PostgreSQL integration, and repeatable end-to-end incident flow tests |
| **Optional Integrations** | OpenAI-compatible Chat Completions & Telegram Bot API | BYOK LLM diagnosis + `/approve` / `/reject` chat workflow |

---

## Installation & Deployment Guide

The platform separates the **Central Observability Server** (installed once) from the **Lightweight Collector Agent** (installed on each Linux server you want to monitor):

```text
┌──────────────────────────────────────────────────────────┐
│  TARGET SERVERS (Monitored Linux VMs / WSL)              │
│                                                          │
│  [Server A] apps/collector + systemd (HOST_ID=app-01)    │──┐
│  [Server B] apps/collector + systemd (HOST_ID=db-01)     │──┼── HTTPS + Bearer METRICS_TOKEN
│  [Server C] apps/collector + systemd (HOST_ID=wsl-dev)   │──┘      (no repo clone, no DB, no Docker)
└──────────────────────────────────────────────────────────┘
                                                               │
                                                               ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│  CENTRAL OBSERVABILITY SERVER (Docker Compose — installed once)              │
│                                                                              │
│  Caddy TLS (:80/:443) ──▶ Backend API + Web UI (:8080) ──▶ PostgreSQL 16     │
│                           (Hermes + Alerts + Approvals)                      │
└──────────────────────────────────────────────────────────────────────────────┘
```

---

## Part 1 — Install the Observability App (Central Server)

Install the central platform once on your observability host (VPS, home server, or local machine with Docker).

### Prerequisites
- Docker and Docker Compose v2

### 1.1 Configure Environment Variables

Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

Generate a strong shared secret for `METRICS_TOKEN` (used later when connecting target servers):

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Minimum variables in `.env`:

| Variable | Purpose |
|---|---|
| `POSTGRES_PASSWORD` | Password for PostgreSQL |
| `METRICS_TOKEN` | Secret bearer token shared with target collectors (never put in browser) |
| `SETUP_TOKEN` | Optional one-time token for first-run engineer setup (auto-generated and printed in backend logs if blank) |
| `DASHBOARD_PASSWORD` | Optional static engineer password (leave blank to register the first account in the UI) |
| `DASHBOARD_DOMAIN` | Domain pointing to this server (e.g. `obs.example.com`) for Caddy HTTPS, or `localhost` for local testing |

### 1.2 Start the Central Stack

```bash
docker compose up -d --build
```

This starts PostgreSQL (`postgres`), runs database migrations once (`migrate`), starts the backend (`backend`), and exposes HTTPS on ports `80` and `443` via Caddy (`caddy`).

Verify readiness:

```bash
curl -sk https://localhost/healthz
curl -sk https://localhost/readyz
```

Expected responses: `{"status":"ok"}` and `{"status":"ready"}`.

### 1.3 Complete First-Run Engineer Setup & Build Widgets

1. Open `https://<DASHBOARD_DOMAIN>` (or `https://localhost` locally — accept Caddy's self-signed local certificate in your browser).
2. **If `DASHBOARD_PASSWORD` is blank (recommended):**
   - Check your `SETUP_TOKEN` in `.env`, or read the auto-generated token from the startup logs:
     ```bash
     docker compose logs backend
     ```
   - Enter `SETUP_TOKEN`, choose your engineer username and password, and click **Create Account & Sign In**. First-run setup locks permanently once created.
   *(If `DASHBOARD_PASSWORD` is set in `.env`, sign in directly on the login screen.)*
3. Build widgets using the 3-step builder (**1. Select Instance** -> **2. Select Chart Model** -> **3. Select Metric Components**, e.g. `memory.total` + `memory.used`) -> **Add Panel**. Click any widget title to rename it inline, drag cards by the grip handle to reorder, and click **Save View** to persist to PostgreSQL.

### 1.4 Optional Central Server Integrations

All optional integrations remain safely disabled when left blank in `.env`:

- **Hermes BYOK LLM:** Set `HERMES_LLM_URL` (OpenAI or local Ollama `/v1/chat/completions`), optional `HERMES_LLM_API_KEY`, and `HERMES_LLM_MODEL`. Invalid or non-whitelisted LLM outputs automatically fall back to deterministic rules.
- **Telegram Approval Channel:** Set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `TELEGRAM_WEBHOOK_SECRET`, and `TELEGRAM_ALLOWED_USER_IDS`, then point your bot webhook to `https://<DASHBOARD_DOMAIN>/webhooks/telegram`.
- **Automated Pipeline & Retention:** `AUTO_ANALYZE_ON_ALERT=true` and `AUTO_EXECUTE_ON_APPROVAL=true` automate the alert-to-queue flow; `METRICS_RETENTION_DAYS=30` prunes old `metrics` rows while preserving `alerts`, approvals, remediations, and `audit_events` (`0` disables).

---

## Part 2 — Setup Collector Agent on Target Linux Servers

Install the lightweight agent on **each** Linux VM (or WSL) you want to monitor. Target servers do **not** need PostgreSQL, Docker, or a clone of this repository.

### Prerequisites (on each target Linux host)
- `curl` and Node.js 20+ (recommended Node.js 24)

If Node.js is not installed yet on Ubuntu/Debian:

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs
```

### 2.1 One-Line Agent Installation

Run this on each target server using the `METRICS_TOKEN` from Part 1 (customize `HOST_ID` per server, or omit it to use the machine hostname):

```bash
curl -fsSL https://<DASHBOARD_DOMAIN>/collector/install.sh | sudo BACKEND_URL=https://<DASHBOARD_DOMAIN> METRICS_TOKEN=<your-metrics-token> HOST_ID=prod-vm-1 bash
```

- **Local dev with self-signed `https://localhost` (e.g. from WSL):** add `INSECURE_TLS=true` and `curl -fsSLk`:
  ```bash
  curl -fsSLk https://localhost/collector/install.sh | sudo BACKEND_URL=https://localhost METRICS_TOKEN=<your-metrics-token> HOST_ID=wsl-dev INSECURE_TLS=true bash
  ```
- **Installing from an existing local checkout:**
  ```bash
  sudo BACKEND_URL=http://127.0.0.1:8080 METRICS_TOKEN=<your-metrics-token> bash scripts/install-collector.sh
  ```

The installer creates an unprivileged `observability` user, installs only the 7 collector files into `/opt/agentic-observability`, writes `/etc/agentic-observability/collector.env` (`root:root`, mode `0600`), and enables `observability-collector.service` under `systemd` (or prints a manual run command on WSL without `systemd`).

### 2.2 Verify Agent Telemetry

```bash
sudo systemctl status observability-collector
journalctl -u observability-collector -f
```

Within 15 seconds, the host appears in the dashboard's **Monitored Hosts** table with status `healthy` and its metrics become selectable in step **3. Select Metric Components**.

### 2.3 Agent Options & Uninstall

Optional environment variables accepted by `install-collector.sh` (or editable later in `/etc/agentic-observability/collector.env` followed by `sudo systemctl restart observability-collector`):
- `HOST_ID`: Custom host name shown in the dashboard.
- `SERVICE_NAME`: Monitor a `systemd` unit via `service.active` (e.g. `SERVICE_NAME=nginx.service`).
- `ENABLE_REMEDIATION=true` & `REMEDIATION_MAP_PATH`: Poll approved remediations and run only allowlisted binaries (`execFile`, `shell: false`). See [`apps/collector/README.md`](apps/collector/README.md).

To remove the collector from a server:

```bash
sudo bash scripts/install-collector.sh --uninstall   # keeps /etc/agentic-observability/collector.env
sudo bash scripts/install-collector.sh --purge       # removes everything including collector.env
```

### 2.4 Optional: Simulated Linux Agent Container (Windows/macOS Demo)

If you want to test on Windows/macOS without WSL, run a temporary Linux container attached to the Compose network:

```bash
docker run -d --rm --name obs-collector \
  --network agentic-observability_internal \
  -v "$(pwd):/app:ro" -w /app \
  -e BACKEND_URL=http://backend:8080 \
  -e METRICS_TOKEN=<your-metrics-token> \
  -e HOST_ID=demo-vm \
  node:22-slim node apps/collector/src/main.js
```

*(If Compose runs with `-p <name>`, set `--network <name>_internal`.)*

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

- **Strict Credential Isolation:** `METRICS_TOKEN` is accepted only on collector endpoints (`/metrics/ingest`, `/hosts/:id/health`, `/remediations/*`, `/collector/files/*`) and is never accepted on `/api/*` or exposed to browser assets. Engineer sessions use `HttpOnly; SameSite=Strict` HMAC-signed cookies (`DASHBOARD_SECURE_COOKIE=true` behind HTTPS).
- **No Arbitrary Command Execution:** Collector remediation strictly rejects shells and unallowlisted binaries (`execFile`, `shell: false`).
- **Human-in-the-Loop Gate:** No remediation executes without a persisted `approved` record in `approval_requests`.

Architecture, product decisions, and implementation plans live in:
- [`docs/decisions/`](docs/decisions/)
- [`docs/superpowers/plans/2026-12-08-observability-platform-mvp.md`](docs/superpowers/plans/2026-12-08-observability-platform-mvp.md)
- [`docs/agent-handoff.md`](docs/agent-handoff.md)
