-- SRD embeddings table for the AI Rules Assistant.
-- Populated once by scripts/seed-srd.ts; re-run is safe (upsert).
-- Requires pgvector extension (enabled in 001_initial_schema.sql via pgvector image).

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS srd_embeddings (
  id           UUID        PRIMARY KEY DEFAULT uuid_generate_v4(),
  entity_type  VARCHAR(50) NOT NULL,
  slug         VARCHAR(255) NOT NULL,
  name         VARCHAR(255) NOT NULL,
  content      TEXT        NOT NULL,
  embedding    vector(1024),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (entity_type, slug)
);

CREATE INDEX IF NOT EXISTS srd_embeddings_vector_idx
  ON srd_embeddings USING ivfflat (embedding vector_cosine_ops)
  WITH (lists = 100);
