-- Migration 019: allow rest "ready" markers to be recorded without a character.
--
-- The rest "I'm Done" flow inserts a row into hit_dice_spends with is_ready=TRUE
-- to signal the player is finished. Previously this required a non-null
-- character_id, which failed for players whose campaign_members row had no
-- character_id linked. The ready check itself only groups by user_id, so the
-- character_id is purely informational on a ready marker.

ALTER TABLE hit_dice_spends
  ALTER COLUMN character_id DROP NOT NULL;

-- Add a partial unique index so calling /rest/ready twice in a row is a
-- no-op instead of inserting duplicate ready markers per user per rest.
CREATE UNIQUE INDEX IF NOT EXISTS hit_dice_spends_ready_per_user_idx
  ON hit_dice_spends (rest_event_id, user_id)
  WHERE is_ready = TRUE;
