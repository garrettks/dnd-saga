-- DnD Saga — initial schema
-- Addresses all 26 gaps documented in docs/DATA_MODEL_GAPS.md
-- Runs automatically on first `docker compose up` via docker-entrypoint-initdb.d

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ---------------------------------------------------------------------------
-- Users (GAP #2: cognito_user_id linkage)
-- ---------------------------------------------------------------------------
CREATE TABLE users (
  id               UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  cognito_user_id  VARCHAR(255) UNIQUE NOT NULL,
  email            VARCHAR(255) UNIQUE NOT NULL,
  display_name     VARCHAR(255) NOT NULL,
  avatar_url       VARCHAR(500),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed a dev user that matches the LOCAL_AUTH_USER_ID in .env.example
INSERT INTO users (id, cognito_user_id, email, display_name)
VALUES ('00000000-0000-0000-0000-000000000001', 'local-dev', 'dev@example.com', 'Dev User');

-- ---------------------------------------------------------------------------
-- Campaigns (GAP #3: mode state; GAP #4: invite code state machine)
-- ---------------------------------------------------------------------------
CREATE TABLE campaigns (
  id                     UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name                   VARCHAR(100) NOT NULL,
  description            VARCHAR(500),
  current_mode           VARCHAR(20) NOT NULL DEFAULT 'exploration'
                           CHECK (current_mode IN ('exploration', 'combat', 'rest')),
  rest_type              VARCHAR(10) CHECK (rest_type IN ('short', 'long')),
  active_encounter_id    UUID,  -- FK added after encounters table
  active_session_id      UUID,  -- FK added after sessions table
  invite_code            VARCHAR(16) UNIQUE,
  invite_code_active     BOOLEAN NOT NULL DEFAULT TRUE,
  invite_code_updated_at TIMESTAMPTZ,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------------------------------------------------------------------------
-- Campaign Members (GAP #5: character linkage)
-- ---------------------------------------------------------------------------
CREATE TABLE campaign_members (
  campaign_id  UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role         VARCHAR(10) NOT NULL CHECK (role IN ('dm', 'player')),
  character_id UUID,  -- FK added after characters table; one character per membership
  joined_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (campaign_id, user_id)
);

-- ---------------------------------------------------------------------------
-- Characters (GAP #6: core stat columns; GAP #7: features/spells as JSONB)
-- ---------------------------------------------------------------------------
CREATE TABLE characters (
  id               UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  campaign_id      UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  owner_user_id    UUID NOT NULL REFERENCES users(id),
  name             VARCHAR(100) NOT NULL,
  ddb_character_id VARCHAR(100),
  class            VARCHAR(50) NOT NULL,
  subclass         VARCHAR(100),
  level            SMALLINT NOT NULL DEFAULT 1 CHECK (level BETWEEN 1 AND 20),
  race             VARCHAR(100),
  background       VARCHAR(100),
  -- Ability scores
  str              SMALLINT, dex SMALLINT, con SMALLINT,
  int              SMALLINT, wis SMALLINT, cha SMALLINT,
  -- Core combat stats
  hp_current       SMALLINT,
  hp_max           SMALLINT,
  hp_temp          SMALLINT NOT NULL DEFAULT 0,
  ac               SMALLINT,
  speed            SMALLINT,
  initiative_modifier SMALLINT NOT NULL DEFAULT 0,
  proficiency_bonus   SMALLINT,
  -- Session-scoped resources (mutable between rests)
  spell_slots      JSONB,  -- { "1": 4, "2": 3, ... }  current available slots
  spell_slots_max  JSONB,  -- { "1": 4, "2": 3, ... }  class maximums
  features         JSONB,  -- [{ name, slug, usesRemaining, usesMax, rechargeOn: "short"|"long"|"dawn" }]
  -- Full character data (synced from DDB)
  spells           JSONB,  -- [{ name, slug, level, prepared, concentration }]
  inventory        JSONB,  -- [{ name, slug, quantity, weight, equipped }]
  saving_throws    JSONB,  -- { str: { proficient, modifier }, ... }
  skills           JSONB,  -- { athletics: { proficient, expertise, modifier }, ... }
  currency         JSONB,  -- { cp, sp, ep, gp, pp }
  raw_ddb_json     JSONB,  -- full DDB API response for unmapped fields
  last_synced_at   TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Add character FK to campaign_members
ALTER TABLE campaign_members
  ADD CONSTRAINT campaign_members_character_id_fkey
  FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- Sessions (GAP #8: missing columns)
-- ---------------------------------------------------------------------------
CREATE TABLE sessions (
  id                    UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  campaign_id           UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  started_by            UUID NOT NULL REFERENCES users(id),
  name                  VARCHAR(100),
  status                VARCHAR(10) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
  started_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at              TIMESTAMPTZ,
  summary               TEXT,
  summary_generated_at  TIMESTAMPTZ
);

ALTER TABLE campaigns
  ADD CONSTRAINT campaigns_active_session_id_fkey
  FOREIGN KEY (active_session_id) REFERENCES sessions(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- Encounters (GAP #9: session FK; GAP #10: status/round/turn pointer)
-- ---------------------------------------------------------------------------
CREATE TABLE encounters (
  id                         UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  campaign_id                UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  session_id                 UUID NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,  -- GAP #9
  name                       VARCHAR(100),
  status                     VARCHAR(10) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
  current_round              SMALLINT NOT NULL DEFAULT 1,
  current_turn_combatant_id  UUID,  -- FK added after combatants table
  started_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at                   TIMESTAMPTZ
);

ALTER TABLE campaigns
  ADD CONSTRAINT campaigns_active_encounter_id_fkey
  FOREIGN KEY (active_encounter_id) REFERENCES encounters(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- Encounter Combatants (GAP #11: combat columns; GAP #12: death saves)
-- ---------------------------------------------------------------------------
CREATE TABLE encounter_combatants (
  id                    UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  encounter_id          UUID NOT NULL REFERENCES encounters(id) ON DELETE CASCADE,
  character_id          UUID REFERENCES characters(id) ON DELETE SET NULL,  -- null for enemies
  type                  VARCHAR(20) NOT NULL CHECK (type IN ('player_character', 'enemy', 'npc')),
  name                  VARCHAR(100) NOT NULL,
  hp_current            SMALLINT,
  hp_max                SMALLINT,
  hp_temp               SMALLINT NOT NULL DEFAULT 0,
  initiative            SMALLINT,
  initiative_modifier   SMALLINT NOT NULL DEFAULT 0,
  turn_order            SMALLINT,
  is_defeated           BOOLEAN NOT NULL DEFAULT FALSE,
  -- Death save state (GAP #12) — encounter-scoped, resets between encounters
  death_save_successes  SMALLINT NOT NULL DEFAULT 0,
  death_save_failures   SMALLINT NOT NULL DEFAULT 0,
  is_stable             BOOLEAN NOT NULL DEFAULT FALSE,
  is_dead               BOOLEAN NOT NULL DEFAULT FALSE
);

ALTER TABLE encounters
  ADD CONSTRAINT encounters_current_turn_fkey
  FOREIGN KEY (current_turn_combatant_id) REFERENCES encounter_combatants(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- Combatant Conditions (GAP #14: duration tracking)
-- ---------------------------------------------------------------------------
CREATE TABLE combatant_conditions (
  id               UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  combatant_id     UUID NOT NULL REFERENCES encounter_combatants(id) ON DELETE CASCADE,
  encounter_id     UUID NOT NULL REFERENCES encounters(id) ON DELETE CASCADE,
  condition        VARCHAR(50) NOT NULL,
  applied_at_round SMALLINT NOT NULL,
  duration_rounds  SMALLINT,  -- NULL = indefinite
  expires_at_round SMALLINT,  -- computed: applied_at_round + duration_rounds
  applied_by       UUID REFERENCES users(id)
);

-- ---------------------------------------------------------------------------
-- Concentration Tracking (GAP #13)
-- ---------------------------------------------------------------------------
CREATE TABLE concentration_tracking (
  id                UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  combatant_id      UUID NOT NULL REFERENCES encounter_combatants(id) ON DELETE CASCADE,
  encounter_id      UUID NOT NULL REFERENCES encounters(id) ON DELETE CASCADE,
  spell_name        VARCHAR(200) NOT NULL,
  spell_slug        VARCHAR(200),
  started_at_round  SMALLINT,
  is_active         BOOLEAN NOT NULL DEFAULT TRUE
);

-- Only one active concentration per combatant per encounter
CREATE UNIQUE INDEX concentration_one_active_per_combatant
  ON concentration_tracking (combatant_id, encounter_id)
  WHERE is_active = TRUE;

-- ---------------------------------------------------------------------------
-- Scribe Entries (GAP #17: status state machine)
-- ---------------------------------------------------------------------------
CREATE TABLE scribe_entries (
  id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  campaign_id  UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  session_id   UUID NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  submitted_by UUID NOT NULL REFERENCES users(id),
  raw_text     TEXT NOT NULL,
  parsed_json  JSONB,
  status       VARCHAR(20) NOT NULL DEFAULT 'processing'
                 CHECK (status IN ('processing', 'processed', 'ambiguous', 'failed', 'skipped')),
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE pending_reviews (
  id                      UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  scribe_entry_id         UUID NOT NULL REFERENCES scribe_entries(id) ON DELETE CASCADE,
  clarification_question  TEXT NOT NULL,
  status                  VARCHAR(20) NOT NULL DEFAULT 'pending'
                            CHECK (status IN ('pending', 'answered', 'skipped')),
  user_response           TEXT,
  resolved_at             TIMESTAMPTZ,
  resolved_by             UUID REFERENCES users(id)
);

-- ---------------------------------------------------------------------------
-- Session Events / Timeline (GAP #18)
-- ---------------------------------------------------------------------------
CREATE TABLE session_events (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  session_id      UUID NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  scribe_entry_id UUID REFERENCES scribe_entries(id) ON DELETE SET NULL,
  event_type      VARCHAR(50) NOT NULL CHECK (event_type IN (
    'inventory_change', 'currency_change', 'npc_introduced', 'npc_updated',
    'location_updated', 'quest_updated', 'faction_standing_changed',
    'story_event', 'combat_stat'
  )),
  event_data      JSONB NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------------------------------------------------------------------------
-- NPCs (GAP #20: dm_notes)
-- ---------------------------------------------------------------------------
CREATE TABLE npcs (
  id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  campaign_id  UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  name         VARCHAR(100) NOT NULL,
  description  TEXT,
  status       VARCHAR(50) DEFAULT 'alive',
  faction_id   UUID,  -- FK added after factions
  location_id  UUID,  -- FK added after locations
  notes        TEXT,       -- visible to all members
  dm_notes     TEXT,       -- DM only
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------------------------------------------------------------------------
-- Locations (GAP #21: parent_location_id hierarchy)
-- ---------------------------------------------------------------------------
CREATE TABLE locations (
  id                        UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  campaign_id               UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  name                      VARCHAR(100) NOT NULL,
  description               TEXT,
  parent_location_id        UUID REFERENCES locations(id) ON DELETE SET NULL,
  is_current_party_location BOOLEAN NOT NULL DEFAULT FALSE,
  notes                     TEXT,
  dm_notes                  TEXT,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE npcs ADD CONSTRAINT npcs_location_fkey FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- Quests
-- ---------------------------------------------------------------------------
CREATE TABLE quests (
  id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  campaign_id  UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  title        VARCHAR(200) NOT NULL,
  description  TEXT,
  status       VARCHAR(20) NOT NULL DEFAULT 'active'
                 CHECK (status IN ('active', 'completed', 'failed', 'abandoned')),
  giver_npc_id UUID REFERENCES npcs(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE quest_objectives (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  quest_id    UUID NOT NULL REFERENCES quests(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  status      VARCHAR(20) NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'completed', 'failed')),
  sort_order  SMALLINT NOT NULL DEFAULT 0
);

-- ---------------------------------------------------------------------------
-- Factions (GAP #22: numeric standing scale -100 to +100)
-- ---------------------------------------------------------------------------
CREATE TABLE factions (
  id             UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  campaign_id    UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  name           VARCHAR(100) NOT NULL,
  description    TEXT,
  standing_value SMALLINT NOT NULL DEFAULT 0 CHECK (standing_value BETWEEN -100 AND 100),
  standing_label VARCHAR(50),  -- hostile/unfriendly/neutral/friendly/allied
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by     UUID REFERENCES users(id)
);

ALTER TABLE npcs ADD CONSTRAINT npcs_faction_fkey FOREIGN KEY (faction_id) REFERENCES factions(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- Party Inventory & Currency (new — was missing entirely)
-- ---------------------------------------------------------------------------
CREATE TABLE party_inventory (
  id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  campaign_id  UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  name         VARCHAR(200) NOT NULL,
  quantity     INTEGER NOT NULL DEFAULT 1,
  description  TEXT,
  slug         VARCHAR(200),
  source       VARCHAR(10) NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'scribe')),
  added_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE party_currency (
  campaign_id UUID PRIMARY KEY REFERENCES campaigns(id) ON DELETE CASCADE,
  cp          INTEGER NOT NULL DEFAULT 0,
  sp          INTEGER NOT NULL DEFAULT 0,
  ep          INTEGER NOT NULL DEFAULT 0,
  gp          INTEGER NOT NULL DEFAULT 0,
  pp          INTEGER NOT NULL DEFAULT 0,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------------------------------------------------------------------------
-- Combat Events & Stats (GAP #15: session/campaign stats; GAP #16: is_shared)
-- ---------------------------------------------------------------------------
CREATE TABLE combat_events (
  id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  encounter_id        UUID NOT NULL REFERENCES encounters(id) ON DELETE CASCADE,
  event_type          VARCHAR(30) NOT NULL CHECK (event_type IN (
    'damage_dealt', 'damage_taken', 'healing', 'kill',
    'turn_ended', 'initiative_set', 'condition_applied', 'condition_removed',
    'concentration_changed', 'death_save', 'combatant_added', 'combatant_removed'
  )),
  source_combatant_id UUID REFERENCES encounter_combatants(id) ON DELETE SET NULL,
  target_combatant_id UUID REFERENCES encounter_combatants(id) ON DELETE SET NULL,
  value               INTEGER,
  damage_type         VARCHAR(50),
  source              VARCHAR(10) CHECK (source IN ('manual', 'scribe')),
  metadata            JSONB,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE encounter_stats_summary (
  encounter_id        UUID PRIMARY KEY REFERENCES encounters(id) ON DELETE CASCADE,
  is_shared           BOOLEAN NOT NULL DEFAULT FALSE,  -- GAP #16
  per_combatant_stats JSONB,
  totals              JSONB,
  computed_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE session_stats_summary (  -- GAP #15
  session_id          UUID PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  encounter_count     INTEGER NOT NULL DEFAULT 0,
  per_character_stats JSONB,
  totals              JSONB,
  computed_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE campaign_stats_summary (  -- GAP #15
  campaign_id         UUID PRIMARY KEY REFERENCES campaigns(id) ON DELETE CASCADE,
  session_count       INTEGER NOT NULL DEFAULT 0,
  encounter_count     INTEGER NOT NULL DEFAULT 0,
  per_character_stats JSONB,
  totals              JSONB,
  chart_data          JSONB,
  computed_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------------------------------------------------------------------------
-- Rest Events & Hit Dice Spends (GAP #23)
-- ---------------------------------------------------------------------------
CREATE TABLE rest_events (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  campaign_id UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  session_id  UUID REFERENCES sessions(id) ON DELETE SET NULL,
  rest_type   VARCHAR(10) NOT NULL CHECK (rest_type IN ('short', 'long')),
  status      VARCHAR(10) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed')),
  started_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at    TIMESTAMPTZ
);

CREATE TABLE hit_dice_spends (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  rest_event_id UUID NOT NULL REFERENCES rest_events(id) ON DELETE CASCADE,
  character_id  UUID NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  user_id       UUID NOT NULL REFERENCES users(id),
  is_ready      BOOLEAN NOT NULL DEFAULT FALSE,
  dice_type     VARCHAR(10),   -- 'd8', 'd10', etc.
  roll_result   SMALLINT,
  hp_recovered  SMALLINT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------------------------------------------------------------------------
-- Alerts (GAP #19)
-- ---------------------------------------------------------------------------
CREATE TABLE alerts (
  id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  campaign_id  UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  alert_type   VARCHAR(50) NOT NULL CHECK (alert_type IN (
    'combat_starting', 'your_turn', 'concentration_check', 'death_save',
    'condition_applied', 'rest_starting', 'scribe_update', 'removed_from_initiative',
    'player_at_zero_hp', 'player_failed_death_saves', 'all_players_ready',
    'ambiguous_scribe_entry'
  )),
  title        VARCHAR(200) NOT NULL,
  message      TEXT NOT NULL,
  navigates_to VARCHAR(500),
  metadata     JSONB,
  is_dismissed BOOLEAN NOT NULL DEFAULT FALSE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  dismissed_at TIMESTAMPTZ
);

-- ---------------------------------------------------------------------------
-- Indexes
-- ---------------------------------------------------------------------------
CREATE INDEX idx_campaign_members_user     ON campaign_members(user_id);
CREATE INDEX idx_characters_campaign       ON characters(campaign_id);
CREATE INDEX idx_characters_owner          ON characters(owner_user_id);
CREATE INDEX idx_sessions_campaign         ON sessions(campaign_id);
CREATE INDEX idx_encounters_session        ON encounters(session_id);
CREATE INDEX idx_ec_encounter              ON encounter_combatants(encounter_id);
CREATE INDEX idx_scribe_session            ON scribe_entries(session_id);
CREATE INDEX idx_scribe_submitter          ON scribe_entries(submitted_by);
CREATE INDEX idx_session_events_session    ON session_events(session_id);
CREATE INDEX idx_combat_events_encounter   ON combat_events(encounter_id);
CREATE INDEX idx_alerts_user_campaign      ON alerts(user_id, campaign_id) WHERE NOT is_dismissed;
CREATE INDEX idx_npcs_campaign             ON npcs(campaign_id);
CREATE INDEX idx_locations_campaign        ON locations(campaign_id);
CREATE INDEX idx_quests_campaign           ON quests(campaign_id);
CREATE INDEX idx_factions_campaign         ON factions(campaign_id);
CREATE INDEX idx_party_inventory_campaign  ON party_inventory(campaign_id);
