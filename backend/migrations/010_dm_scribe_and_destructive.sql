-- DM scribe persistence + destructive confirmation workflow support

CREATE TABLE IF NOT EXISTS dm_scribe_entries (
  id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  campaign_id  UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  session_id   UUID REFERENCES sessions(id) ON DELETE SET NULL,
  submitted_by UUID NOT NULL REFERENCES users(id),
  raw_text     TEXT NOT NULL,
  parsed_json  JSONB,
  status       VARCHAR(30) NOT NULL DEFAULT 'processing',
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_dm_scribe_campaign_submitted
  ON dm_scribe_entries(campaign_id, submitted_at DESC);

CREATE TABLE IF NOT EXISTS dm_timeline_events (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  campaign_id     UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  session_id      UUID REFERENCES sessions(id) ON DELETE SET NULL,
  scribe_entry_id UUID REFERENCES dm_scribe_entries(id) ON DELETE SET NULL,
  event_type      VARCHAR(50) NOT NULL,
  event_data      JSONB NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_dm_timeline_campaign_created
  ON dm_timeline_events(campaign_id, created_at DESC);

CREATE TABLE IF NOT EXISTS scribe_destructive_confirmations (
  id                 UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  scribe_entry_id    UUID NOT NULL UNIQUE REFERENCES scribe_entries(id) ON DELETE CASCADE,
  campaign_id        UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  requested_by       UUID NOT NULL REFERENCES users(id),
  action             TEXT NOT NULL,
  target_description TEXT NOT NULL,
  target_id          TEXT NOT NULL,
  status             VARCHAR(20) NOT NULL DEFAULT 'pending',
  expires_at         TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '60 seconds'),
  resolved_at        TIMESTAMPTZ,
  resolved_by        UUID REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_scribe_destructive_campaign_status
  ON scribe_destructive_confirmations(campaign_id, status);
