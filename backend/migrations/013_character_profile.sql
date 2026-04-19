-- Richer D&D Beyond profile data: class/subclass features, racial traits,
-- feats, background feature, multiclass breakdown, proficiencies, personality.
--
-- `features` (existing column) remains the runtime "limited-use" tracker
-- (PATCH /resources). `traits` is the full descriptive catalog from DDB and
-- is what the advisor consults when a player asks about their subclass,
-- racial features, feats, etc.

ALTER TABLE characters
  ADD COLUMN IF NOT EXISTS traits        JSONB,  -- [{ source, name, description, level?, slug? }]
  ADD COLUMN IF NOT EXISTS proficiencies JSONB,  -- { skills: [..], savingThrows: [..], languages: [..], armor: [..], weapons: [..], tools: [..] }
  ADD COLUMN IF NOT EXISTS multiclass    JSONB,  -- [{ class, subclass, level }]
  ADD COLUMN IF NOT EXISTS personality   JSONB;  -- { alignment, personalityTraits, ideals, bonds, flaws }

-- Widen campaign_embeddings.source_id from UUID to TEXT so we can use
-- composite keys like `${characterId}:subclass-path-of-the-zealot-divine-fury`
-- for the new `character_trait` source type. Existing UUIDs are preserved.
ALTER TABLE campaign_embeddings
  ALTER COLUMN source_id TYPE TEXT USING source_id::text;
