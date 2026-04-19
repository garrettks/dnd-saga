-- Migration 020: explicit combat phases + transient effects.
--
-- Combat today has no explicit phase. `encounters.status` only distinguishes
-- active/ended, and the client relies on implicit signals (null
-- current_turn_combatant_id, every row having a non-null `initiative`) to know
-- whether we are still rolling initiative or taking turns. This migration
-- formalises the three-phase flow:
--
--   rolling_initiative -> active -> ended
--
-- It also adds a raw-d20 column so we can display "18 (d20 12 + 6)" on the
-- initiative status panel, and a transient effects table that tags combatants
-- with short-lived mechanical state (Dodge/Dash/Disengage/Hide/Help). The
-- attack resolver reads this table alongside combatant_conditions to compute
-- advantage/disadvantage, and the turn engine cleans expired rows as turns
-- advance.

-- ---------------------------------------------------------------------------
-- encounters.phase
-- ---------------------------------------------------------------------------
ALTER TABLE encounters
  ADD COLUMN IF NOT EXISTS phase TEXT NOT NULL DEFAULT 'rolling_initiative'
    CHECK (phase IN ('rolling_initiative', 'active', 'ended'));

UPDATE encounters
   SET phase = CASE
                 WHEN status = 'ended' THEN 'ended'
                 ELSE 'active'
               END
 WHERE phase = 'rolling_initiative';

-- ---------------------------------------------------------------------------
-- Raw d20 for initiative (initiative_modifier already exists on combatants)
-- ---------------------------------------------------------------------------
ALTER TABLE encounter_combatants
  ADD COLUMN IF NOT EXISTS initiative_d20 SMALLINT;

-- ---------------------------------------------------------------------------
-- Transient combat effects (Dodge / Help / Hide / Dash / Disengage / ad-hoc
-- advantage or disadvantage tokens).
--
-- Distinct from `combatant_conditions`, which holds the 5e status conditions
-- that typically persist across turns until explicitly removed. Transient
-- effects are short-lived (usually a single round) and expire automatically
-- via the turn engine or when consumed by an attack roll.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS combatant_transient_effects (
  id             UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  encounter_id   UUID NOT NULL REFERENCES encounters(id) ON DELETE CASCADE,
  combatant_id   UUID NOT NULL REFERENCES encounter_combatants(id) ON DELETE CASCADE,
  target_id      UUID REFERENCES encounter_combatants(id) ON DELETE CASCADE,
  kind           VARCHAR(40) NOT NULL CHECK (kind IN (
    'dodging',
    'helping',
    'hidden',
    'dashing',
    'disengaging',
    'advantage_next_attack',
    'disadvantage_next_attack'
  )),
  expires_on_combatant_id UUID REFERENCES encounter_combatants(id) ON DELETE CASCADE,
  expires_on_event        VARCHAR(40) CHECK (expires_on_event IN (
    'next_attack',
    'next_turn_start',
    'start_of_own_turn',
    'end_of_own_turn'
  )),
  round_applied  SMALLINT NOT NULL,
  metadata       JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS combatant_transient_effects_encounter_idx
  ON combatant_transient_effects (encounter_id, combatant_id);

CREATE INDEX IF NOT EXISTS combatant_transient_effects_expires_idx
  ON combatant_transient_effects (encounter_id, expires_on_combatant_id, expires_on_event);
