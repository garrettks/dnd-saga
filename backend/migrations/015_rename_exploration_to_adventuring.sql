-- Rename campaign mode value 'exploration' -> 'adventuring'.
-- Keeps 'combat' and 'rest' unchanged.

ALTER TABLE campaigns DROP CONSTRAINT IF EXISTS campaigns_current_mode_check;

UPDATE campaigns SET current_mode = 'adventuring' WHERE current_mode = 'exploration';

ALTER TABLE campaigns ALTER COLUMN current_mode SET DEFAULT 'adventuring';

ALTER TABLE campaigns
  ADD CONSTRAINT campaigns_current_mode_check
  CHECK (current_mode IN ('adventuring', 'combat', 'rest'));
