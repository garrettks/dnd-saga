import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';
import { publish } from '../events';

const router = Router({ mergeParams: true });

const NpcSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().optional(),
  status: z.string().optional(),
  factionId: z.string().uuid().optional(),
  locationId: z.string().uuid().optional(),
  notes: z.string().optional(),
  dmNotes: z.string().optional(),
});

// GET /v1/campaigns/:campaignId/npcs
router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');

  const { rows } = await query(
    `SELECT id AS "npcId", name, status, faction_id AS "factionId", location_id AS "locationId",
            (dm_notes IS NOT NULL) AS "dmNotesAvailable"
     FROM npcs WHERE campaign_id = $1 ORDER BY name`,
    [campaignId]
  );
  res.json(role === 'dm' ? rows : rows.map(({ dmNotesAvailable: _, ...r }) => r));
});

// POST /v1/campaigns/:campaignId/npcs
router.post('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const body = NpcSchema.parse(req.body);
  const { rows: [npc] } = await query(
    `INSERT INTO npcs (campaign_id, name, description, status, faction_id, location_id, notes, dm_notes)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     RETURNING id AS "npcId", name, status`,
    [campaignId, body.name, body.description ?? null, body.status ?? 'alive',
     body.factionId ?? null, body.locationId ?? null, body.notes ?? null, body.dmNotes ?? null]
  );
  res.status(201).json(npc);
});

// GET /v1/campaigns/:campaignId/npcs/:npcId
router.get('/:npcId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, npcId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');

  const { rows: [npc] } = await query(
    `SELECT id AS "npcId", name, description, status, faction_id AS "factionId",
            location_id AS "locationId", notes, dm_notes AS "dmNotes"
     FROM npcs WHERE id = $1 AND campaign_id = $2`,
    [npcId, campaignId]
  );
  if (!npc) throw new AppError(404, 'NPC not found');

  if (role !== 'dm') delete npc.dmNotes;
  res.json(npc);
});

const NpcPatchSchema = z.object({
  name:       z.string().min(1).max(100).optional(),
  description:z.string().optional(),
  status:     z.string().optional(),
  factionId:  z.string().uuid().nullable().optional(),
  locationId: z.string().uuid().nullable().optional(),
  notes:      z.string().optional(),
  dmNotes:    z.string().optional(),
});

// PATCH /v1/campaigns/:campaignId/npcs/:npcId
router.patch('/:npcId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, npcId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const body = NpcPatchSchema.parse(req.body);
  const sets: string[] = ['updated_at = NOW()'];
  const values: unknown[] = [];
  let i = 1;

  if (body.name        !== undefined) { sets.push(`name = $${i++}`);        values.push(body.name); }
  if (body.description !== undefined) { sets.push(`description = $${i++}`); values.push(body.description); }
  if (body.status      !== undefined) { sets.push(`status = $${i++}`);      values.push(body.status); }
  if (body.factionId   !== undefined) { sets.push(`faction_id = $${i++}`);  values.push(body.factionId); }
  if (body.locationId  !== undefined) { sets.push(`location_id = $${i++}`); values.push(body.locationId); }
  if (body.notes       !== undefined) { sets.push(`notes = $${i++}`);       values.push(body.notes); }
  if (body.dmNotes     !== undefined) { sets.push(`dm_notes = $${i++}`);    values.push(body.dmNotes); }

  if (sets.length === 1) throw new AppError(400, 'No fields to update');

  values.push(npcId, campaignId);
  const { rows: [npc] } = await query(
    `UPDATE npcs SET ${sets.join(', ')}
     WHERE id = $${i} AND campaign_id = $${i + 1}
     RETURNING id AS "npcId", name, status`,
    values
  );
  if (!npc) throw new AppError(404, 'NPC not found');

  await publish(campaignId, 'world.npc_updated', { npcId, ...body });
  res.json(npc);
});

// DELETE /v1/campaigns/:campaignId/npcs/:npcId
router.delete('/:npcId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, npcId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  await query(`DELETE FROM npcs WHERE id = $1 AND campaign_id = $2`, [npcId, campaignId]);
  res.status(204).send();
});

export default router;
