# Phase 2 — Sprint 2 Implementation Task List

Date: 2026-12-08

Sprint 2 replaces the collector stub with a real Linux VM agent that reads host state and ships metrics periodically.

## Sprint 2 Goal
- the collector runs as a Linux service
- the collector reads actual host CPU, memory, disk, network, load, process/service health, and heartbeat
- payloads stay compatible with the Sprint 1 backend contract
- missing heartbeat becomes visible to the backend as stale data

## Task 1 — Build the real host metric reader

### Deliverable
Implement the code that reads Linux host metrics.

### Tasks
- read CPU utilization from the host
- read memory usage and total memory
- read disk usage and total disk
- read load average
- read basic network counters
- emit a heartbeat sample every collection cycle

### Acceptance
- the collector can assemble a complete metric batch from the host
- the batch follows the existing metric payload shape
- the reader does not depend on AI logic

## Task 2 — Add process/service health checks

### Deliverable
Expose whether the important service/process is up.

### Tasks
- inspect one target service or process
- turn health into a metric sample or health record
- include it in the same collection cycle as the other metrics

### Acceptance
- service/process health is collected together with host metrics
- missing service health can be observed by the backend later

## Task 3 — Keep collector payload compatibility

### Deliverable
Keep the collector output compatible with Sprint 1 ingest.

### Tasks
- keep the payload field names the backend already expects
- keep timestamps in Unix milliseconds
- keep units stable
- keep one batch per collection cycle

### Acceptance
- existing ingest validation still accepts the collector payload
- no backend contract change is required for Sprint 2

## Task 4 — Package as a Linux service

### Deliverable
Run the collector as a systemd service.

### Tasks
- create a service unit file
- define a clear start command
- document install and restart steps

### Acceptance
- the collector can be started and restarted with systemd
- the service restarts cleanly on failure

## Task 5 — Add collector integration coverage

### Deliverable
Prove the collector emits host data in the expected shape.

### Tasks
- write a test for the batch shape
- write a test for heartbeat emission
- write a test for one service/process health sample

### Acceptance
- tests fail before the real collector exists
- tests pass after the real collector reader is implemented

## Task 6 — Document the Linux host prerequisites

### Deliverable
Document what the collector needs on the host.

### Tasks
- note Linux-only assumptions
- note any required permissions for reading host metrics
- note how to run the service locally for testing

### Acceptance
- the repo explains what the collector depends on
- a new contributor can run the collector on a Linux VM without guessing
