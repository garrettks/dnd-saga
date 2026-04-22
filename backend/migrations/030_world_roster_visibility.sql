-- NPCs and locations default to DM-only until promoted to the world/timeline roster.
-- Party NPCs are always visible to players once marked as traveling with the party.

ALTER TABLE npcs
  ADD COLUMN IF NOT EXISTS show_in_world_roster BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS travels_with_party BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE locations
  ADD COLUMN IF NOT EXISTS show_in_world_roster BOOLEAN NOT NULL DEFAULT FALSE;

-- Preserve existing campaigns: everything already visible stays visible.
UPDATE npcs SET show_in_world_roster = TRUE WHERE show_in_world_roster = FALSE;
UPDATE locations SET show_in_world_roster = TRUE WHERE show_in_world_roster = FALSE;
