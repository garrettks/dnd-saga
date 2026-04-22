-- SRD spell catalog. Stores the full dnd5eapi.co JSON payload so the
-- resolver can derive dice tables, saves, and casting times without a
-- hand-written registry entry for every spell.
CREATE TABLE srd_spells (
  index         VARCHAR(120) PRIMARY KEY,
  name          VARCHAR(200) NOT NULL,
  level         SMALLINT     NOT NULL,
  casting_time  VARCHAR(80),
  concentration BOOLEAN      NOT NULL DEFAULT FALSE,
  ritual        BOOLEAN      NOT NULL DEFAULT FALSE,
  school        VARCHAR(80),
  data          JSONB        NOT NULL,
  fetched_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX srd_spells_name_lower_idx ON srd_spells (lower(name));
