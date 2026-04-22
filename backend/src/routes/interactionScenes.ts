import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AuthRequest } from '../types';
import { AppError } from '../middleware/error';
import { query, getClient } from '../db/client';
import { assertRole } from './campaigns';
import { emitTimelineEvent } from '../services/timeline';
import { publish } from '../events';

const router = Router({ mergeParams: true });

// GET /v1/campaigns/:campaignId/interaction-scenes
router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');
  const { rows } = await query(
    `SELECT id AS "sceneId",
            campaign_id AS "campaignId",
            session_id AS "sessionId",
            location_id AS "locationId",
            name, status,
            started_at AS "startedAt",
            ended_at AS "endedAt",
            final_summary AS "finalSummary"
       FROM interaction_scenes
      WHERE campaign_id = $1
      ORDER BY started_at DESC`,
    [campaignId]
  );
  res.json(rows);
});

// POST /v1/campaigns/:campaignId/interaction-scenes
router.post('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const dmUserId = req.user!.userId;
  await assertRole(dmUserId, campaignId, 'dm');
  const body = z.object({
    sessionId: z.string().uuid().optional(),
    locationId: z.string().uuid().optional(),
    name: z.string().min(1).max(200),
    participants: z.array(z.object({
      participantType: z.enum(['character', 'npc']),
      participantId: z.string().uuid(),
    })).default([]),
  }).parse(req.body ?? {});

  const client = await getClient();
  try {
    await client.query('BEGIN');

    const { rows: [active] } = await client.query<{ id: string }>(
      `SELECT id FROM interaction_scenes WHERE campaign_id = $1 AND status = 'active'`,
      [campaignId]
    );
    if (active) throw new AppError(409, 'An interaction scene is already active');

    const { rows: [scene] } = await client.query<{ sceneId: string }>(
      `INSERT INTO interaction_scenes (campaign_id, session_id, location_id, name, status)
       VALUES ($1, $2, $3, $4, 'active')
       RETURNING id AS "sceneId"`,
      [campaignId, body.sessionId ?? null, body.locationId ?? null, body.name]
    );

    for (const p of body.participants) {
      await client.query(
        `INSERT INTO interaction_scene_participants (scene_id, participant_type, participant_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (scene_id, participant_type, participant_id) DO NOTHING`,
        [scene.sceneId, p.participantType, p.participantId]
      );
    }

    await client.query('COMMIT');

    await emitTimelineEvent({
      campaignId,
      sessionId: body.sessionId ?? null,
      sceneId: scene.sceneId,
      category: 'interaction',
      eventType: 'scene_started',
      actor: { userId: dmUserId },
      visibility: 'public',
      sceneLocal: true,
      originatedVia: 'dm_direct',
      summary: `Scene started: ${body.name}`,
      data: { sceneId: scene.sceneId, name: body.name },
      refs: [{ entityType: 'scene', entityId: scene.sceneId, label: body.name }],
    });

    await publish(campaignId, 'scene.started', {
      campaignId,
      sceneId: scene.sceneId,
      name: body.name,
    });

    res.status(201).json({ sceneId: scene.sceneId });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

// GET /v1/campaigns/:campaignId/interaction-scenes/:sceneId
router.get('/:sceneId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, sceneId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { rows: [scene] } = await query<{
    sceneId: string;
    campaignId: string;
    sessionId: string | null;
    locationId: string | null;
    name: string;
    status: string;
    startedAt: string;
    endedAt: string | null;
    finalSummary: string | null;
  }>(
    `SELECT id AS "sceneId",
            campaign_id AS "campaignId",
            session_id AS "sessionId",
            location_id AS "locationId",
            name, status,
            started_at AS "startedAt",
            ended_at AS "endedAt",
            final_summary AS "finalSummary"
       FROM interaction_scenes
      WHERE id = $1 AND campaign_id = $2`,
    [sceneId, campaignId]
  );
  if (!scene) throw new AppError(404, 'Scene not found');

  const { rows: participants } = await query<{
    participantType: 'character' | 'npc';
    participantId: string;
    name: string;
  }>(
    `SELECT p.participant_type AS "participantType",
            p.participant_id AS "participantId",
            COALESCE(c.name, n.name, '?') AS name
       FROM interaction_scene_participants p
       LEFT JOIN characters c
         ON p.participant_type = 'character' AND c.id = p.participant_id
       LEFT JOIN npcs n
         ON p.participant_type = 'npc' AND n.id = p.participant_id
      WHERE p.scene_id = $1
      ORDER BY p.participant_type, name`,
    [sceneId]
  );

  res.json({ scene, participants });
});

