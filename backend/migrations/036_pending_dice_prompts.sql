CREATE TABLE pending_dice_prompts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  target_user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  label TEXT NOT NULL,
  dice TEXT NOT NULL,
  advantage TEXT NOT NULL DEFAULT 'none',
  meta JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX pending_dice_prompts_user_idx
  ON pending_dice_prompts(campaign_id, target_user_id);
