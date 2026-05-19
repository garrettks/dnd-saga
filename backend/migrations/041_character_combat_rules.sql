-- Per-character combat customization: weapons, attack profiles, and rules.
-- These tables are intentionally separate from DDB-derived character JSON so
-- syncs can continue to overwrite imported data without deleting homebrew.

CREATE TABLE character_weapons (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  character_id          UUID NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  campaign_id           UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  name                  VARCHAR(100) NOT NULL,
  category              VARCHAR(50),
  damage                VARCHAR(50),
  damage_type           VARCHAR(50),
  range_normal          INT,
  range_long            INT,
  properties            TEXT[] NOT NULL DEFAULT '{}',
  notes                 TEXT,
  source                VARCHAR(20) NOT NULL DEFAULT 'manual',
  source_ref            TEXT,
  source_synced_at      TIMESTAMPTZ,
  source_data           JSONB,
  is_customized         BOOLEAN NOT NULL DEFAULT FALSE,
  display_order         INT NOT NULL DEFAULT 0,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX character_weapons_character_campaign_idx
  ON character_weapons (character_id, campaign_id, display_order, created_at);

CREATE UNIQUE INDEX character_weapons_source_ref_idx
  ON character_weapons (character_id, campaign_id, source, source_ref)
  WHERE source_ref IS NOT NULL;

CREATE TABLE character_attack_profiles (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  character_id          UUID NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  campaign_id           UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  weapon_id             UUID REFERENCES character_weapons(id) ON DELETE SET NULL,
  name                  VARCHAR(100) NOT NULL,
  ability_modifier      VARCHAR(20) NOT NULL DEFAULT 'str',
  proficient            BOOLEAN NOT NULL DEFAULT TRUE,
  attack_bonus_override INT,
  damage                VARCHAR(50),
  damage_type           VARCHAR(50),
  secondary_damage      VARCHAR(50),
  secondary_damage_type VARCHAR(50),
  is_melee              BOOLEAN NOT NULL DEFAULT TRUE,
  range_normal          INT,
  range_long            INT,
  aoe_type              VARCHAR(20),
  aoe_size              INT,
  properties            TEXT[] NOT NULL DEFAULT '{}',
  is_spell              BOOLEAN NOT NULL DEFAULT FALSE,
  save_ability          VARCHAR(20),
  save_dc_override      INT,
  notes                 TEXT,
  source                VARCHAR(20) NOT NULL DEFAULT 'manual',
  source_ref            TEXT,
  source_synced_at      TIMESTAMPTZ,
  source_data           JSONB,
  is_customized         BOOLEAN NOT NULL DEFAULT FALSE,
  display_order         INT NOT NULL DEFAULT 0,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX character_attack_profiles_character_campaign_idx
  ON character_attack_profiles (character_id, campaign_id, display_order, created_at);

CREATE UNIQUE INDEX character_attack_profiles_source_ref_idx
  ON character_attack_profiles (character_id, campaign_id, source, source_ref)
  WHERE source_ref IS NOT NULL;

CREATE TABLE character_combat_rules (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  character_id          UUID NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  campaign_id           UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  name                  VARCHAR(100) NOT NULL,
  trigger               VARCHAR(40) NOT NULL,
  predicate             JSONB NOT NULL DEFAULT '{}'::jsonb,
  effect                JSONB NOT NULL DEFAULT '{}'::jsonb,
  priority              INT NOT NULL DEFAULT 0,
  active                BOOLEAN NOT NULL DEFAULT TRUE,
  notes                 TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX character_combat_rules_character_campaign_idx
  ON character_combat_rules (character_id, campaign_id, active, trigger, priority);
