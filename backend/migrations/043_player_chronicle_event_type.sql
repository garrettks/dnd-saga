-- Allow player-submitted chronicle entries on the shared timeline.

ALTER TABLE campaign_timeline_events
  DROP CONSTRAINT IF EXISTS campaign_timeline_events_event_type_check;

ALTER TABLE campaign_timeline_events
  ADD CONSTRAINT campaign_timeline_events_event_type_check
  CHECK (event_type IN (
    -- combat
    'attack', 'damage', 'save', 'spell_cast',
    'combatant_ko', 'combat_started', 'combat_ended',
    'condition_applied', 'condition_removed',
    'turn_advanced', 'opportunity_attack',
    'transient_effect_applied', 'transient_effect_removed', 'ac_revealed',
    -- adventuring
    'location_set', 'location_left', 'detail_revealed',
    'disposition_changed',
    'npc_introduced', 'npc_updated',
    'quest_introduced', 'quest_updated',
    'faction_changed',
    'loot_awarded', 'currency_awarded', 'item_awarded',
    'item_used', 'hp_adjusted',
    'short_rest', 'long_rest',
    'inspiration_granted', 'inspiration_spent',
    'dm_note',
    -- interaction
    'scene_started', 'scene_note', 'scene_ended',
    -- player chronicle
    'player_note'
  ));
