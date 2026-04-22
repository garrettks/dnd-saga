import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AuthRequest } from '../types';
import { AppError } from '../middleware/error';
import { query } from '../db/client';
import { assertRole } from './campaigns';
import { applyAction, WorldActionSchema } from '../services/worldActions';
import { publish } from '../events';

const DetailBodySchema = z.object({
  name: z.string().min(1).max(200),
  visibleSummary: z.string().max(2000).optional(),
  hiddenDescription: z.string().max(5000).optional(),
  skill: z.enum([
    'perception', 'investigation', 'arcana', 'history', 'nature',
    'religion', 'insight', 'medicine', 'survival', 'other',
  ]).optional(),
  dc: z.number().int().min(1).max(40).nullable().optional(),
  questId: z.string().uuid().nullable().optional(),
});

const DetailPatchSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  visibleSummary: z.string().max(2000).optional(),
  hiddenDescription: z.string().max(5000).optional(),
  skill: z.enum([
    'perception', 'investigation', 'arcana', 'history', 'nature',
    'religion', 'insight', 'medicine', 'survival', 'other',
  ]).nullable().optional(),
  dc: z.number().int().min(1).max(40).nullable().optional(),
  questId: z.string().uuid().nullable().optional(),
  revealed: z.boolean().optional(),
});

async function listLocationDetails(req: AuthRequest, res: Response) {
  const { campaignId, locationId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');
  const { rows } = await query(
    `SELECT id AS "detailId",
            location_id AS "locationId",
            name,
            visible_summary AS "visibleSummary",
            CASE
              WHEN $2 = 'dm' OR ld.revealed THEN ld.hidden_description
              ELSE NULL
            END AS "hiddenDescription",
            skill, dc, revealed,
            revealed_at AS "revealedAt",
            revealed_by_event_id AS "revealedByEventId",
            quest_id AS "questId",
            order_index AS "orderIndex"
       FROM location_details ld
      WHERE ld.location_id = $1
      ORDER BY ld.order_index ASC, ld.created_at ASC`,
    [locationId, role]
  );
  res.json(rows);
}

async function createLocationDetail(req: AuthRequest, res: Response) {
  const { campaignId, locationId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  const body = DetailBodySchema.parse(req.body ?? {});

  const action = WorldActionSchema.parse({
    kind: 'create_location_detail',
    payload: {
      locationId,
      name: body.name,
      visibleSummary: body.visibleSummary,
      hiddenDescription: body.hiddenDescription,
      skill: body.skill ?? 'perception',
      dc: body.dc ?? null,
      questId: body.questId ?? null,
    },
  });

  const result = await applyAction(action, {
    campaignId,
    actorUserId: req.user!.userId,
    originatedVia: 'dm_direct',
  });
  res.status(201).json({ detailId: result.resultId, eventId: result.event.eventId });
}

async function patchLocationDetail(req: AuthRequest, res: Response) {
  const { campaignId, detailId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  const body = DetailPatchSchema.parse(req.body ?? {});

  const sets: string[] = ['updated_at = NOW()'];
  const values: unknown[] = [];
  let i = 1;
  if (body.name !== undefined) { sets.push(`name = $${i++}`); values.push(body.name); }
  if (body.visibleSummary !== undefined) { sets.push(`visible_summary = $${i++}`); values.push(body.visibleSummary); }
  if (body.hiddenDescription !== undefined) { sets.push(`hidden_description = $${i++}`); values.push(body.hiddenDescription); }
  if (body.skill !== undefined) { sets.push(`skill = $${i++}`); values.push(body.skill); }
  if (body.dc !== undefined) { sets.push(`dc = $${i++}`); values.push(body.dc); }
  if (body.questId !== undefined) { sets.push(`quest_id = $${i++}`); values.push(body.questId); }
  if (body.revealed !== undefined) { sets.push(`revealed = $${i++}`); values.push(body.revealed); }
  if (sets.length === 1) throw new AppError(400, 'No fields to update');

  values.push(detailId, campaignId);
  const { rows: [updated] } = await query(
    `UPDATE location_details ld
        SET ${sets.join(', ')}
       FROM locations l
      WHERE ld.id = $${i++}
        AND l.id = ld.location_id
        AND l.campaign_id = $${i}
      RETURNING ld.id AS "detailId", ld.location_id AS "locationId", ld.name, ld.revealed`,
    values
  );
  if (!updated) throw new AppError(404, 'Detail not found');

  await publish(campaignId, 'location.detail_updated', {
    campaignId,
    detailId: updated.detailId,
    locationId: updated.locationId,
  });
  res.json(updated);
}

async function deleteLocationDetail(req: AuthRequest, res: Response) {
  const { campaignId, detailId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  const { rowCount } = await query(
    `DELETE FROM location_details ld
      USING locations l
      WHERE ld.id = $1
        AND l.id = ld.location_id
        AND l.campaign_id = $2`,
    [detailId, campaignId]
  );
  if (!rowCount) throw new AppError(404, 'Detail not found');
  await publish(campaignId, 'location.detail_deleted', { campaignId, detailId });
  res.status(204).send();
}

async function revealLocationDetail(req: AuthRequest, res: Response) {
  const { campaignId, detailId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  const action = WorldActionSchema.parse({
    kind: 'reveal_location_detail',
    payload: { detailId },
  });
  const result = await applyAction(action, {
    campaignId,
    actorUserId: req.user!.userId,
    originatedVia: 'dm_direct',
  });
  await publish(campaignId, 'location.detail_revealed', {
    campaignId,
    detailId,
    eventId: result.event.eventId,
  });
  res.json({ detailId, eventId: result.event.eventId });
}

const router = Router({ mergeParams: true });

// GET /v1/campaigns/:campaignId/location-details/locations/:locationId
router.get('/locations/:locationId', requireAuth, listLocationDetails);
// POST /v1/campaigns/:campaignId/location-details/locations/:locationId
router.post('/locations/:locationId', requireAuth, createLocationDetail);
// PATCH /v1/campaigns/:campaignId/location-details/:detailId
router.patch('/:detailId', requireAuth, patchLocationDetail);
// DELETE /v1/campaigns/:campaignId/location-details/:detailId
router.delete('/:detailId', requireAuth, deleteLocationDetail);
// POST /v1/campaigns/:campaignId/location-details/:detailId/reveal
router.post('/:detailId/reveal', requireAuth, revealLocationDetail);

/**
 * Nested under /v1/campaigns/:campaignId/locations/:locationId (see plan §2).
 * GET/POST    .../locations/:locationId/details
 * PATCH/DELETE .../locations/:locationId/details/:detailId
 * POST        .../locations/:locationId/details/:detailId/reveal
 */
export const locationDetailsNestedRouter = Router({ mergeParams: true });
locationDetailsNestedRouter.get('/details', requireAuth, listLocationDetails);
locationDetailsNestedRouter.post('/details', requireAuth, createLocationDetail);
locationDetailsNestedRouter.patch('/details/:detailId', requireAuth, patchLocationDetail);
locationDetailsNestedRouter.delete('/details/:detailId', requireAuth, deleteLocationDetail);
locationDetailsNestedRouter.post('/details/:detailId/reveal', requireAuth, revealLocationDetail);

export default router;
