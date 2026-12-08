# Observability Platform + Hermes

MVP: single Linux VM, metrics only, approval-gated Hermes remediation.

See `docs/decisions/` for the product and architecture decisions.
See `docs/superpowers/plans/2026-12-08-observability-platform-mvp.md` for the implementation plan.

## Sprint 1 metrics storage

Set `DATABASE_URL` to a PostgreSQL connection string, then apply `apps/backend/sql/schema.sql` to that database (for example, `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f apps/backend/sql/schema.sql`). The application uses the `pg` pool in `apps/backend/src/database.js`; `ingestMetric` persists samples and `queryMetrics(hostId, name, from, to)` returns samples for the half-open Unix-millisecond range `[from, to)`.

Run `npm test` for the unit tests. To include the real PostgreSQL schema, restart-boundary and filtered-query integration test, set `TEST_DATABASE_URL` to a disposable PostgreSQL database and run `npm test` again. The test creates and drops its own randomly named schema; the database user must have `CREATE` permission.

The current route functions are callable handlers, not an HTTP listener. The collector, dashboard, approval and remediation components remain scaffolds; no real incident execution is claimed.
