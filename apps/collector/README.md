# Linux VM collector

Runs on Linux with Node.js 24+, `/proc/stat`, `/proc/meminfo`, `/proc/net/dev`, GNU `df` and systemd (only when `SERVICE_NAME` is configured). Reads `/proc` and root-filesystem usage as an unprivileged user; it never needs root or shell command execution. Network byte counters are cumulative since boot, excluding `lo`. CPU is sampled over 250 ms once per cycle. Disk is the `/` filesystem. Each cycle emits CPU, memory, disk, network, load, and heartbeat samples at one timestamp; the optional `service.active` sample is 1 or 0 for the configured systemd unit.

The collector sends each sample from a cycle to `POST /metrics/ingest` using the existing single-sample contract. On delivery failure it exits; systemd restarts it on failure. There is no offline buffer: samples during an outage are lost. The backend exposes `GET /hosts/<host-id>/health` (same Bearer token as ingest): it returns `healthy` when a heartbeat was stored in the last 30 seconds, otherwise `stale`. Clients must query this endpoint; no background alert scheduler exists yet.

## Local run on the Linux VM

Set `DATABASE_URL` and `METRICS_TOKEN` for the backend, apply `apps/backend/sql/schema.sql` using `psql` once, and run `node apps/backend/src/main.js` (loopback port 8080 by default). Use the same nonempty `METRICS_TOKEN` in both processes. Set `BACKEND_URL=http://127.0.0.1:8080` and optionally `HOST_ID` and `SERVICE_NAME=nginx.service`, then run `node apps/collector/src/main.js`. By default the collector uses the machine hostname and runs every 15 seconds. The backend binds loopback; do not expose HTTP outside the VM without TLS and access controls.

## One-line installer (recommended)

On any Linux host with Node.js 20+ (and no repo clone required), install and start the `systemd` collector service directly from your running observability backend:

```bash
curl -fsSL https://<domain>/collector/install.sh | sudo BACKEND_URL=https://<domain> METRICS_TOKEN=<same secret as backend> bash
```

Or from a local checkout:

```bash
sudo BACKEND_URL=http://127.0.0.1:8080 METRICS_TOKEN=<same secret as backend> bash scripts/install-collector.sh
```

Optional environment variables: `HOST_ID`, `SERVICE_NAME`, `ENABLE_REMEDIATION`, `REMEDIATION_MAP_PATH`, `INSECURE_TLS=true` (dev self-signed TLS only). Use `--uninstall` or `--purge` to remove.

## systemd installation

Copy this repository to `/opt/agentic-observability`, create an unprivileged `observability` user with read access to that directory, and install Node.js 24+ at `/usr/bin/node`. Put environment lines `BACKEND_URL=http://127.0.0.1:8080`, `METRICS_TOKEN=<same secret as backend>`, and optionally `HOST_ID=<vm-name>` and `SERVICE_NAME=<unit.service>` in `/etc/agentic-observability/collector.env`. Make the file root-owned and mode `0600`. Install `apps/collector/observability-collector.service` under `/etc/systemd/system/` and run `systemctl daemon-reload && systemctl enable --now observability-collector`. Inspect `journalctl -u observability-collector -f` for errors, and use `systemctl restart observability-collector` after changes.

`SERVICE_NAME` checks an existing unit with `systemctl is-active --quiet`; the collector does not restart it. Use an explicit unit name. It requires permission to query systemd. Without `SERVICE_NAME`, no service-health metric is sent.

## Whitelisted remediation execution (optional)

Set `ENABLE_REMEDIATION=true` to poll `GET /remediations/pending` and execute human-approved whitelisted actions (`restart_service`, `scale_service`, `clear_queue`, `toggle_mode`) via `execFile` without a shell. By default each action maps to `systemctl`; optionally set `REMEDIATION_MAP_PATH` to a root-owned read-only JSON file mapping `{ "<serviceName>": { "<action>": { "bin": "systemctl|service|redis-cli|nginx|supervisorctl|docker", "args": ["..."] } } }`. Shell binaries and unsafe arguments are rejected at startup.
