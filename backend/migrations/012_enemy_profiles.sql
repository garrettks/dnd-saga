-- Migration 012: enemy profile + perception reveal support

ALTER TABLE campaign_saved_enemies
  ADD COLUMN IF NOT EXISTS profile JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS perception_dc SMALLINT;

ALTER TABLE encounter_combatants
  ADD COLUMN IF NOT EXISTS profile JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS perception_dc SMALLINT,
  ADD COLUMN IF NOT EXISTS revealed_to_user_ids UUID[] NOT NULL DEFAULT '{}';
