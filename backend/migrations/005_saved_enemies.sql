CREATE TABLE IF NOT EXISTS campaign_saved_enemies (
  id                       UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  campaign_id              UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  name                     VARCHAR(100) NOT NULL,
  hp_max                   SMALLINT NOT NULL,
  ac                       SMALLINT NOT NULL,
  initiative_modifier      SMALLINT NOT NULL DEFAULT 0,
  speed                    VARCHAR(50),
  creature_type            VARCHAR(50),
  cr                       VARCHAR(20),
  damage_resistances       TEXT[] NOT NULL DEFAULT '{}',
  damage_immunities        TEXT[] NOT NULL DEFAULT '{}',
  damage_vulnerabilities   TEXT[] NOT NULL DEFAULT '{}',
  legendary_resistance     SMALLINT NOT NULL DEFAULT 0,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_saved_enemies_campaign
  ON campaign_saved_enemies (campaign_id, created_at DESC);
