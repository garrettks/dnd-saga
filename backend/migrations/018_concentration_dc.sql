-- Migration 018: Track the damage-derived DC for pending concentration saves.
-- When a concentrating combatant is damaged, the DC for the Constitution save
-- is max(10, floor(damage / 2)). We store that value so /concentration-save
-- can validate the save correctly.

ALTER TABLE concentration_tracking
  ADD COLUMN IF NOT EXISTS pending_dc SMALLINT;
