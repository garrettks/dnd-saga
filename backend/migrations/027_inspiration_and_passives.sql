-- Inspiration boolean + optional passive-score overrides on characters,
-- plus the deferred FK from location_details.quest_id -> quests(id).

ALTER TABLE characters
  ADD COLUMN IF NOT EXISTS inspiration BOOLEAN NOT NULL DEFAULT FALSE;

-- Optional manual overrides for passive perception/investigation/insight,
-- e.g. { "perception": 16 } when the character has Observant. When null
-- or absent, the server computes 10 + skill_modifier from existing
-- character derived stats (migration 014).
ALTER TABLE characters
  ADD COLUMN IF NOT EXISTS passive_overrides JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE location_details
  ADD CONSTRAINT location_details_quest_id_fkey
  FOREIGN KEY (quest_id) REFERENCES quests(id) ON DELETE SET NULL;
