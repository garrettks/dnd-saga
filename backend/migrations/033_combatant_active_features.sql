-- Migration 033: combatant_active_features
--
-- Tracks sustained class feature states on encounter combatants (Rage,
-- Hunter's Mark, etc.). Distinct from combatant_transient_effects (single-round
-- effects like Dodge) and combatant_conditions (D&D status conditions like
-- Blinded). Parallels concentration_tracking in structure.
--
-- Instant features (Second Wind, Action Surge) do not create rows here —
-- they only decrement characters.features.usesRemaining.

CREATE TABLE combatant_active_features (
  id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  encounter_id        UUID NOT NULL REFERENCES encounters(id) ON DELETE CASCADE,
  combatant_id        UUID NOT NULL REFERENCES encounter_combatants(id) ON DELETE CASCADE,
  character_id        UUID REFERENCES characters(id) ON DELETE CASCADE,
  feature_slug        VARCHAR(80) NOT NULL,
  feature_name        VARCHAR(120) NOT NULL,
  activated_at_round  SMALLINT NOT NULL,
  expires_at_round    SMALLINT,           -- NULL = no auto-expiry
  metadata            JSONB NOT NULL DEFAULT '{}',  -- e.g. { "markedTargetId": "<uuid>" }
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  activated_by        UUID REFERENCES users(id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Primary lookup: all active features for an encounter (used in combatant hydration)
CREATE INDEX combatant_active_features_encounter_idx
  ON combatant_active_features (encounter_id, combatant_id)
  WHERE is_active = TRUE;

-- Secondary lookup: by combatant (used in damage calculations)
CREATE INDEX combatant_active_features_combatant_idx
  ON combatant_active_features (combatant_id, is_active);
