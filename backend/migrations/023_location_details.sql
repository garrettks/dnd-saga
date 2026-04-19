-- Pre-authored, gated location details that the DM reveals via skill checks.
--
-- `visible_summary` is always shown to players in the location card. The
-- richer `hidden_description` is gated until the detail is revealed (party-
-- wide knowledge model — any pass = everyone knows). Optional `quest_id`
-- lets the DM hang a quest hook off a detail; revealing the detail surfaces
-- the linked quest if it wasn't already introduced.

CREATE TABLE location_details (
  id                    UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  location_id           UUID NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  name                  VARCHAR(200) NOT NULL,
  visible_summary       TEXT,
  hidden_description    TEXT,
  skill                 VARCHAR(20) NOT NULL DEFAULT 'perception'
                          CHECK (skill IN (
                            'perception', 'investigation', 'arcana', 'history',
                            'nature', 'religion', 'insight', 'medicine',
                            'survival', 'other'
                          )),
  dc                    SMALLINT,
  revealed              BOOLEAN NOT NULL DEFAULT FALSE,
  revealed_at           TIMESTAMPTZ,
  revealed_by_event_id  UUID REFERENCES campaign_timeline_events(id) ON DELETE SET NULL,
  -- quest_id FK to quests is added in migration 027 once it exists in the
  -- shape we want; leave the column here as nullable UUID so application
  -- code can already reference it.
  quest_id              UUID,
  order_index           SMALLINT NOT NULL DEFAULT 0,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_location_details_location ON location_details(location_id);
CREATE INDEX idx_location_details_revealed ON location_details(location_id, revealed);
