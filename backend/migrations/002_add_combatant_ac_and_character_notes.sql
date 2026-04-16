-- Migration 002: combat stats gap fills for Phase 0
-- Adds AC, damage resistance/immunity/vulnerability to encounter combatants
-- Adds personal notes field to characters

-- AC is required for attack resolution (FR-89) and enemy roster (FR-88)
ALTER TABLE encounter_combatants
  ADD COLUMN IF NOT EXISTS ac SMALLINT,
  ADD COLUMN IF NOT EXISTS damage_resistances  TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS damage_immunities   TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS damage_vulnerabilities TEXT[] NOT NULL DEFAULT '{}';

-- Personal notes for characters (Phase 6 personal inventory view)
ALTER TABLE characters
  ADD COLUMN IF NOT EXISTS notes TEXT;
