CREATE TABLE IF NOT EXISTS host_metadata (
    host_id TEXT PRIMARY KEY,
    hostname TEXT,
    service_name TEXT,
    environment TEXT NOT NULL DEFAULT 'production',
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS hermes_analyses (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    alert_id BIGINT REFERENCES alerts(id) ON DELETE CASCADE,
    host_id TEXT NOT NULL,
    alert_type TEXT NOT NULL,
    diagnosis TEXT NOT NULL,
    recommended_action TEXT,
    target_service TEXT,
    confidence TEXT NOT NULL CHECK (confidence IN ('low', 'medium', 'high')),
    context_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS hermes_analyses_host_created_idx ON hermes_analyses (host_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS hermes_analyses_alert_created_idx ON hermes_analyses (alert_id, created_at DESC);
