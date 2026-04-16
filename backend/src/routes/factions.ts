import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';
import { publish } from '../events';

const router = Router({ mergeParams: true });

// Standing scale: -100 (hostile) → 0 (neutral) → +100 (allied)
function standingLabel(value: number): string {
  if (value <= -60) return 'hostile';
  if (value <= -20) return 'unfriendly';
  if (value <= 19)  return 'neutral';
  if (value <= 59)  return 'friendly';
  return 'allied';
}

// GET /v1/campaigns/:campaignId/factions
router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { rows } = await query(
    `SELECT id AS "factionId", name, standing_value AS "standingValue", standing_label AS "standingLabel"
     FROM factions WHERE campaign_id = $1 ORDER BY name`,
    [campaignId]
  );
  res.json(rows);
});

const FactionSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().optional(),
  standingValue: z.number().int().min(-100).max(100).optional(),
});

// POST /v1/campaigns/:campaignId/factions
router.post('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const body = FactionSchema.parse(req.body);
  const value = body.standingValue ?? 0;
  const { rows: [faction] } = await query(
    `INSERT INTO factions (campaign_id, name, description, standing_value, standing_label)
     VALUES ($1,$2,$3,$4,$5) RETURNING id AS "factionId", name, standing_value AS "standingValue", standing_label AS "standingLabel"`,
    [campaignId, body.name, body.description ?? null, value, standingLabel(value)]
  );
  res.status(201).json(faction);
});

// GET /v1/campaigns/:campaignId/factions/:factionId
router.get('/:factionId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, factionId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { rows: [faction] } = await query(
    `SELECT id AS "factionId", name, description, standing_value AS "standingValue",
            standing_label AS "standingLabel", updated_at AS "updatedAt"
     FROM factions WHERE id = $1 AND campaign_id = $2`,
    [factionId, campaignId]
  );
  if (!faction) throw new AppError(404, 'Faction not found');
  res.json(faction);
});

// PATCH /v1/campaigns/:campaignId/factions/:factionId
router.patch('/:factionId', requireAuth, async (_req, res: Response) => {
  res.status(501).json({ error: 'Not implemented' });
});

const StandingSchema = z.object({
  standingValue: z.number().int().min(-100).max(100),
  standingLabel: z.string().optional(),
});

// PATCH /v1/campaigns/:campaignId/factions/:factionId/standing
router.patch('/:factionId/standing', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, factionId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const { standingValue, standingLabel: customLabel } = StandingSchema.parse(req.body);
  const label = customLabel ?? standingLabel(standingValue);

  const { rows: [faction] } = await query(
    `UPDATE factions SET standing_value = $1, standing_label = $2, updated_at = NOW()
     WHERE id = $3 AND campaign_id = $4
     RETURNING id AS "factionId", standing_value AS "standingValue", standing_label AS "standingLabel"`,
    [standingValue, label, factionId, campaignId]
  );
  if (!faction) throw new AppError(404, 'Faction not found');

  await publish(campaignId, 'world.faction_standing_updated', {
    factionId, standingValue, standingLabel: label,
  });

  res.json(faction);
});

// DELETE /v1/campaigns/:campaignId/factions/:factionId
router.delete('/:factionId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, factionId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  await query(`DELETE FROM factions WHERE id = $1 AND campaign_id = $2`, [factionId, campaignId]);
  res.status(204).send();
});

export default router;
