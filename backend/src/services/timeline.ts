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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GENERIC_COMBATANT_LABELS = new Set(['combatant', 'active combatant']);
const NAMED_REF_TYPES = new Set(['character', 'npc', 'enemy', 'combatant']);

type NamedRef = {
  entityType: string;
  entityId?: string | null;
  label?: string | null;
};

function refLookupId(ref: NamedRef): string | null {
  if (ref.entityId && UUID_RE.test(ref.entityId)) return ref.entityId;
  const label = ref.label?.trim() ?? '';
  return UUID_RE.test(label) ? label : null;
}

/** Blank, UUID, or placeholder labels should display the linked record's name. */
function refNeedsName(ref: NamedRef): boolean {
  if (!NAMED_REF_TYPES.has(ref.entityType)) return false;
  if (!refLookupId(ref)) return false;
  const label = ref.label?.trim() ?? '';
  if (!label || UUID_RE.test(label)) return true;
  return ref.entityType === 'combatant' && GENERIC_COMBATANT_LABELS.has(label.toLowerCase());
}

/**
 * Fill NPC, enemy, character, and combatant ref labels from the campaign
 * record when the stored label is missing, a UUID, or a generic placeholder
 * such as "active combatant".
 */
export async function resolveTimelineRefLabels<T extends NamedRef>(
  campaignId: string,
  refs: T[],
): Promise<T[]> {
  if (!refs.some(refNeedsName)) return refs;

  const buckets: Record<'character' | 'npc' | 'enemy' | 'combatant', string[]> = {
    character: [],
    npc: [],
    enemy: [],
    combatant: [],
  };
  const seen: Record<'character' | 'npc' | 'enemy' | 'combatant', Set<string>> = {
    character: new Set(),
    npc: new Set(),
    enemy: new Set(),
    combatant: new Set(),
  };

  for (const ref of refs) {
    if (!refNeedsName(ref)) continue;
    const id = refLookupId(ref);
    const type = ref.entityType as keyof typeof buckets;
    if (!id || !seen[type] || seen[type].has(id)) continue;
    seen[type].add(id);
    buckets[type].push(id);
  }

  const nameByType = new Map<string, Map<string, string>>();
  const load = async (type: keyof typeof buckets, sql: string) => {
    const ids = buckets[type];
    if (!ids.length) return;
    const { rows } = await query<{ id: string; name: string }>(sql, [campaignId, ids]);
    const names = new Map<string, string>();
    for (const row of rows) {
      const name = row.name.trim();
      if (name) names.set(row.id, name);
    }
    nameByType.set(type, names);
  };

  await Promise.all([
    load(
      'character',
      `SELECT id, name
         FROM characters
        WHERE campaign_id = $1
          AND id = ANY($2::uuid[])`,
    ),
    load(
      'npc',
      `SELECT id, name
         FROM npcs
        WHERE campaign_id = $1
          AND id = ANY($2::uuid[])`,
    ),
    load(
      'enemy',
      `SELECT id, name
         FROM campaign_saved_enemies
        WHERE campaign_id = $1
          AND id = ANY($2::uuid[])`,
    ),
    load(
      'combatant',
      `SELECT ec.id, ec.name
         FROM encounter_combatants ec
         JOIN encounters e ON e.id = ec.encounter_id
        WHERE e.campaign_id = $1
          AND ec.id = ANY($2::uuid[])`,
    ),
  ]);

  return refs.map((ref) => {
    if (!refNeedsName(ref)) return ref;
    const id = refLookupId(ref);
    if (!id) return ref;
    const name = nameByType.get(ref.entityType)?.get(id);
    if (!name) return ref;
    if ((ref.label?.trim() ?? '') === name && ref.entityId === id) return ref;
    return { ...ref, entityId: ref.entityId ?? id, label: name };
  });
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
  const refs = await resolveTimelineRefLabels(input.campaignId, input.refs ?? []);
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

    if (refs.length > 0) {
      // Single multi-row insert: build VALUES list dynamically.
      const params: unknown[] = [];
      const tuples: string[] = [];
      let p = 1;
      for (const ref of refs) {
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
    refs,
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
