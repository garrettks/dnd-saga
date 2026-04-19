-- Skill check request workflow.
--
-- A player taps "Request check" on a location detail (or the DM clicks
-- "Run check" directly) -> creates a skill_check_requests row. The DM
-- runs it via PATCH /:id/run, which fans out dice prompts to the
-- targeted PCs. Each rolled result lands in skill_check_results, and
-- the request is resolved into a `detail_revealed` (or batch reveal)
-- timeline event via POST /:id/compile-reveal.

CREATE TABLE skill_check_requests (
  id                UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  campaign_id       UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  session_id        UUID REFERENCES sessions(id) ON DELETE SET NULL,
  requester_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_kind       VARCHAR(20) NOT NULL
                      CHECK (target_kind IN ('location_detail', 'scene', 'free')),
  target_id         UUID,
  skill             VARCHAR(20) NOT NULL,
  note              TEXT,
  status            VARCHAR(15) NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'running', 'resolved', 'dismissed')),
  dc                SMALLINT,
  group_check       BOOLEAN NOT NULL DEFAULT FALSE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at       TIMESTAMPTZ
);

CREATE INDEX idx_skill_check_requests_campaign_status
  ON skill_check_requests(campaign_id, status);

CREATE INDEX idx_skill_check_requests_target
  ON skill_check_requests(target_kind, target_id);


CREATE TABLE skill_check_results (
  id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  request_id   UUID NOT NULL REFERENCES skill_check_requests(id) ON DELETE CASCADE,
  character_id UUID NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  total        SMALLINT NOT NULL,
  d20          SMALLINT NOT NULL,
  passed       BOOLEAN NOT NULL,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (request_id, character_id)
);

CREATE INDEX idx_skill_check_results_request
  ON skill_check_results(request_id);
