# Phase 2 Roadmap

Date: 2026-12-08

Phase 2 turns the MVP scaffold into a real observability product for a single Linux VM.

## Goal
Make the system production-real enough to use on one host:
- metrics persist in PostgreSQL
- collector reads actual host state
- dashboard is usable for engineers
- Hermes sees enough context to recommend safe remediation
- approval and audit remain mandatory

## Scope
In scope:
- PostgreSQL-backed metrics and event storage
- real Linux collector
- engineer dashboard with saved metric views
- approval workflow over one chat channel
- whitelist-only remediation executor
- audit trail for all actions

Out of scope:
- logs correlation
- traces
- multi-tenant controls
- auto-remediation without approval
- advanced policy engine

## Milestones

### Milestone 1 — Persistent data path
Replace the in-memory store with PostgreSQL so metrics survive restart and can be queried by host, metric, and time range.

### Milestone 2 — Real collector
Run the agent on Linux as a service and collect CPU, memory, disk, network, load, process/service health, and heartbeat.

### Milestone 3 — Usable dashboard
Let engineers pick which metrics to see, save views, inspect alerts, and read audit history.

### Milestone 4 — Hermes context upgrade
Give Hermes enough context to analyze incidents from metrics, alert history, host metadata, and prior remediation results.

### Milestone 5 — Approval workflow
Send remediation requests to one chat channel and require human approval before any action runs.

### Milestone 6 — Safe remediation
Execute only whitelist actions and record the outcome.

### Milestone 7 — End-to-end incident demo
Prove the full loop: metric spike, alert, Hermes analysis, approval, remediation, audit trail, and dashboard visibility.

## Exit Criteria
Phase 2 is done when:
- one VM can send real metrics to the backend
- data is persisted and queryable
- the dashboard is usable without Grafana
- Hermes can request approval and execute safe actions
- the full incident loop can be demonstrated end to end