// POST /v1/campaigns/:campaignId/interaction-scenes/:sceneId/note
router.post('/:sceneId/note', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, sceneId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  const body = z.object({ note: z.string().min(1).max(4000) }).parse(req.body ?? {});

  const { rows: [scene] } = await query<{ name: string; status: string; sessionId: string | null }>(
    `SELECT name, status, session_id AS "sessionId"
       FROM interaction_scenes
      WHERE id = $1 AND campaign_id = $2`,
    [sceneId, campaignId]
  );
  if (!scene) throw new AppError(404, 'Scene not found');

  const event = await emitTimelineEvent({
    campaignId,
    sessionId: scene.sessionId,
    sceneId,
    category: 'interaction',
    eventType: 'scene_note',
    actor: { userId: req.user!.userId },
    visibility: 'public',
    sceneLocal: true,
    originatedVia: 'dm_direct',
    summary: body.note,
    data: { sceneId },
    refs: [{ entityType: 'scene', entityId: sceneId, label: scene.name }],
  });

  await publish(campaignId, 'scene.note_added', {
    campaignId,
    sceneId,
    eventId: event.eventId,
  });
  res.status(201).json({ sceneId, eventId: event.eventId });
});

// POST /v1/campaigns/:campaignId/interaction-scenes/:sceneId/end
router.post('/:sceneId/end', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, sceneId } = req.params;
  const dmUserId = req.user!.userId;
  await assertRole(dmUserId, campaignId, 'dm');
  const body = z.object({ finalSummary: z.string().max(4000).optional() }).parse(req.body ?? {});
  const summaryInput = (body.finalSummary ?? '').trim();

  const { rows: [scene] } = await query<{ name: string; sessionId: string | null; finalSummary: string }>(
    `UPDATE interaction_scenes
        SET status = 'ended',
            ended_at = NOW(),
            final_summary = CASE
              WHEN NULLIF(TRIM($1::text), '') IS NOT NULL THEN TRIM($1::text)
              ELSE 'Scene ended: ' || name || '.'
            END
      WHERE id = $2 AND campaign_id = $3 AND status = 'active'
      RETURNING name, session_id AS "sessionId", final_summary AS "finalSummary"`,
    [summaryInput, sceneId, campaignId]
  );
  if (!scene) throw new AppError(404, 'Active scene not found');

  const finalSummary = scene.finalSummary;

  const event = await emitTimelineEvent({
    campaignId,
    sessionId: scene.sessionId,
    sceneId,
    category: 'interaction',
    eventType: 'scene_ended',
    actor: { userId: dmUserId },
    visibility: 'public',
    sceneLocal: true,
    originatedVia: 'dm_direct',
    summary: finalSummary,
    data: { sceneId },
    refs: [{ entityType: 'scene', entityId: sceneId, label: scene.name }],
  });

  await publish(campaignId, 'scene.ended', {
    campaignId,
    sceneId,
    eventId: event.eventId,
  });
  res.json({ sceneId, eventId: event.eventId });
});

// POST /v1/campaigns/:campaignId/interaction-scenes/:sceneId/participants
router.post('/:sceneId/participants', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, sceneId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  const body = z.object({
    add: z.array(z.object({
      participantType: z.enum(['character', 'npc']),
      participantId: z.string().uuid(),
    })).default([]),
    remove: z.array(z.object({
      participantType: z.enum(['character', 'npc']),
      participantId: z.string().uuid(),
    })).default([]),
  }).parse(req.body ?? {});

  const { rows: [exists] } = await query<{ sceneId: string }>(
    `SELECT id AS "sceneId" FROM interaction_scenes WHERE id = $1 AND campaign_id = $2`,
    [sceneId, campaignId]
  );
  if (!exists) throw new AppError(404, 'Scene not found');

  for (const p of body.add) {
    await query(
      `INSERT INTO interaction_scene_participants (scene_id, participant_type, participant_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (scene_id, participant_type, participant_id) DO NOTHING`,
      [sceneId, p.participantType, p.participantId]
    );
  }
  for (const p of body.remove) {
    await query(
      `DELETE FROM interaction_scene_participants
        WHERE scene_id = $1 AND participant_type = $2 AND participant_id = $3`,
      [sceneId, p.participantType, p.participantId]
    );
  }

  res.status(204).send();
});

export default router;
