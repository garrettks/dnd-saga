-- Add persistent hit dice tracking and Arcane Recovery usage flag to characters

ALTER TABLE characters
  ADD COLUMN IF NOT EXISTS hit_dice_current SMALLINT,
  ADD COLUMN IF NOT EXISTS arcane_recovery_used BOOLEAN NOT NULL DEFAULT false;

-- Backfill: characters start with full hit dice (= their level)
UPDATE characters SET hit_dice_current = level WHERE hit_dice_current IS NULL;
