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
- **Storage:** PostgreSQL is the system of record for metrics
- **Collector transport:** authenticated HTTP ingest to backend
- **No Grafana dependency:** the platform owns the dashboard experience

## 3) Current repository state
The repo now contains a real codebase with working backend and collector pieces.

### Backend
Implemented:
- authenticated metrics ingest listener
- PostgreSQL-backed metric storage and queries
- detection helper with stale-heartbeat logic
- health endpoint for a host based on stored heartbeat data

Important files:
- `apps/backend/src/server.js`
- `apps/backend/src/main.js`
- `apps/backend/src/detection.js`
- `apps/backend/src/metrics-route.js`
- `apps/backend/src/storage.js`
- `apps/backend/sql/schema.sql`
- `apps/backend/test/http-ingest.test.js`
- `apps/backend/test/detection.test.js`
- `apps/backend/test/host-health.test.js`

### Collector
Implemented:
- Linux host metrics sampling
- heartbeat metric
- optional systemd service health sampling
- periodic batch sending to backend ingest
- systemd unit file
- Linux install/run docs

Important files:
- `apps/collector/src/linux-metrics.js`
- `apps/collector/src/collector.js`
- `apps/collector/src/main.js`
- `apps/collector/observability-collector.service`
- `apps/collector/README.md`
- `apps/collector/test/linux-metrics.test.js`
- `apps/collector/test/collector-transport.test.js`

### Documentation / decisions
Implemented decision and architecture records:
- `docs/decisions/README.md`
- `docs/decisions/2026-12-08-observability-platform-decisions.md`
- `docs/decisions/2026-12-08-observability-platform-architecture.md`
- `docs/phase-2/roadmap.md`
- `docs/phase-2/sprints.md`
- `docs/phase-2/sprint-1-tasks.md`
- `docs/phase-2/sprint-2-tasks.md`
- `docs/phase-2/sprint-3-tasks.md`
- `docs/superpowers/plans/2026-12-08-observability-platform-mvp.md`

### README
`README.md` now points to the implementation plan and explains Sprint 1/2 status at a high level.

## 4) What is already verified
Last verified after the latest code change:
- `npm test` passed
- PostgreSQL integration test passed
- Linux collector ran inside a Linux container and produced 9 samples for a cycle
- collector data was ingested by backend and visible in PostgreSQL
- `/hosts/<host-id>/health` returned:
  - `healthy` for a host with recent heartbeat
  - `stale` for a host with no heartbeat

## 5) Important behavior and constraints
These are easy to miss.

- The collector is **not** an AI agent.
- Hermes is **not** running inside every server.
- The current stale-heartbeat alert is **on-demand** via health query, not a background scheduler.
- The collector uses the same bearer token only for ingest.
- Do **not** expose the collector token to browser code.
- The dashboard/access work for Sprint 3 still needs a separate engineer auth boundary.
- `apps/backend/src/audit-log.js` is still in-memory only; audit persistence is not done yet.
- The web UI under `apps/web/src/` is still only string renderers / scaffolds.

## 6) Sprint status
### Sprint 1
Metrics storage is done.

### Sprint 2
Real Linux collector + authenticated ingest is done and pushed.

Latest commit on `main`:
- `0ee0316` — `feat: collect Linux host metrics with authenticated ingest`

### Sprint 3
Only the **breakdown document** has been prepared so far.

Created:
- `docs/phase-2/sprint-3-tasks.md`

Sprint 3 scope is currently:
1. read-only data APIs
2. saved dashboard configuration
3. running dashboard UI
4. actual alert and audit views
5. engineer access boundary
6. end-to-end acceptance and operating guide

The sequencing note in the document matters:
- implement the engineer access boundary before exposing browser routes
- do not publish dashboard APIs to unauthenticated clients

## 7) Known gaps / next work
This is the real remaining work.

### Immediate next step
Start Sprint 3 implementation, likely in this order:
1. engineer access boundary
2. read-only data APIs
3. saved dashboard configuration
4. dashboard UI
5. alert and audit persistence/views
6. end-to-end browser verification

### Missing product pieces
- no dashboard authentication yet
- no persisted dashboard configuration yet
- no persisted audit log yet
- no persistent alert history yet
- no full browser UI yet
- no remediation execution workflow yet
- no approval channel integration yet

## 8) Relevant test commands used so far
Useful checks when continuing work:
- `npm test`
- `TEST_DATABASE_URL=<postgres url> npm test`
- Linux container smoke for collector/backend ingestion

Example of the Linux smoke pattern used successfully:
- start backend with `METRICS_TOKEN` and `DATABASE_URL`
- wait for backend readiness on `127.0.0.1:8080`
- run collector for one cycle
- verify metrics written to PostgreSQL
- query `/hosts/<host-id>/health`

## 9) Guidance for the next agent
Do not restart from brainstorming; the product direction is already chosen.

What to do first:
- read `docs/phase-2/sprint-3-tasks.md`
- inspect current backend and web scaffolds
- implement the smallest secure access boundary for the engineer dashboard before exposing browser routes

What not to do yet:
- do not add multi-tenant support
- do not add traces/logs
- do not add automatic remediation
- do not add Grafana-style query builders
- do not expose collector credentials to the browser

## 10) Summary in one line
The platform already has a working Linux collector and authenticated metrics backend; the next phase is to build a secured, persisted dashboard and alert/audit experience for engineers.
