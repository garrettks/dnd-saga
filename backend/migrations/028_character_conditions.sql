-- Persistent out-of-combat conditions for player characters.
-- Combat-scoped conditions continue to live in combatant_conditions.

CREATE TABLE IF NOT EXISTS character_conditions (
  id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  character_id        UUID NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  condition           TEXT NOT NULL,
  source              TEXT,
  notes               TEXT,
  expires_at          TIMESTAMPTZ,
  applied_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  applied_by_user_id  UUID REFERENCES users(id) ON DELETE SET NULL,
  applied_via_event_id UUID REFERENCES campaign_timeline_events(id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_character_conditions_unique_active
  ON character_conditions(character_id, condition)
  WHERE expires_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_character_conditions_character
  ON character_conditions(character_id);
