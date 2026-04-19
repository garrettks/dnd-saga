-- Drop the legacy AI-scribe + free-text timeline tables. Replaced by
-- campaign_timeline_events (migration 022) + dm_narration_drafts (026).
--
-- Embedding rows referencing scribe / dm_scribe sources are also pruned so
-- the campaign_embeddings table doesn't keep dangling pointers.

DELETE FROM campaign_embeddings
WHERE source_type IN ('scribe_entry', 'dm_scribe_entry');

DROP TABLE IF EXISTS scribe_destructive_confirmations CASCADE;
DROP TABLE IF EXISTS pending_reviews CASCADE;
DROP TABLE IF EXISTS dm_timeline_events CASCADE;
DROP TABLE IF EXISTS dm_scribe_entries CASCADE;
DROP TABLE IF EXISTS session_events CASCADE;
DROP TABLE IF EXISTS scribe_entries CASCADE;
