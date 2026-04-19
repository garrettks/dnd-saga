-- Per-campaign vector embeddings for narrative content.
-- Populated by services/campaignEmbeddings.ts (upsert on write, delete on delete)
-- and queried by buildCampaignContext when a question is provided.
--
-- visibility = 'player' rows are returned to both players and DM.
-- visibility = 'dm'     rows are returned only to DM-context queries.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS campaign_embeddings (
  id          UUID        PRIMARY KEY DEFAULT uuid_generate_v4(),
  campaign_id UUID        NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  source_type VARCHAR(40) NOT NULL,  -- 'scribe_entry' | 'dm_scribe_entry' | 'npc' | 'location' | 'quest' | 'session_summary' | 'faction'
  source_id   UUID        NOT NULL,
  visibility  VARCHAR(10) NOT NULL CHECK (visibility IN ('player', 'dm')),
  label       TEXT        NOT NULL,  -- short human label for UI / provenance
  content     TEXT        NOT NULL,
  embedding   vector(1024) NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (source_type, source_id)
);

CREATE INDEX IF NOT EXISTS idx_campaign_embeddings_campaign
  ON campaign_embeddings(campaign_id);

CREATE INDEX IF NOT EXISTS idx_campaign_embeddings_visibility
  ON campaign_embeddings(campaign_id, visibility);

CREATE INDEX IF NOT EXISTS campaign_embeddings_vector_idx
  ON campaign_embeddings USING ivfflat (embedding vector_cosine_ops)
  WITH (lists = 50);
