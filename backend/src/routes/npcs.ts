import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';
import { publish } from '../events';
import { reindexNpcFromDatabase, removeNpc } from '../services/campaignEmbeddingWrites';
import { emitTimelineEvent } from '../services/timeline';

const router = Router({ mergeParams: true });

const StatBlockRefSchema = z
  .object({
    source: z.enum(['srd', 'saved_enemy']).nullable().optional(),
    ref: z.string().nullable().optional(),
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
  showInWorldRoster: z.boolean().optional(),
  travelsWithParty: z.boolean().optional(),
});

// GET /v1/campaigns/:campaignId/npcs
router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const userId = req.user!.userId;
  const role = await assertRole(userId, campaignId, 'any');
  const isDm = role === 'dm';

  const { rows: [member] } = await query<{ characterId: string | null }>(
    `SELECT character_id AS "characterId"
       FROM campaign_members
      WHERE campaign_id = $1 AND user_id = $2`,
    [campaignId, userId]
  );
  const viewerCharacterId = member?.characterId ?? null;

  const visibility =
    role === 'dm'
      ? ''
      : ' AND (show_in_world_roster = TRUE OR travels_with_party = TRUE)';

  const { rows } = await query(
    `SELECT n.id AS "npcId", n.name, n.status, n.faction_id AS "factionId", n.location_id AS "locationId",
            n.stat_block_source AS "statBlockSource",
            n.stat_block_ref AS "statBlockRef",
            (n.stat_block_profile IS NOT NULL) AS "hasStatBlock",
            (n.dm_notes IS NOT NULL) AS "dmNotesAvailable",
            n.show_in_world_roster AS "showInWorldRoster",
            n.travels_with_party AS "travelsWithParty",
            CASE
              WHEN n.stat_block_profile IS NOT NULL AND jsonb_typeof(n.stat_block_profile) = 'object'
              THEN NULLIF(TRIM(BOTH ' · ' FROM CONCAT_WS(' · ',
                CASE WHEN n.stat_block_profile ? 'ac'
                  THEN CONCAT('AC ', n.stat_block_profile->>'ac') END,
                CASE WHEN n.stat_block_profile ? 'hp_current'
                  THEN CONCAT('HP ', n.stat_block_profile->>'hp_current', '/', COALESCE(n.stat_block_profile->>'hp_max', n.stat_block_profile->>'hpMax', '?'))
                  WHEN n.stat_block_profile ? 'hp_max' OR n.stat_block_profile ? 'hpMax'
                  THEN CONCAT('HP ', COALESCE(n.stat_block_profile->>'hp_max', n.stat_block_profile->>'hpMax', '?')) END
              )), '')
              ELSE NULL
            END AS "combatBrief",
            (
              SELECT string_agg(
                CONCAT(
                  CASE WHEN d.character_id IS NULL THEN 'Party' ELSE COALESCE(c.name, 'PC') END,
                  ': ',
                  initcap(replace(d.disposition::text, '_', ' '))
                ),
                ' · '
                ORDER BY d.character_id NULLS FIRST, c.name ASC NULLS LAST
              )
              FROM npc_dispositions d
              LEFT JOIN characters c ON c.id = d.character_id AND c.campaign_id = n.campaign_id
              WHERE d.npc_id = n.id
                AND ($2::boolean OR d.character_id IS NULL OR d.character_id = $3::uuid)
            ) AS "dispositionSummary"
     FROM npcs n WHERE n.campaign_id = $1${visibility} ORDER BY n.name`,
    [campaignId, isDm, viewerCharacterId]
  );
  if (role === 'dm') {
    res.json(rows);
  } else {
    res.json(
      rows.map(({ dmNotesAvailable: _, combatBrief: __, ...r }) => r)
    );
  }
});

// POST /v1/campaigns/:campaignId/npcs
router.post('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const body = NpcSchema.parse(req.body);
  const showWorld = body.showInWorldRoster ?? false;
  const travels = body.travelsWithParty ?? false;
  const showInWorldRoster = travels ? true : showWorld;

  const { rows: [npc] } = await query<{ npcId: string; name: string; status: string }>(
    `INSERT INTO npcs (
       campaign_id, name, description, status, faction_id, location_id, notes, dm_notes,
       stat_block_source, stat_block_ref, stat_block_profile,
       show_in_world_roster, travels_with_party
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     RETURNING id AS "npcId", name, status`,
    [campaignId, body.name, body.description ?? null, body.status ?? 'alive',
     body.factionId ?? null, body.locationId ?? null, body.notes ?? null, body.dmNotes ?? null,
     body.statBlock?.source ?? null,
     body.statBlock?.ref ?? null,
     body.statBlock?.profile ?? null,
     showInWorldRoster,
     travels]
  );

  await reindexNpcFromDatabase(campaignId, npc.npcId);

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
  const userId = req.user!.userId;
  const role = await assertRole(userId, campaignId, 'any');

  const { rows: [npc] } = await query(
    `SELECT id AS "npcId", name, description, status, faction_id AS "factionId",
            location_id AS "locationId", notes, dm_notes AS "dmNotes",
            stat_block_source AS "statBlockSource",
            stat_block_ref AS "statBlockRef",
            stat_block_profile AS "statBlockProfile",
            (stat_block_profile IS NOT NULL AND stat_block_profile != 'null'::jsonb) AS "hasStatBlock",
            show_in_world_roster AS "showInWorldRoster",
            travels_with_party AS "travelsWithParty"
     FROM npcs WHERE id = $1 AND campaign_id = $2`,
    [npcId, campaignId]
  );
  if (!npc) throw new AppError(404, 'NPC not found');

  if (role !== 'dm') {
    if (!npc.showInWorldRoster && !npc.travelsWithParty) {
      throw new AppError(404, 'NPC not found');
    }
    delete npc.dmNotes;
    delete npc.statBlockProfile;
  }

  const isDm = role === 'dm';
  const { rows: [member] } = await query<{ characterId: string | null }>(
    `SELECT character_id AS "characterId"
       FROM campaign_members
      WHERE campaign_id = $1 AND user_id = $2`,
    [campaignId, userId]
  );
  const viewerCharacterId = member?.characterId ?? null;

  const { rows: dispositions } = await query<{
    characterId: string | null;
    characterName: string | null;
    disposition: string;
    updatedAt: string;
  }>(
    `SELECT d.character_id AS "characterId",
            c.name AS "characterName",
            d.disposition,
            d.updated_at AS "updatedAt"
       FROM npc_dispositions d
       LEFT JOIN characters c ON c.id = d.character_id AND c.campaign_id = $2
      WHERE d.npc_id = $1
        AND ($3 OR d.character_id IS NULL OR d.character_id = $4)
      ORDER BY d.character_id NULLS FIRST, c.name ASC NULLS LAST`,
    [npcId, campaignId, isDm, viewerCharacterId]
  );

  res.json({ ...npc, dispositions });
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
  showInWorldRoster: z.boolean().optional(),
  travelsWithParty: z.boolean().optional(),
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

  if (body.travelsWithParty === true) {
    sets.push(`travels_with_party = $${i++}`);
    values.push(true);
    sets.push(`show_in_world_roster = TRUE`);
  } else {
    if (body.travelsWithParty === false) {
      sets.push(`travels_with_party = $${i++}`);
      values.push(false);
    }
    if (body.showInWorldRoster !== undefined) {
      sets.push(`show_in_world_roster = $${i++}`);
      values.push(body.showInWorldRoster);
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

  await reindexNpcFromDatabase(campaignId, npc.npcId);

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
