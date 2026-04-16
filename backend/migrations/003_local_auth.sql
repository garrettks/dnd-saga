-- Add password_hash for local-mode accounts.
-- Nullable: Cognito-created users leave this NULL.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS password_hash VARCHAR(255);
