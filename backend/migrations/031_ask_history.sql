-- Persist the DM AI "Ask" tab conversation history on the open draft so it
-- survives modal close / page reload (previously it was client-side state only).
ALTER TABLE dm_narration_drafts
  ADD COLUMN ask_history JSONB NOT NULL DEFAULT '[]'::jsonb;
