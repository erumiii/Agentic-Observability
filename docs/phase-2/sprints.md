# Phase 2 Sprint Breakdown

Date: 2026-12-08

This breaks Phase 2 into small delivery sprints. Each sprint should end with something testable.

## Sprint 1 — Real storage foundation

### Outcome
Metrics and events are stored in PostgreSQL instead of memory.

### Tasks
- define PostgreSQL schema for metrics, alerts, approvals, and audit events
- replace in-memory metrics storage with DB-backed storage
- keep ingest and query APIs stable
- add tests for restart-safe persistence and time-range queries

### Done when
- metrics survive backend restart
- query API returns real stored data
- tests pass against the DB-backed path

## Sprint 2 — Real Linux collector

### Outcome
The collector runs on a Linux VM and reads actual host metrics.

### Tasks
- implement system CPU, memory, disk, network, and load readers
- add process/service health checks
- emit heartbeat
- package as a systemd service
- keep payload format compatible with backend ingest

### Done when
- the collector runs on a real Linux host
- metrics arrive periodically
- missing heartbeat is detectable in backend data

## Sprint 3 — Usable dashboard

### Outcome
Engineers can configure and use the dashboard without Grafana.

### Tasks
- host list and host detail pages
- metric picker and saved dashboard views
- chart panels for selected metrics
- alert queue and audit trail view
- keep the UI simple and readable

### Done when
- an engineer can build a dashboard view and reopen it later
- alerts and audit records are visible in the UI

## Sprint 4 — Hermes context and alerting improvements

### Outcome
Hermes can analyze incidents with enough context to make useful recommendations.

### Tasks
- include recent metric window in Hermes input
- attach host metadata and remediation history
- improve threshold and stale-heartbeat detection
- generate a short diagnosis and recommended action

### Done when
- Hermes recommendations are specific enough to guide approval
- alerts are triggered consistently on the defined conditions

## Sprint 5 — Approval workflow

### Outcome
Engineers can approve or reject remediation from one chat channel.

### Tasks
- pick one channel integration first
- send approval requests with incident context
- parse approve/reject responses
- store approval state and link it to the action request

### Done when
- no action can execute before approval
- approve/reject decisions are recorded

## Sprint 6 — Safe remediation executor

### Outcome
Hermes can only run approved whitelist actions.

### Tasks
- implement action whitelist
- execute safe remediation on the VM
- capture command result and failure state
- write audit records for every execution

### Done when
- only approved whitelist actions run
- every execution is auditable

## Sprint 7 — End-to-end incident flow

### Outcome
The full incident loop works from host metrics to remediation result.

### Tasks
- drive one incident from ingestion through approval and execution
- verify dashboard visibility for the incident
- confirm audit trail completeness
- run the demo flow repeatedly without manual repair

### Done when
- the loop works start to finish on one Linux VM
- the system can be demonstrated without Grafana
