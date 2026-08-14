-- Repair databases where 041_character_combat_rules.sql was recorded before
-- combat sync metadata columns were added to weapon/profile tables.

ALTER TABLE character_weapons
  ADD COLUMN IF NOT EXISTS source VARCHAR(20) NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS source_ref TEXT,
  ADD COLUMN IF NOT EXISTS source_synced_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS source_data JSONB,
  ADD COLUMN IF NOT EXISTS is_customized BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE character_attack_profiles
  ADD COLUMN IF NOT EXISTS source VARCHAR(20) NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS source_ref TEXT,
  ADD COLUMN IF NOT EXISTS source_synced_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS source_data JSONB,
  ADD COLUMN IF NOT EXISTS is_customized BOOLEAN NOT NULL DEFAULT FALSE;

CREATE UNIQUE INDEX IF NOT EXISTS character_weapons_source_ref_idx
  ON character_weapons (character_id, campaign_id, source, source_ref)
  WHERE source_ref IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS character_attack_profiles_source_ref_idx
  ON character_attack_profiles (character_id, campaign_id, source, source_ref)
  WHERE source_ref IS NOT NULL;
