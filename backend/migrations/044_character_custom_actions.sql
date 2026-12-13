-- DM-authored custom actions on a character's profile (bonus actions by
-- default): attacks, spells, heals, save effects, or anything else. Kept
-- separate from DDB-derived character JSON so syncs never overwrite them.

CREATE TABLE character_custom_actions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  character_id    UUID NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  campaign_id     UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  name            VARCHAR(100) NOT NULL,
  description     TEXT,
  action_slot     VARCHAR(20) NOT NULL DEFAULT 'bonus_action'
                    CHECK (action_slot IN ('action', 'bonus_action')),
  -- How the action resolves at the table.
  effect          VARCHAR(20) NOT NULL
                    CHECK (effect IN ('attack', 'save', 'heal', 'utility')),
  -- attack / save damage
  attack_bonus    INT,
  damage          VARCHAR(50),        -- dice expression shown as a roll hint, e.g. 1d6+3
  damage_type     VARCHAR(30),
  save_ability    VARCHAR(3) CHECK (save_ability IN ('str', 'dex', 'con', 'int', 'wis', 'cha')),
  save_dc         INT,
  half_on_save    BOOLEAN NOT NULL DEFAULT TRUE,
  -- heal
  healing         VARCHAR(50),        -- dice expression, e.g. 1d4+3
  self_only       BOOLEAN NOT NULL DEFAULT FALSE,
  -- spell: set spell_name to make this a spell cast (burns a slot when level > 0)
  spell_name      VARCHAR(100),
  spell_level     SMALLINT CHECK (spell_level BETWEEN 0 AND 9),
  concentration   BOOLEAN NOT NULL DEFAULT FALSE,
  -- limited uses (NULL uses_max = unlimited)
  uses_max        SMALLINT CHECK (uses_max > 0),
  uses_remaining  SMALLINT CHECK (uses_remaining >= 0),
  recharge        VARCHAR(10) CHECK (recharge IN ('short', 'long')),
  display_order   INT NOT NULL DEFAULT 0,
  created_by      UUID,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX character_custom_actions_character_campaign_idx
  ON character_custom_actions (character_id, campaign_id, display_order, created_at);

-- Timeline: add custom_action, plus feature_activated / feature_deactivated (already emitted by the
-- feature routes but missing from the allow-list, which made those
-- routes fail after the feature change had already been saved).
ALTER TABLE campaign_timeline_events
  DROP CONSTRAINT IF EXISTS campaign_timeline_events_event_type_check;

ALTER TABLE campaign_timeline_events
  ADD CONSTRAINT campaign_timeline_events_event_type_check
  CHECK (event_type IN (
    -- combat
    'attack', 'damage', 'save', 'spell_cast',
    'combatant_ko', 'combat_started', 'combat_ended',
    'condition_applied', 'condition_removed',
    'turn_advanced', 'opportunity_attack',
    'transient_effect_applied', 'transient_effect_removed', 'ac_revealed',
    'feature_activated', 'feature_deactivated', 'custom_action',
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
    'scene_started', 'scene_note', 'scene_ended',
    -- player chronicle
    'player_note'
  ));
