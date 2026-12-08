# Observability Platform + Hermes MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a greenfield observability platform for a single Linux VM with metrics ingest, dashboarding, alerting, approval-gated Hermes remediation, and full auditability.

**Architecture:** Start with a lightweight collector on the Linux VM, a backend API that ingests and stores metrics, and a web UI that lets engineers compose dashboards from available metrics. Keep Hermes centralized in the backend so it can analyze alerts with full data access while remediation stays whitelist-only and approval-gated. Use PostgreSQL for storage and keep the first channel integration narrow so the MVP stays shippable.

**Tech Stack:** Greenfield web app; backend API; PostgreSQL; metrics collector service; web dashboard; approval workflow integration; audit log persistence.

**Spec:** `docs/decisions/2026-12-08-observability-platform-decisions.md`

## Global Constraints

- Target platform for MVP: **1 Linux VM / single server**.
- MVP scope is **metrics only**; no logs, traces, or multi-tenant controls.
- **Collector agent is not AI**; Hermes stays centralized in the platform.
- Hermes may inspect **all raw metrics** in the backend.
- Engineer dashboards only show the metrics the engineer chose to pin.
- Remediation is **semi-automatic** and **requires human approval**.
- Hermes must **not** run free-form commands.
- Allowed remediation actions are whitelist-only: restart service, scale service, clear cache/queue, disable/enable mode.
- Every AI decision, approval, and remediation action must be written to audit trail.
- Primary storage for MVP is **PostgreSQL**.

## Review Focus

- Missing metrics heartbeat from the collector: engineer should see host as stale/offline, not “healthy”.
- Very high CPU or memory sustained over time: alert should fire once the condition persists, not on a single noisy sample.
- Disk near full: UI should expose the host as at-risk before the disk is actually exhausted.
- Duplicate remediation request for the same incident: the system should not queue the same action twice.
- Approval rejected by engineer: Hermes should stop and record rejection without executing the action.

---

### Task 1: Repository scaffold and decision traceability

**Files:**
- Create: `package.json`
- Create: `README.md`
- Create: `docs/decisions/README.md`
- Modify: `docs/decisions/2026-12-08-observability-platform-decisions.md`
- Modify: `docs/decisions/2026-12-08-observability-platform-architecture.md`

**Interfaces:**
- Consumes: decision log and architecture doc already written.
- Produces: top-level project scaffold, a documented decision directory, and stable entry points for later code tasks.

- [ ] **Step 1: Create the minimal project scaffold**

```json
{
  "name": "observability-platform-hermes",
  "private": true,
  "version": "0.1.0",
  "scripts": {
    "check": "echo \"no code yet\""
  }
}
```

- [ ] **Step 2: Add a short README that points to the decision directory and states the MVP boundaries**

```md
# Observability Platform + Hermes

MVP: single Linux VM, metrics only, approval-gated Hermes remediation.

See `docs/decisions/` for the product and architecture decisions.
```

- [ ] **Step 3: Ensure the decision directory stays the source of truth**

Update `docs/decisions/README.md` so new contributors know which file contains product decisions and which file contains the architecture diagram.

- [ ] **Step 4: Run the repository check script**

Run: `npm run check`
Expected: success.

---

### Task 2: Metrics collector agent for the Linux VM

**Files:**
- Create: `apps/collector/package.json`
- Create: `apps/collector/src/collector.ts`
- Create: `apps/collector/src/host-metrics.ts`
- Create: `apps/collector/src/protocol.ts`
- Create: `apps/collector/test/collector.test.ts`

**Interfaces:**
- Consumes: backend ingest contract defined in Task 3.
- Produces: a lightweight collector that reads host metrics, formats payloads, and sends them to the backend.

- [ ] **Step 1: Write the failing test for metric payload shape**

```ts
import { describe, it, expect } from "vitest";
import { buildMetricPayload } from "../src/protocol";

describe("buildMetricPayload", () => {
  it("includes host id, metric name, value, unit, and timestamp", () => {
    const payload = buildMetricPayload({
      hostId: "vm-1",
      name: "cpu.utilization",
      value: 81.2,
      unit: "percent",
      timestamp: 1710000000000,
    });

    expect(payload).toEqual({
      hostId: "vm-1",
      name: "cpu.utilization",
      value: 81.2,
      unit: "percent",
      timestamp: 1710000000000,
    });
  });
});
```

