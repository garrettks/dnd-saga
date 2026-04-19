-- Drafts produced by DM AI Narrate mode.
--
-- Each DM has at most one open draft per campaign at a time (partial
-- unique index). The chat history is kept on the draft so follow-up
-- prompts have continuity. Proposals are individual structured action
-- cards the DM can edit, dismiss, or reorder before applying. Apply All
-- runs proposals sequentially via worldActions.applyAction; per-proposal
-- failures are recorded in `status='failed'` with `error` text but other
-- proposals continue.

CREATE TABLE dm_narration_drafts (
  id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  campaign_id  UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  dm_user_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id   UUID REFERENCES sessions(id) ON DELETE SET NULL,
  scene_id     UUID REFERENCES interaction_scenes(id) ON DELETE SET NULL,
  chat_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  status       VARCHAR(15) NOT NULL DEFAULT 'open'
                 CHECK (status IN ('open', 'applied', 'discarded')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  applied_at   TIMESTAMPTZ
);

-- At most one open draft per (campaign, DM).
CREATE UNIQUE INDEX idx_dm_narration_drafts_one_open
  ON dm_narration_drafts(campaign_id, dm_user_id)
  WHERE status = 'open';

CREATE INDEX idx_dm_narration_drafts_campaign
  ON dm_narration_drafts(campaign_id);


CREATE TABLE dm_draft_proposals (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  draft_id        UUID NOT NULL REFERENCES dm_narration_drafts(id) ON DELETE CASCADE,
  kind            VARCHAR(40) NOT NULL,  -- one of the worldActions kinds
  payload         JSONB NOT NULL,
  summary         TEXT NOT NULL,
  proposed_refs   JSONB NOT NULL DEFAULT '[]'::jsonb,
  unresolved_refs JSONB NOT NULL DEFAULT '[]'::jsonb,
  order_index     SMALLINT NOT NULL DEFAULT 0,
  status          VARCHAR(15) NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'edited', 'dismissed', 'applied', 'failed')),
  error           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_dm_draft_proposals_draft
  ON dm_draft_proposals(draft_id, order_index);

CREATE INDEX idx_dm_draft_proposals_status
  ON dm_draft_proposals(draft_id, status);
