// Structured campaign timeline.
//
// emitTimelineEvent is the single entry point every world mutation funnels
// through. It:
//   - inserts a row into `campaign_timeline_events`
//   - fans out per-entity refs into `timeline_event_refs`
//   - publishes `timeline.event_created` on AppSync (visibility-aware
//     payload — public events go to all; dm_only fields are stripped from
//     the player-facing payload but still flagged so the player UI can show
//     a hidden-event indicator if we want to in the future)
//   - schedules an embedding upsert via indexTimelineEvent so the new
//     event is searchable by DM AI Ask mode immediately
//
// Routes / services should NEVER write to campaign_timeline_events
// directly — go through this helper so the realtime + embedding side
// effects stay in lockstep with the row.

import { query, getClient } from '../db/client';
import { publish } from '../events';
import { indexTimelineEvent } from './campaignEmbeddingWrites';

export type TimelineCategory = 'combat' | 'adventuring' | 'interaction';
export type TimelineVisibility = 'public' | 'dm_only';
export type TimelineOrigin = 'dm_direct' | 'dm_ai_narrate' | 'dm_ai_build' | 'player_action' | 'system';

export type TimelineRefEntityType =
  | 'npc'
  | 'character'
  | 'location'
  | 'location_detail'
  | 'enemy'
  | 'combatant'
  | 'item'
  | 'spell'
  | 'encounter'
  | 'scene'
  | 'faction'
  | 'quest';

export interface TimelineRef {
  entityType: TimelineRefEntityType;
  entityId?: string | null;
  label?: string | null;
}

export interface TimelineActor {
  userId?: string | null;
  characterId?: string | null;
  combatantId?: string | null;
}

export interface EmitTimelineEventInput {
  campaignId: string;
  sessionId?: string | null;
  sceneId?: string | null;
  category: TimelineCategory;
  eventType: string;
  actor?: TimelineActor;
  visibility?: TimelineVisibility;
  originatedVia?: TimelineOrigin;
  summary: string;
  data?: Record<string, unknown>;
  refs?: TimelineRef[];
  /**
   * When true, public events do not set `playerAudience: campaign` and stay
   * behind the scene-participant filter for players (see routes/timeline).
   */
  sceneLocal?: boolean;
}

export interface EmittedTimelineEvent {
  eventId: string;
  campaignId: string;
  sessionId: string | null;
  sceneId: string | null;
  category: TimelineCategory;
  eventType: string;
  visibility: TimelineVisibility;
  originatedVia: TimelineOrigin;
  summary: string;
  occurredAt: string;
}

/**
 * Persist + publish + index a single timeline event. Best-effort emitter:
 * realtime-publish and embedding-index failures are logged but do not roll
 * back the inserted row (the row is the source of truth; the side channels
 * can self-heal).
 */
export async function emitTimelineEvent(
  input: EmitTimelineEventInput
): Promise<EmittedTimelineEvent> {
  const visibility: TimelineVisibility = input.visibility ?? 'public';
  const originatedVia: TimelineOrigin = input.originatedVia ?? 'system';
  const sceneLocal = input.sceneLocal === true;
  const eventDataObj: Record<string, unknown> = { ...(input.data ?? {}) };
  if (visibility === 'public' && !sceneLocal) {
    eventDataObj.playerAudience = 'campaign';
  }

  // Resolve sessionId from the campaign if the caller didn't supply one.
  let sessionId = input.sessionId ?? null;
  if (sessionId === null) {
    const { rows: [row] } = await query<{ activeSessionId: string | null }>(
      `SELECT COALESCE(
         active_session_id,
         (
           SELECT id FROM sessions
           WHERE campaign_id = $1 AND status = 'active'
           ORDER BY started_at DESC LIMIT 1
         )
       ) AS "activeSessionId"
       FROM campaigns WHERE id = $1`,
      [input.campaignId]
    );
    sessionId = row?.activeSessionId ?? null;
  }

  const client = await getClient();
  let event: EmittedTimelineEvent;
  try {
    await client.query('BEGIN');
    const { rows: [row] } = await client.query<{
      id: string;
      occurredAt: string;
    }>(
      `INSERT INTO campaign_timeline_events (
         campaign_id, session_id, scene_id, category, event_type,
         actor_user_id, actor_character_id, actor_combatant_id,
         visibility, originated_via, summary, event_data
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb
       )
       RETURNING id, occurred_at AS "occurredAt"`,
      [
        input.campaignId,
        sessionId,
        input.sceneId ?? null,
        input.category,
        input.eventType,
        input.actor?.userId ?? null,
        input.actor?.characterId ?? null,
        input.actor?.combatantId ?? null,
        visibility,
        originatedVia,
        input.summary,
        JSON.stringify(eventDataObj),
      ]
    );

    if (input.refs && input.refs.length > 0) {
      // Single multi-row insert: build VALUES list dynamically.
      const params: unknown[] = [];
      const tuples: string[] = [];
      let p = 1;
      for (const ref of input.refs) {
        tuples.push(`($${p++}, $${p++}, $${p++}, $${p++})`);
        params.push(row.id, ref.entityType, ref.entityId ?? null, ref.label ?? '');
      }
      await client.query(
        `INSERT INTO timeline_event_refs (event_id, entity_type, entity_id, label)
         VALUES ${tuples.join(', ')}`,
        params
      );
    }

    await client.query('COMMIT');

    event = {
      eventId: row.id,
      campaignId: input.campaignId,
      sessionId,
      sceneId: input.sceneId ?? null,
      category: input.category,
      eventType: input.eventType,
      visibility,
      originatedVia,
      summary: input.summary,
      occurredAt: row.occurredAt,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  // Side channels — never block / fail the caller.
  void publish(input.campaignId, 'timeline.event_created', {
    campaignId: input.campaignId,
    eventId: event.eventId,
    sessionId: event.sessionId,
    sceneId: event.sceneId,
    category: event.category,
    eventType: event.eventType,
    visibility: event.visibility,
    originatedVia: event.originatedVia,
    summary: event.summary,
    occurredAt: event.occurredAt,
    refs: input.refs ?? [],
  }).catch((err) => {
    console.error(
      `timeline event publish failed (${event.eventId}/${event.eventType}):`,
      err
    );
  });

  try {
    indexTimelineEvent({
      campaignId: input.campaignId,
      eventId: event.eventId,
      category: event.category,
      eventType: event.eventType,
      summary: event.summary,
      visibility: event.visibility,
    });
  } catch (err) {
    console.error(
      `timeline event index failed (${event.eventId}/${event.eventType}):`,
      err
    );
  }

  return event;
}