- [ ] **Step 2: Run the test and confirm it fails before implementation**

Run: `npm test -- --run apps/collector/test/collector.test.ts`
Expected: failure because the module does not exist yet.

- [ ] **Step 3: Implement the minimal collector protocol and host metric reader**

Keep the collector small: read local host metrics, normalize them into the payload shape above, and do not embed any AI logic.

- [ ] **Step 4: Run the collector test again**

Run: `npm test -- --run apps/collector/test/collector.test.ts`
Expected: pass.

- [ ] **Step 5: Commit the collector slice**

```bash
git add apps/collector
git commit -m "feat: add metrics collector scaffold"
```

---

### Task 3: Telemetry API and PostgreSQL persistence

**Files:**
- Create: `apps/backend/package.json`
- Create: `apps/backend/src/server.ts`
- Create: `apps/backend/src/metrics-route.ts`
- Create: `apps/backend/src/storage.ts`
- Create: `apps/backend/sql/schema.sql`
- Create: `apps/backend/test/metrics-ingest.test.ts`

**Interfaces:**
- Consumes: collector payload from Task 2.
- Produces: `POST /metrics/ingest`, metrics persistence, and query endpoints used by the dashboard and Hermes.

- [ ] **Step 1: Write the failing ingest contract test**

```ts
import { describe, it, expect } from "vitest";
import { ingestMetric } from "../src/storage";

describe("ingestMetric", () => {
  it("stores one metric sample and returns an id", async () => {
    const id = await ingestMetric({
      hostId: "vm-1",
      name: "memory.used",
      value: 2048,
      unit: "mb",
      timestamp: 1710000000000,
    });

    expect(typeof id).toBe("string");
    expect(id.length).toBeGreaterThan(0);
  });
});
```

- [ ] **Step 2: Implement the schema and storage layer**

Create a simple metrics table keyed by host, metric name, and timestamp. Keep the schema boring and queryable.

- [ ] **Step 3: Expose the ingest route**

`POST /metrics/ingest` should validate payloads and store them.

- [ ] **Step 4: Add a basic query route**

Expose a time-range query that returns samples for a host and metric name.

- [ ] **Step 5: Run the backend test**

Run: `npm test -- --run apps/backend/test/metrics-ingest.test.ts`
Expected: pass.

---

### Task 4: Detection engine and alerting rules

**Files:**
- Create: `apps/backend/src/detection.ts`
- Create: `apps/backend/test/detection.test.ts`

**Interfaces:**
- Consumes: persisted metrics from Task 3.
- Produces: alert records that Hermes and the dashboard can read.

- [ ] **Step 1: Write the failing alert rule tests**

```ts
import { describe, it, expect } from "vitest";
import { detectAlerts } from "../src/detection";

describe("detectAlerts", () => {
  it("flags sustained CPU pressure", () => {
    const alerts = detectAlerts([
      { name: "cpu.utilization", value: 91, timestamp: 1 },
      { name: "cpu.utilization", value: 93, timestamp: 2 },
      { name: "cpu.utilization", value: 95, timestamp: 3 },
    ]);

    expect(alerts).toContainEqual(expect.objectContaining({ type: "cpu_high" }));
  });

  it("flags a stale heartbeat", () => {
    const alerts = detectAlerts([]);
    expect(alerts).toContainEqual(expect.objectContaining({ type: "missing_heartbeat" }));
  });
});
```

- [ ] **Step 2: Implement the minimal rule set**

Start with heartbeat stale, disk near full, CPU sustained high, and memory pressure.

- [ ] **Step 3: Run the detection tests**

Run: `npm test -- --run apps/backend/test/detection.test.ts`
Expected: pass.

---

### Task 5: Hermes analysis, approval workflow, and audit trail

**Files:**
- Create: `apps/backend/src/hermes.ts`
- Create: `apps/backend/src/approval.ts`
- Create: `apps/backend/src/audit-log.ts`
- Create: `apps/backend/test/hermes.test.ts`

**Interfaces:**
- Consumes: alerts and metrics from Task 3 and Task 4.
- Produces: remediation proposals, approval requests, approval handling, and immutable audit records.

