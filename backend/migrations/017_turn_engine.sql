-- Migration 017: full combat turn engine support.
--
-- Adds per-combatant action-economy tracking (movement, action, bonus action,
-- reaction) scoped to the current turn, plus an audit log of actions taken in
-- each turn. Also introduces a simple engagement graph so we can offer
-- opportunity attacks when a creature moves out of a threatened hex without
-- the DM having to adjudicate by hand.
--
-- Columns use nullable defaults where they need to survive existing rows; the
-- backend is responsible for resetting the counters at start-of-turn.

-- ---------------------------------------------------------------------------
-- Action economy per combatant (resets at the start of each of their turns)
-- ---------------------------------------------------------------------------
ALTER TABLE encounter_combatants
  ADD COLUMN IF NOT EXISTS speed_ft             SMALLINT   NOT NULL DEFAULT 30,
  ADD COLUMN IF NOT EXISTS movement_used_ft     SMALLINT   NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS action_used          BOOLEAN    NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS bonus_action_used    BOOLEAN    NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS reaction_used        BOOLEAN    NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS legendary_resistances_used  SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS legendary_actions_remaining SMALLINT NOT NULL DEFAULT 0;

-- ---------------------------------------------------------------------------
-- Engagement graph: which combatants are currently threatened by which.
-- Writes are produced by the turn engine when a creature enters/leaves melee
-- range. Reads are consumed by the OA offer pipeline.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS encounter_engagements (
  id             UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  encounter_id   UUID NOT NULL REFERENCES encounters(id) ON DELETE CASCADE,
  combatant_id   UUID NOT NULL REFERENCES encounter_combatants(id) ON DELETE CASCADE,
  threatened_by  UUID NOT NULL REFERENCES encounter_combatants(id) ON DELETE CASCADE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (encounter_id, combatant_id, threatened_by)
);

CREATE INDEX IF NOT EXISTS encounter_engagements_combatant_idx
  ON encounter_engagements (encounter_id, combatant_id);

-- ---------------------------------------------------------------------------
-- Turn action log. One row per discrete action a combatant takes in a turn
-- (attack, move, cast, dash, shove, opportunity-attack, reaction, etc).
-- Useful for rendering the turn recap, and for invalidating "already used"
-- affordances on the TurnActionSheet.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS encounter_turn_actions (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  encounter_id  UUID NOT NULL REFERENCES encounters(id) ON DELETE CASCADE,
  combatant_id  UUID NOT NULL REFERENCES encounter_combatants(id) ON DELETE CASCADE,
  round_number  SMALLINT NOT NULL,
  turn_index    SMALLINT NOT NULL,
  action_slot   VARCHAR(20) NOT NULL CHECK (action_slot IN (
    'action', 'bonus_action', 'reaction', 'movement', 'free', 'legendary'
  )),
  action_kind   VARCHAR(40) NOT NULL,
  payload       JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS encounter_turn_actions_turn_idx
  ON encounter_turn_actions (encounter_id, round_number, turn_index);

-- ---------------------------------------------------------------------------
-- Encounters: which combatant owes us a reaction decision (e.g. OA offer).
-- This lets the frontend pop a reaction prompt on a single client without
-- blocking the active turn.
-- ---------------------------------------------------------------------------
ALTER TABLE encounters
  ADD COLUMN IF NOT EXISTS pending_reaction_combatant_id UUID
    REFERENCES encounter_combatants(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS pending_reaction_meta         JSONB;
