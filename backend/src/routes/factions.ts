import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';
import { publish } from '../events';
import { indexFaction, removeFaction } from '../services/campaignEmbeddingWrites';
import { emitTimelineEvent } from '../services/timeline';

async function reindexFaction(campaignId: string, factionId: string): Promise<void> {
  const { rows: [f] } = await query<{
    factionId: string;
    name: string;
    description: string | null;
    standingValue: number;
    standingLabel: string | null;
  }>(
    `SELECT id AS "factionId", name, description,
            standing_value AS "standingValue",
            standing_label AS "standingLabel"
       FROM factions WHERE id = $1 AND campaign_id = $2`,
    [factionId, campaignId]
  );
  if (f) {
    indexFaction({
      campaignId,
      factionId: f.factionId,
      name: f.name,
      description: f.description,
      standingLabel: f.standingLabel,
      standingValue: f.standingValue,
    });
  }
}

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
  const { rows: [faction] } = await query<{
    factionId: string;
    name: string;
    standingValue: number;
    standingLabel: string;
  }>(
    `INSERT INTO factions (campaign_id, name, description, standing_value, standing_label)
     VALUES ($1,$2,$3,$4,$5) RETURNING id AS "factionId", name, standing_value AS "standingValue", standing_label AS "standingLabel"`,
    [campaignId, body.name, body.description ?? null, value, standingLabel(value)]
  );
  indexFaction({
    campaignId,
    factionId: faction.factionId,
    name: faction.name,
    description: body.description ?? null,
    standingLabel: faction.standingLabel,
    standingValue: faction.standingValue,
  });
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

const FactionPatchSchema = z.object({
  name:          z.string().min(1).max(100).optional(),
  description:   z.string().optional(),
  standingValue: z.number().int().min(-100).max(100).optional(),
});

// PATCH /v1/campaigns/:campaignId/factions/:factionId
router.patch('/:factionId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, factionId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const body = FactionPatchSchema.parse(req.body);
  const sets: string[] = ['updated_at = NOW()'];
  const values: unknown[] = [];
  let i = 1;

  if (body.name        !== undefined) { sets.push(`name = $${i++}`);         values.push(body.name); }
  if (body.description !== undefined) { sets.push(`description = $${i++}`);  values.push(body.description); }
  if (body.standingValue !== undefined) {
    sets.push(`standing_value = $${i++}`);    values.push(body.standingValue);
    sets.push(`standing_label = $${i++}`);    values.push(standingLabel(body.standingValue));
  }

  if (sets.length === 1) throw new AppError(400, 'No fields to update');

  values.push(factionId, campaignId);
  const { rows: [faction] } = await query(
    `UPDATE factions SET ${sets.join(', ')}
     WHERE id = $${i} AND campaign_id = $${i + 1}
     RETURNING id AS "factionId", name, standing_value AS "standingValue", standing_label AS "standingLabel"`,
    values
  );
  if (!faction) throw new AppError(404, 'Faction not found');

  await reindexFaction(campaignId, factionId);

  await publish(campaignId, 'world.faction_updated', { factionId, ...body });
  res.json(faction);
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

  await reindexFaction(campaignId, factionId);

  await publish(campaignId, 'world.faction_standing_updated', {
    factionId, standingValue, standingLabel: label,
  });

  // Standings drive interaction outcomes for the entire party — always public.
  const { rows: [meta] } = await query<{ name: string }>(
    `SELECT name FROM factions WHERE id = $1`,
    [factionId]
  );
  await emitTimelineEvent({
    campaignId,
    category: 'interaction',
    eventType: 'faction_changed',
    actor: { userId: req.user!.userId },
    visibility: 'public',
    originatedVia: 'dm_direct',
    summary: `${meta?.name ?? 'Faction'} standing updated to ${label} (${standingValue}).`,
    data: { factionId, standingValue, standingLabel: label },
    refs: [{ entityType: 'faction', entityId: factionId, label: meta?.name }],
  });

  res.json(faction);
});

// DELETE /v1/campaigns/:campaignId/factions/:factionId
router.delete('/:factionId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, factionId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  await query(`DELETE FROM factions WHERE id = $1 AND campaign_id = $2`, [factionId, campaignId]);
  removeFaction(factionId);
  res.status(204).send();
});

export default router;
