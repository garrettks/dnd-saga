ALTER TABLE campaigns
  ADD COLUMN IF NOT EXISTS status VARCHAR(12) NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'complete'));

ALTER TABLE campaigns
  ADD COLUMN IF NOT EXISTS campaign_summary TEXT;

ALTER TABLE campaigns
  ADD COLUMN IF NOT EXISTS campaign_summary_generated_at TIMESTAMPTZ;
