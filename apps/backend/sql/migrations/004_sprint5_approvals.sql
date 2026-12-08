CREATE TABLE IF NOT EXISTS approval_requests (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    analysis_id BIGINT REFERENCES hermes_analyses(id) ON DELETE SET NULL,
    alert_id BIGINT REFERENCES alerts(id) ON DELETE SET NULL,
    host_id TEXT NOT NULL,
    action TEXT NOT NULL,
    target_service TEXT,
    diagnosis TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
    channel TEXT NOT NULL DEFAULT 'telegram',
    channel_message_id TEXT,
    requested_by TEXT NOT NULL,
    decided_by TEXT,
    decision_note TEXT,
    requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    decided_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS approval_requests_status_idx ON approval_requests (status, requested_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS approval_requests_host_idx ON approval_requests (host_id, requested_at DESC, id DESC);
