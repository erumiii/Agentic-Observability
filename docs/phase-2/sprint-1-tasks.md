# Phase 2 — Sprint 1 Implementation Task List

Date: 2026-12-08

Sprint 1 converts the telemetry backend from in-memory storage to PostgreSQL-backed persistence.

## Sprint 1 Goal
- metrics persist across backend restarts
- ingest and query APIs keep the same behavior
- storage is queryable by host, metric name, and time range
- alerts and audit-related records can be stored in the same database later

## Task 1 — Define PostgreSQL schema

### Deliverable
Create the tables needed for persistent metrics storage.

### Tasks
- add a SQL schema file for metrics storage
- define a metrics table with:
  - id
  - host_id
  - metric_name
  - value
  - unit
  - timestamp
- add indexes for host_id + metric_name + timestamp
- keep the schema readable and boring

### Acceptance
- schema file exists
- metrics table can store and query historical samples
- no in-memory-only assumptions remain in the schema

## Task 2 — Replace in-memory storage with DB-backed storage

### Deliverable
Move `ingestMetric` and the metrics query path to PostgreSQL.

### Tasks
- create a database access module for metrics
- update ingest to insert rows into PostgreSQL
- update query logic to return rows by host, metric, and time range
- keep function names and return shape stable for the caller side

### Acceptance
- `ingestMetric` no longer stores metrics only in process memory
- query code returns persisted rows from PostgreSQL
- tests cover one insert and one query path

## Task 3 — Preserve API compatibility

### Deliverable
Keep the backend ingest route behavior stable while the storage engine changes.

### Tasks
- keep `POST /metrics/ingest` request shape unchanged
- keep the success response shape unchanged
- validate payload fields before insert
- make storage errors return a clean failure response

### Acceptance
- current callers do not need to change their request format
- success response still returns the inserted id
- bad payloads fail cleanly

## Task 4 — Add restart-safe persistence test

### Deliverable
Prove that metrics survive a process restart.

### Tasks
- write a test that inserts a metric
- re-open or re-initialize the storage layer
- query the metric back after the restart boundary
- verify the stored row still exists

### Acceptance
- the test fails before PostgreSQL-backed persistence exists
- the test passes after the DB-backed storage is implemented

## Task 5 — Add time-range query test

### Deliverable
Prove the API can retrieve metrics by time window.

### Tasks
- write a test that inserts multiple samples for one host
- query a bounded time range
- verify only matching rows return

### Acceptance
- query respects host + metric + timestamp filters
- no unrelated rows leak into the result set

## Task 6 — Update docs for the storage switch

### Deliverable
Document the persistence choice so later work uses the same contract.

### Tasks
- update the backend README or decision notes if a storage contract changes
- record the PostgreSQL assumption for future tasks

### Acceptance
- the repo explains that Sprint 1 uses PostgreSQL-backed persistence
- later sprint tasks can rely on the same storage contract
