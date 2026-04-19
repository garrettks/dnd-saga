-- Allow NPCs to carry an optional stat block so they can be promoted to
-- combatants without duplicating DM data entry.
--
-- * stat_block_source:
--     'srd'         – monster slug from the SRD is the source of truth
--     'saved_enemy' – links to campaign_saved_enemies.id for a full template
--     NULL          – NPC has no combat stats
-- * stat_block_ref:
--     slug (for 'srd') or saved-enemy UUID (for 'saved_enemy')
-- * stat_block_profile:
--     Cached JSON stat block (hp, ac, attacks, etc.) so combat doesn't need
--     to round-trip to the SRD every turn. Mirrors the `profile` column on
--     campaign_saved_enemies / encounter_combatants.

ALTER TABLE npcs
  ADD COLUMN IF NOT EXISTS stat_block_source VARCHAR(16)
    CHECK (stat_block_source IN ('srd', 'saved_enemy'));

ALTER TABLE npcs
  ADD COLUMN IF NOT EXISTS stat_block_ref   TEXT;

ALTER TABLE npcs
  ADD COLUMN IF NOT EXISTS stat_block_profile JSONB;
