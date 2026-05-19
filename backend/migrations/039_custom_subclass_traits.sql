ALTER TABLE characters
  ADD COLUMN IF NOT EXISTS custom_subclass_traits JSONB;
