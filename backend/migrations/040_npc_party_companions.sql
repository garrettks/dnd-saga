-- Promote NPCs into full character-sheet party companions without duplicating
-- character-sheet columns on the NPC record.

ALTER TABLE characters
  ADD COLUMN IF NOT EXISTS kind VARCHAR(16) NOT NULL DEFAULT 'pc',
  ADD COLUMN IF NOT EXISTS linked_npc_id UUID REFERENCES npcs(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS assigned_user_id UUID REFERENCES users(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'characters_kind_check'
       AND conrelid = 'characters'::regclass
  ) THEN
    ALTER TABLE characters
      ADD CONSTRAINT characters_kind_check CHECK (kind IN ('pc', 'companion'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_characters_linked_npc
  ON characters(linked_npc_id)
  WHERE linked_npc_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_characters_assigned_user
  ON characters(campaign_id, assigned_user_id)
  WHERE assigned_user_id IS NOT NULL;

ALTER TABLE npcs
  ADD COLUMN IF NOT EXISTS linked_character_id UUID REFERENCES characters(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_npcs_linked_character
  ON npcs(linked_character_id)
  WHERE linked_character_id IS NOT NULL;
