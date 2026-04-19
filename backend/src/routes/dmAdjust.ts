import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';
import { applyAction, WorldActionSchema } from '../services/worldActions';

const router = Router({ mergeParams: true });

const AdjustRequestSchema = z.object({
  kind: z.string().min(1),
  payload: z.record(z.unknown()),
});

// POST /v1/campaigns/:campaignId/adjust
router.post('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const actorUserId = req.user!.userId;
  await assertRole(actorUserId, campaignId, 'dm');

  const body = AdjustRequestSchema.parse(req.body ?? {});
  const action = WorldActionSchema.parse({
    kind: body.kind,
    payload: body.payload,
  });

  const { rows: [ctx] } = await query<{ sessionId: string | null; sceneId: string | null }>(
    `SELECT c.active_session_id AS "sessionId",
            (
              SELECT id
                FROM interaction_scenes s
               WHERE s.campaign_id = c.id AND s.status = 'active'
               ORDER BY s.started_at DESC
               LIMIT 1
            ) AS "sceneId"
       FROM campaigns c
      WHERE c.id = $1`,
    [campaignId]
  );

  const result = await applyAction(action, {
    campaignId,
    sessionId: ctx?.sessionId ?? null,
    sceneId: ctx?.sceneId ?? null,
    actorUserId,
    originatedVia: 'dm_direct',
  });

  res.status(201).json({
    eventId: result.event.eventId,
    eventType: result.event.eventType,
    resultId: result.resultId ?? null,
  });
});

export default router;
