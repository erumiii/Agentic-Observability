CREATE TABLE IF NOT EXISTS remediation_executions (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    approval_id BIGINT NOT NULL UNIQUE REFERENCES approval_requests(id) ON DELETE RESTRICT,
    host_id TEXT NOT NULL,
    action TEXT NOT NULL,
    target_service TEXT,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
    command_summary TEXT NOT NULL,
    stdout TEXT,
    stderr TEXT,
    exit_code INTEGER,
    error_message TEXT,
    requested_by TEXT NOT NULL,
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS remediation_executions_host_status_idx
    ON remediation_executions (host_id, status, created_at DESC, id DESC);
