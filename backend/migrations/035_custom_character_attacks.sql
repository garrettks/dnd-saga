-- Custom attacks authored manually per character, separate from DDB-synced attacks.
CREATE TABLE character_custom_attacks (
  id                    UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  character_id          UUID        NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  campaign_id           UUID        NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  name                  VARCHAR(100) NOT NULL,

  -- To-hit
  ability_modifier      VARCHAR(20) NOT NULL DEFAULT 'str',  -- str/dex/int/wis/cha/con/none
  proficient            BOOLEAN     NOT NULL DEFAULT TRUE,
  attack_bonus_override INT,                                  -- if set, used as-is; skips ability+prof

  -- Primary damage
  damage                VARCHAR(50),   -- e.g. "2d6+3"
  damage_type           VARCHAR(50),   -- piercing / slashing / fire / etc.

  -- Secondary damage (versatile second form, bonus rider, etc.)
  secondary_damage      VARCHAR(50),
  secondary_damage_type VARCHAR(50),

  -- Range
  is_melee              BOOLEAN     NOT NULL DEFAULT TRUE,
  range_normal          INT,           -- feet; null means melee-only
  range_long            INT,           -- feet; null if not thrown/ranged

  -- Area of effect
  aoe_type              VARCHAR(20),   -- cone / sphere / cube / line / cylinder
  aoe_size              INT,           -- feet

  -- Weapon / spell properties
  properties            TEXT[]      NOT NULL DEFAULT '{}',
  is_spell              BOOLEAN     NOT NULL DEFAULT FALSE,

  -- Saving throw (for spells/abilities that target saves instead of AC)
  save_ability          VARCHAR(20),   -- Str / Dex / Con / Int / Wis / Cha
  save_dc_override      INT,           -- if null, derived from caster's spellcasting DC

  -- Free-text notes shown on the card
  notes                 TEXT,

  display_order         INT         NOT NULL DEFAULT 0,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX cca_character_campaign_idx
  ON character_custom_attacks (character_id, campaign_id);
