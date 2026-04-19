-- Structured, action-driven campaign timeline.
--
-- One row per atomic event (combat hit, location change, scene note, etc.).
-- Linked entity refs live in `timeline_event_refs` so the UI can render rich
-- entity chips and the EntityDrawer's "Recent activity" list can pull all
-- events touching a given NPC / location / item / etc.
--
-- The `scene_id` FK is added in migration 024 once the interaction_scenes
-- table exists; the column is created here so 022 stays self-contained.

CREATE TABLE campaign_timeline_events (
  id                 UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  campaign_id        UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  session_id         UUID REFERENCES sessions(id) ON DELETE SET NULL,
  scene_id           UUID,  -- FK added in migration 024 (interaction_scenes)
  category           VARCHAR(20) NOT NULL
                       CHECK (category IN ('combat', 'adventuring', 'interaction')),
  event_type         VARCHAR(50) NOT NULL
                       CHECK (event_type IN (
                         -- combat
                         'attack', 'damage', 'save', 'spell_cast',
                         'combatant_ko', 'combat_started', 'combat_ended',
                         'condition_applied', 'condition_removed',
                         -- adventuring
                         'location_set', 'location_left', 'detail_revealed',
                         'disposition_changed',
                         'npc_introduced', 'npc_updated',
                         'quest_introduced', 'quest_updated',
                         'faction_changed',
                         'loot_awarded', 'currency_awarded', 'item_awarded',
                         'item_used', 'hp_adjusted',
                         'short_rest', 'long_rest',
                         'inspiration_granted', 'inspiration_spent',
                         'dm_note',
                         -- interaction
                         'scene_started', 'scene_note', 'scene_ended'
                       )),
  actor_user_id      UUID REFERENCES users(id) ON DELETE SET NULL,
  actor_character_id UUID REFERENCES characters(id) ON DELETE SET NULL,
  actor_combatant_id UUID REFERENCES encounter_combatants(id) ON DELETE SET NULL,
  visibility         VARCHAR(10) NOT NULL DEFAULT 'public'
                       CHECK (visibility IN ('public', 'dm_only')),
  originated_via     VARCHAR(20) NOT NULL DEFAULT 'system'
                       CHECK (originated_via IN ('dm_direct', 'dm_ai_narrate', 'player_action', 'system')),
  summary            TEXT NOT NULL,
  event_data         JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_timeline_campaign_occurred
  ON campaign_timeline_events(campaign_id, occurred_at DESC);

CREATE INDEX idx_timeline_session_occurred
  ON campaign_timeline_events(session_id, occurred_at);

CREATE INDEX idx_timeline_scene
  ON campaign_timeline_events(scene_id)
  WHERE scene_id IS NOT NULL;

CREATE INDEX idx_timeline_category
  ON campaign_timeline_events(campaign_id, category);

CREATE INDEX idx_timeline_visibility
  ON campaign_timeline_events(campaign_id, visibility);


CREATE TABLE timeline_event_refs (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  event_id    UUID NOT NULL REFERENCES campaign_timeline_events(id) ON DELETE CASCADE,
  entity_type VARCHAR(30) NOT NULL
                CHECK (entity_type IN (
                  'npc', 'character', 'location', 'location_detail',
                  'enemy', 'combatant', 'item', 'spell',
                  'encounter', 'scene', 'faction', 'quest'
                )),
  entity_id   UUID,           -- nullable: label-only ref the AI couldn't resolve
  label       TEXT NOT NULL,  -- always present for fallback rendering
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_timeline_refs_event   ON timeline_event_refs(event_id);
CREATE INDEX idx_timeline_refs_entity  ON timeline_event_refs(entity_type, entity_id);
