ALTER TABLE pending_dice_prompts
  ADD COLUMN result INTEGER,
  ADD COLUMN submitted_at TIMESTAMPTZ;
