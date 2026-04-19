import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';
import { publish } from '../events';
import { indexNpc, removeNpc } from '../services/campaignEmbeddingWrites';
import { emitTimelineEvent } from '../services/timeline';

async function resolveNpcLookups(
  factionId: string | null,
  locationId: string | null
): Promise<{ factionName: string | null; locationName: string | null }> {
  const [factionRes, locationRes] = await Promise.all([
    factionId
      ? query<{ name: string }>(`SELECT name FROM factions WHERE id = $1`, [factionId])
      : Promise.resolve({ rows: [] as { name: string }[] }),
    locationId
      ? query<{ name: string }>(`SELECT name FROM locations WHERE id = $1`, [locationId])
      : Promise.resolve({ rows: [] as { name: string }[] }),
  ]);
  return {
    factionName: factionRes.rows[0]?.name ?? null,
    locationName: locationRes.rows[0]?.name ?? null,
  };
}

const router = Router({ mergeParams: true });

const StatBlockRefSchema = z
  .object({
    source: z.enum(['srd', 'saved_enemy']).nullable(),
    ref: z.string().nullable(),
    profile: z.record(z.unknown()).nullable().optional(),
  })
  .optional();

const NpcSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().optional(),
  status: z.string().optional(),
  factionId: z.string().uuid().optional(),
  locationId: z.string().uuid().optional(),
  notes: z.string().optional(),
  dmNotes: z.string().optional(),
  statBlock: StatBlockRefSchema,
});

// GET /v1/campaigns/:campaignId/npcs
router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');

  const { rows } = await query(
    `SELECT id AS "npcId", name, status, faction_id AS "factionId", location_id AS "locationId",
            stat_block_source AS "statBlockSource",
            stat_block_ref AS "statBlockRef",
            (stat_block_profile IS NOT NULL) AS "hasStatBlock",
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
  const { rows: [npc] } = await query<{ npcId: string; name: string; status: string }>(
    `INSERT INTO npcs (
       campaign_id, name, description, status, faction_id, location_id, notes, dm_notes,
       stat_block_source, stat_block_ref, stat_block_profile
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     RETURNING id AS "npcId", name, status`,
    [campaignId, body.name, body.description ?? null, body.status ?? 'alive',
     body.factionId ?? null, body.locationId ?? null, body.notes ?? null, body.dmNotes ?? null,
     body.statBlock?.source ?? null,
     body.statBlock?.ref ?? null,
     body.statBlock?.profile ?? null]
  );

  const { factionName, locationName } = await resolveNpcLookups(body.factionId ?? null, body.locationId ?? null);
  indexNpc({
    campaignId,
    npcId: npc.npcId,
    name: body.name,
    description: body.description ?? null,
    status: body.status ?? 'alive',
    notes: body.notes ?? null,
    dmNotes: body.dmNotes ?? null,
    factionName,
    locationName,
  });

  await emitTimelineEvent({
    campaignId,
    category: 'adventuring',
    eventType: 'npc_introduced',
    actor: { userId: req.user!.userId },
    visibility: 'dm_only',
    originatedVia: 'dm_direct',
    summary: `DM created NPC: ${body.name}`,
    data: { npcId: npc.npcId, factionId: body.factionId ?? null, locationId: body.locationId ?? null },
    refs: [{ entityType: 'npc', entityId: npc.npcId, label: body.name }],
  });

  res.status(201).json(npc);
});

// GET /v1/campaigns/:campaignId/npcs/:npcId
router.get('/:npcId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, npcId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');

  const { rows: [npc] } = await query(
    `SELECT id AS "npcId", name, description, status, faction_id AS "factionId",
            location_id AS "locationId", notes, dm_notes AS "dmNotes",
            stat_block_source AS "statBlockSource",
            stat_block_ref AS "statBlockRef",
            stat_block_profile AS "statBlockProfile"
     FROM npcs WHERE id = $1 AND campaign_id = $2`,
    [npcId, campaignId]
  );
  if (!npc) throw new AppError(404, 'NPC not found');

  if (role !== 'dm') {
    delete npc.dmNotes;
    delete npc.statBlockProfile;
  }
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
  statBlock:  StatBlockRefSchema,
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
  if (body.statBlock   !== undefined) {
    sets.push(`stat_block_source = $${i++}`); values.push(body.statBlock?.source ?? null);
    sets.push(`stat_block_ref = $${i++}`);    values.push(body.statBlock?.ref ?? null);
    if (body.statBlock?.profile !== undefined) {
      sets.push(`stat_block_profile = $${i++}`); values.push(body.statBlock.profile);
    }
  }

  if (sets.length === 1) throw new AppError(400, 'No fields to update');

  values.push(npcId, campaignId);
  const { rows: [npc] } = await query<{
    npcId: string;
    name: string;
    status: string;
    description: string | null;
    notes: string | null;
    dmNotes: string | null;
    factionId: string | null;
    locationId: string | null;
  }>(
    `UPDATE npcs SET ${sets.join(', ')}
     WHERE id = $${i} AND campaign_id = $${i + 1}
     RETURNING id AS "npcId", name, status, description, notes,
               dm_notes AS "dmNotes", faction_id AS "factionId", location_id AS "locationId"`,
    values
  );
  if (!npc) throw new AppError(404, 'NPC not found');

  const { factionName, locationName } = await resolveNpcLookups(npc.factionId, npc.locationId);
  indexNpc({
    campaignId,
    npcId: npc.npcId,
    name: npc.name,
    description: npc.description,
    status: npc.status,
    notes: npc.notes,
    dmNotes: npc.dmNotes,
    factionName,
    locationName,
  });

  await publish(campaignId, 'world.npc_updated', { npcId, ...body });

  // Status transitions (alive → dead, etc.) and renames are public; everything
  // else (notes, faction reorg, stat block tweaks) is DM-only context.
  const isStatusChange = body.status !== undefined;
  await emitTimelineEvent({
    campaignId,
    category: 'adventuring',
    eventType: isStatusChange ? 'npc_updated' : 'dm_note',
    actor: { userId: req.user!.userId },
    visibility: isStatusChange ? 'public' : 'dm_only',
    originatedVia: 'dm_direct',
    summary: isStatusChange
      ? `${npc.name} is now ${npc.status}.`
      : `DM updated ${npc.name}.`,
    data: { npcId, fields: Object.keys(body), status: npc.status },
    refs: [{ entityType: 'npc', entityId: npc.npcId, label: npc.name }],
  });

  res.json({ npcId: npc.npcId, name: npc.name, status: npc.status });
});

// DELETE /v1/campaigns/:campaignId/npcs/:npcId
router.delete('/:npcId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, npcId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  await query(`DELETE FROM npcs WHERE id = $1 AND campaign_id = $2`, [npcId, campaignId]);
  removeNpc(npcId);
  res.status(204).send();
});

export default router;
