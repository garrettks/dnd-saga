import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';
import { AppError } from '../middleware/error';
import { publish } from '../events';

const router = Router({ mergeParams: true });

const TimelineListQuerySchema = z.object({
  category: z.enum(['combat', 'adventuring', 'interaction']).optional(),
  entityType: z.enum([
    'npc', 'character', 'location', 'location_detail', 'enemy', 'combatant',
    'item', 'spell', 'encounter', 'scene', 'faction', 'quest',
  ]).optional(),
  entityId: z.string().uuid().optional(),
  sessionId: z.string().uuid().optional(),
  sceneId: z.string().uuid().optional(),
  cursor: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

// GET /v1/campaigns/:campaignId/timeline
router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');
  const q = TimelineListQuerySchema.parse(req.query);

  const where: string[] = ['te.campaign_id = $1'];
  const params: unknown[] = [campaignId];
  let i = 2;

  if (q.category) {
    where.push(`te.category = $${i++}`);
    params.push(q.category);
  }
  if (q.sessionId) {
    where.push(`te.session_id = $${i++}`);
    params.push(q.sessionId);
  }
  if (q.sceneId) {
    where.push(`te.scene_id = $${i++}`);
    params.push(q.sceneId);
  }
  if (q.cursor) {
    where.push(`te.occurred_at < $${i++}`);
    params.push(q.cursor);
  }
  if (q.entityType && q.entityId) {
    where.push(
      `EXISTS (
         SELECT 1
           FROM timeline_event_refs r2
          WHERE r2.event_id = te.id
            AND r2.entity_type = $${i++}
            AND r2.entity_id = $${i++}
       )`
    );
    params.push(q.entityType, q.entityId);
  }

  if (role !== 'dm') {
    const { rows: [member] } = await query<{ characterId: string | null }>(
      `SELECT character_id AS "characterId"
         FROM campaign_members
        WHERE campaign_id = $1 AND user_id = $2`,
      [campaignId, req.user!.userId]
    );
    where.push(`te.visibility = 'public'`);
    where.push(
      `(
         te.scene_id IS NULL
         OR (te.event_data->>'playerAudience') = 'campaign'
         OR EXISTS (
           SELECT 1
             FROM interaction_scene_participants isp
            WHERE isp.scene_id = te.scene_id
              AND (
                (isp.participant_type = 'character' AND isp.participant_id = $${i++})
              )
         )
       )`
    );
    params.push(member?.characterId ?? null);
  }

  params.push(q.limit);
  const limitParam = i;

  type TimelineRefRow = {
    entityType: string;
    entityId: string | null;
    label: string | null;
  };
  type TimelineListRow = {
    eventId: string;
    sessionId: string | null;
    sceneId: string | null;
    category: 'combat' | 'adventuring' | 'interaction';
    eventType: string;
    visibility: 'public' | 'dm_only';
    originatedVia: string;
    summary: string;
    eventData: Record<string, unknown>;
    occurredAt: string;
    refs: TimelineRefRow[];
  };

  const { rows } = await query<TimelineListRow>(
    `SELECT te.id AS "eventId",
            te.session_id AS "sessionId",
            te.scene_id AS "sceneId",
            te.category,
            te.event_type AS "eventType",
            te.visibility,
            te.originated_via AS "originatedVia",
            te.summary,
            te.event_data AS "eventData",
            te.occurred_at AS "occurredAt",
            COALESCE(
              json_agg(
                json_build_object(
                  'entityType', r.entity_type,
                  'entityId', r.entity_id,
                  'label', r.label
                )
              ) FILTER (WHERE r.id IS NOT NULL),
              '[]'::json
            ) AS refs
       FROM campaign_timeline_events te
       LEFT JOIN timeline_event_refs r ON r.event_id = te.id
      WHERE ${where.join(' AND ')}
      GROUP BY te.id
      ORDER BY te.occurred_at DESC
      LIMIT $${limitParam}`,
    params
  );

  const characterIdsToResolve = new Set<string>();
  for (const row of rows) {
    for (const ref of row.refs ?? []) {
      if (
        ref.entityType === 'character' &&
        ref.entityId &&
        !(typeof ref.label === 'string' && ref.label.trim().length > 0)
      ) {
        characterIdsToResolve.add(ref.entityId);
      }
    }
  }

  if (characterIdsToResolve.size > 0) {
    const ids = [...characterIdsToResolve];
    const { rows: chars } = await query<{ id: string; name: string }>(
      `SELECT id, name
         FROM characters
        WHERE campaign_id = $1
          AND id = ANY($2::uuid[])`,
      [campaignId, ids]
    );
    const nameById = new Map(chars.map((c) => [c.id, c.name]));

    for (const row of rows) {
      row.refs = (row.refs ?? []).map((ref) => {
        if (
          ref.entityType === 'character' &&
          ref.entityId &&
          !(typeof ref.label === 'string' && ref.label.trim().length > 0)
        ) {
          const resolved = nameById.get(ref.entityId);
          if (resolved) return { ...ref, label: resolved };
        }
        return ref;
      });
    }
  }

  res.json(rows);
});

// PATCH /v1/campaigns/:campaignId/timeline/:eventId
router.patch('/:eventId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, eventId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  const body = z.object({
    summary: z.string().min(1).max(4000).optional(),
    visibility: z.enum(['public', 'dm_only']).optional(),
    category: z.enum(['combat', 'adventuring', 'interaction']).optional(),
  }).parse(req.body ?? {});
  if (!body.summary && !body.visibility && !body.category) {
    throw new AppError(400, 'No fields to update');
  }

  const sets: string[] = [];
  const values: unknown[] = [];
  let i = 1;
  if (body.summary !== undefined) {
    sets.push(`summary = $${i++}`);
    values.push(body.summary);
  }
  if (body.visibility !== undefined) {
    sets.push(`visibility = $${i++}`);
    values.push(body.visibility);
  }
  if (body.category !== undefined) {
    sets.push(`category = $${i++}`);
    values.push(body.category);
  }
  values.push(eventId, campaignId);

  const { rows: [updated] } = await query(
    `UPDATE campaign_timeline_events
        SET ${sets.join(', ')}
      WHERE id = $${i++} AND campaign_id = $${i}
      RETURNING id AS "eventId", category, visibility, summary`,
    values
  );
  if (!updated) throw new AppError(404, 'Event not found');

  if (body.visibility !== undefined) {
    await publish(campaignId, 'timeline.event_visibility_changed', {
      campaignId,
      eventId,
      visibility: body.visibility,
    });
  } else {
    await publish(campaignId, 'timeline.event_updated', {
      campaignId,
      eventId,
    });
  }
  res.json(updated);
});

// DELETE /v1/campaigns/:campaignId/timeline/:eventId
router.delete('/:eventId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, eventId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  const { rowCount } = await query(
    `DELETE FROM campaign_timeline_events WHERE id = $1 AND campaign_id = $2`,
    [eventId, campaignId]
  );
  if (!rowCount) throw new AppError(404, 'Event not found');
  await publish(campaignId, 'timeline.event_updated', { campaignId, eventId, deleted: true });
  res.status(204).send();
});

export default router;