- [ ] **Step 1: Write the failing Hermes test for whitelist-only actions**

```ts
import { describe, it, expect } from "vitest";
import { proposeRemediation } from "../src/hermes";

describe("proposeRemediation", () => {
  it("never proposes a command outside the whitelist", () => {
    const proposal = proposeRemediation({ type: "cpu_high" });
    expect(["restart_service", "scale_service", "clear_queue", "toggle_mode"]).toContain(proposal.action);
  });
});
```

- [ ] **Step 2: Implement approval state transitions**

Approval can be `pending`, `approved`, or `rejected`. Rejected actions must not execute.

- [ ] **Step 3: Persist every AI and approval event to the audit log**

Record who approved, what action was approved, and whether the action succeeded.

- [ ] **Step 4: Run the Hermes tests**

Run: `npm test -- --run apps/backend/test/hermes.test.ts`
Expected: pass.

---

### Task 6: Dashboard web app with pinned metrics and alert views

**Files:**
- Create: `apps/web/package.json`
- Create: `apps/web/src/dashboard.tsx`
- Create: `apps/web/src/metric-picker.tsx`
- Create: `apps/web/src/alert-list.tsx`
- Create: `apps/web/test/dashboard.test.tsx`

**Interfaces:**
- Consumes: query endpoints from Task 3 and alert data from Task 4.
- Produces: engineer-facing dashboard pages, metric selection, and approval entry points.

- [ ] **Step 1: Write the failing UI test for metric selection persistence**

```tsx
import { render, screen } from "@testing-library/react";
import { MetricPicker } from "../src/metric-picker";

test("shows selected metrics as checked", () => {
  render(<MetricPicker metrics={[
    { name: "cpu.utilization", selected: true },
    { name: "memory.used", selected: false },
  ]} />);

  expect(screen.getByLabelText("cpu.utilization")).toBeChecked();
  expect(screen.getByLabelText("memory.used")).not.toBeChecked();
});
```

- [ ] **Step 2: Implement the dashboard UI skeleton**

Include host status, metric charts, alert queue, approval queue, and audit trail entry points.

- [ ] **Step 3: Wire the dashboard to stored metrics and alerts**

The engineer can pin metrics per view, but the backend data stays broader than the selected view.

- [ ] **Step 4: Run the dashboard test**

Run: `npm test -- --run apps/web/test/dashboard.test.tsx`
Expected: pass.

---

### Task 7: End-to-end smoke path for one VM incident

**Files:**
- Create: `tests/e2e/smoke-incident.test.ts`

**Interfaces:**
- Consumes: collector, backend, detection, Hermes, approval, and audit trail from Tasks 2–6.
- Produces: a single smoke test proving a host incident can be detected, approved, remediated, and logged end to end.

- [ ] **Step 1: Write the failing end-to-end smoke test**

```ts
import { describe, it, expect } from "vitest";

describe("incident smoke flow", () => {
  it("detects an alert, requests approval, and records remediation", async () => {
    const result = await runSmokeIncident();
    expect(result.alertRaised).toBe(true);
    expect(result.approvalRequested).toBe(true);
    expect(result.remediationExecuted).toBe(true);
    expect(result.auditRecorded).toBe(true);
  });
});
```

- [ ] **Step 2: Implement the smoke harness on top of the actual services**

Use the real task interfaces, not mocks that bypass the approval and audit path.

- [ ] **Step 3: Run the smoke test**

Run: `npm test -- --run tests/e2e/smoke-incident.test.ts`
Expected: pass.

---

### Task 8: Documentation cleanup and final traceability pass

**Files:**
- Modify: `README.md`
- Modify: `docs/decisions/README.md`

**Interfaces:**
- Consumes: all tasks above.
- Produces: a clean project entry point and visible trace from decisions to implementation.

- [ ] **Step 1: Update the README with the final architecture summary and local run instructions**

- [ ] **Step 2: Verify the decision directory still points to the right documents**

- [ ] **Step 3: Run the final repo check**

Run: `npm run check`
Expected: pass.

- [ ] **Step 4: Commit the completed branch**

```bash
git add .
git commit -m "feat: implement observability platform MVP"
```
