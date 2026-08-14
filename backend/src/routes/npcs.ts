import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { getClient, query } from '../db/client';
import { assertRole } from './campaigns';
import { publish } from '../events';
import { reindexNpcFromDatabase, removeNpc } from '../services/campaignEmbeddingWrites';
import { reindexCharacter } from './characters';
import { emitTimelineEvent } from '../services/timeline';
import {
  arrayFromProfile,
  numberFromProfile,
  stringFromProfile,
  syncNpcStatBlockToLinkedCompanion,
} from '../services/npcCompanionSync';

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
            n.linked_character_id AS "linkedCharacterId",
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
      rows.map(({ dmNotesAvailable: _, combatBrief: __, ...r }) =>
        // Only party NPCs expose any stat-block info to players. For everyone
        // else, hide the fact stats exist and drop the SRD/saved-enemy ref.
        r.travelsWithParty
          ? r
          : { ...r, hasStatBlock: false, statBlockSource: null, statBlockRef: null }
      )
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
            travels_with_party AS "travelsWithParty",
            linked_character_id AS "linkedCharacterId"
     FROM npcs WHERE id = $1 AND campaign_id = $2`,
    [npcId, campaignId]
  );
  if (!npc) throw new AppError(404, 'NPC not found');

  if (role !== 'dm') {
    if (!npc.showInWorldRoster && !npc.travelsWithParty) {
      throw new AppError(404, 'NPC not found');
    }
    delete npc.dmNotes;
    // Combat stats are only visible to players when the NPC travels with the
    // party. For any other NPC, strip the stat block entirely (including the
    // SRD/saved-enemy reference, which would otherwise resolve to full stats).
    if (!npc.travelsWithParty) {
      delete npc.statBlockProfile;
      npc.statBlockSource = null;
      npc.statBlockRef = null;
      npc.hasStatBlock = false;
    }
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

const PromoteNpcSchema = z.object({
  assignedUserId: z.string().uuid().nullable().optional(),
});

// POST /v1/campaigns/:campaignId/npcs/:npcId/promote-to-party
router.post('/:npcId/promote-to-party', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, npcId } = req.params;
  const userId = req.user!.userId;
  await assertRole(userId, campaignId, 'dm');
  const body = PromoteNpcSchema.parse(req.body ?? {});

  if (body.assignedUserId) {
    const { rows: [member] } = await query<{ ok: number }>(
      `SELECT 1 AS ok
         FROM campaign_members
        WHERE campaign_id = $1 AND user_id = $2 AND role = 'player'`,
      [campaignId, body.assignedUserId]
    );
    if (!member) throw new AppError(400, 'Assigned user must be a player in this campaign');
  }

  const client = await getClient();
  try {
    await client.query('BEGIN');

    const { rows: [npc] } = await client.query<{
      npcId: string;
      name: string;
      notes: string | null;
      statBlockProfile: Record<string, unknown> | null;
      linkedCharacterId: string | null;
    }>(
      `SELECT id AS "npcId",
              name,
              notes,
              stat_block_profile AS "statBlockProfile",
              linked_character_id AS "linkedCharacterId"
         FROM npcs
        WHERE id = $1 AND campaign_id = $2
        FOR UPDATE`,
      [npcId, campaignId]
    );
    if (!npc) throw new AppError(404, 'NPC not found');

    const { rows: [existing] } = await client.query<{
      characterId: string;
      name: string;
      assignedUserId: string | null;
    }>(
      `SELECT id AS "characterId", name, assigned_user_id AS "assignedUserId"
         FROM characters
        WHERE campaign_id = $1
          AND (id = $2 OR linked_npc_id = $3)
        LIMIT 1`,
      [campaignId, npc.linkedCharacterId, npcId]
    );

    if (existing) {
      const assignedUserId =
        body.assignedUserId === undefined ? existing.assignedUserId : body.assignedUserId;
      const { rows: [updated] } = await client.query<{
        characterId: string;
        name: string;
        kind: string;
        linkedNpcId: string | null;
        assignedUserId: string | null;
      }>(
        `UPDATE characters
            SET kind = 'companion',
                linked_npc_id = $1,
                assigned_user_id = $2,
                updated_at = NOW()
          WHERE id = $3 AND campaign_id = $4
          RETURNING id AS "characterId",
                    name,
                    kind,
                    linked_npc_id AS "linkedNpcId",
                    assigned_user_id AS "assignedUserId"`,
        [npcId, assignedUserId, existing.characterId, campaignId]
      );
      await client.query(
        `UPDATE npcs
            SET linked_character_id = $1,
                travels_with_party = TRUE,
                show_in_world_roster = TRUE,
                updated_at = NOW()
          WHERE id = $2 AND campaign_id = $3`,
        [updated.characterId, npcId, campaignId]
      );
      await client.query('COMMIT');
      // Refresh companion sheet from the current NPC stat block (link may
      // already have existed with stale copied stats).
      await syncNpcStatBlockToLinkedCompanion(campaignId, npcId);
      await Promise.all([
        reindexCharacter(campaignId, updated.characterId),
        reindexNpcFromDatabase(campaignId, npcId),
      ]);
      res.json(updated);
      return;
    }

    const profile = npc.statBlockProfile;
    const hpMax = numberFromProfile(profile, ['hp_max', 'hpMax', 'hit_points', 'hitPoints'], 1);
    const hpCurrent = numberFromProfile(profile, ['hp_current', 'hpCurrent'], hpMax);
    const ac = numberFromProfile(profile, ['ac', 'armor_class', 'armorClass'], null);
    const speed = numberFromProfile(profile, ['speed'], 30);
    const initiative = numberFromProfile(profile, ['initiative_modifier', 'initiativeModifier'], 0);
    const race = stringFromProfile(profile, ['race', 'type', 'creatureType']);
    const attacks = arrayFromProfile(profile, ['attacks', 'actions']);

    const { rows: [created] } = await client.query<{
      characterId: string;
      name: string;
      kind: string;
      linkedNpcId: string | null;
      assignedUserId: string | null;
    }>(
      `INSERT INTO characters (
         campaign_id, owner_user_id, kind, linked_npc_id, assigned_user_id,
         name, class, level, race,
         str, dex, con, int, wis, cha,
         hp_current, hp_max, hp_temp, ac, speed, initiative_modifier, proficiency_bonus,
         attacks, notes
       )
       VALUES (
         $1, $2, 'companion', $3, $4,
         $5, $6, 1, $7,
         $8, $9, $10, $11, $12, $13,
         $14, $15, 0, $16, $17, $18, 2,
         $19::jsonb, $20
       )
       RETURNING id AS "characterId",
                 name,
                 kind,
                 linked_npc_id AS "linkedNpcId",
                 assigned_user_id AS "assignedUserId"`,
      [
        campaignId,
        userId,
        npcId,
        body.assignedUserId ?? null,
        npc.name,
        stringFromProfile(profile, ['class', 'classes']) ?? 'Companion',
        race,
        numberFromProfile(profile, ['str', 'strength'], 10),
        numberFromProfile(profile, ['dex', 'dexterity'], 10),
        numberFromProfile(profile, ['con', 'constitution'], 10),
        numberFromProfile(profile, ['int', 'intelligence'], 10),
        numberFromProfile(profile, ['wis', 'wisdom'], 10),
        numberFromProfile(profile, ['cha', 'charisma'], 10),
        hpCurrent,
        hpMax,
        ac,
        speed,
        initiative,
        JSON.stringify(attacks ?? []),
        npc.notes,
      ]
    );

    await client.query(
      `UPDATE npcs
          SET linked_character_id = $1,
              travels_with_party = TRUE,
              show_in_world_roster = TRUE,
              updated_at = NOW()
        WHERE id = $2 AND campaign_id = $3`,
      [created.characterId, npcId, campaignId]
    );

    await client.query('COMMIT');
    await Promise.all([
      reindexCharacter(campaignId, created.characterId),
      reindexNpcFromDatabase(campaignId, npcId),
    ]);
    res.status(201).json(created);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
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

  // Compare against the current row so re-saving an unchanged status (the
  // editor always sends status) does not emit a public "is now alive" event.
  const { rows: [before] } = await query<{ status: string; name: string }>(
    `SELECT status, name FROM npcs WHERE id = $1 AND campaign_id = $2`,
    [npcId, campaignId]
  );
  if (!before) throw new AppError(404, 'NPC not found');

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

  const shouldSyncCompanion =
    body.name !== undefined ||
    body.notes !== undefined ||
    body.statBlock !== undefined;
  const linkedCharacterId = shouldSyncCompanion
    ? await syncNpcStatBlockToLinkedCompanion(campaignId, npc.npcId)
    : null;

  await reindexNpcFromDatabase(campaignId, npc.npcId);

  await publish(campaignId, 'world.npc_updated', {
    npcId,
    linkedCharacterId,
    ...body,
  });

  // Status transitions (alive → dead, etc.) are public; everything else
  // (notes, faction reorg, stat block tweaks, re-saving the same status) is
  // DM-only context.
  const isStatusChange =
    body.status !== undefined && body.status !== before.status;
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

  res.json({
    npcId: npc.npcId,
    name: npc.name,
    status: npc.status,
    linkedCharacterId,
  });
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
