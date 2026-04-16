import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';
import { publish } from '../events';

const router = Router({ mergeParams: true });

// GET /v1/campaigns/:campaignId/characters
router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const { userId } = req.user!;
  const role = await assertRole(userId, campaignId, 'any');

  const { rows } = await query(
    `SELECT id AS "characterId", name, class, level,
            hp_current AS "hpCurrent", hp_max AS "hpMax", owner_user_id AS "ownerId"
     FROM characters WHERE campaign_id = $1`,
    [campaignId]
  );

  // Players cannot see enemy HP — redact for non-DM
  const characters = role === 'dm'
    ? rows
    : rows.map((c) => (c.ownerId === userId ? c : { ...c, hpCurrent: null, hpMax: null }));

  res.json(characters);
});

const CreateCharacterSchema = z.object({
  name: z.string().min(1).max(100),
  class: z.string().min(1).max(50),
  subclass: z.string().optional(),
  level: z.number().int().min(1).max(20).default(1),
  hpMax: z.number().int().min(1).optional(),
  ac: z.number().int().optional(),
  ddbCharacterId: z.string().optional(),
});

// POST /v1/campaigns/:campaignId/characters
router.post('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const { userId } = req.user!;
  await assertRole(userId, campaignId, 'any');

  const body = CreateCharacterSchema.parse(req.body);
  const { rows: [character] } = await query(
    `INSERT INTO characters (campaign_id, owner_user_id, name, class, subclass, level, hp_current, hp_max, ac, ddb_character_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8, $9)
     RETURNING id AS "characterId", name, class, level, hp_current AS "hpCurrent", hp_max AS "hpMax"`,
    [campaignId, userId, body.name, body.class, body.subclass ?? null,
     body.level, body.hpMax ?? null, body.ac ?? null, body.ddbCharacterId ?? null]
  );
  res.status(201).json(character);
});

// GET /v1/campaigns/:campaignId/characters/:characterId
router.get('/:characterId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  const { userId } = req.user!;
  const role = await assertRole(userId, campaignId, 'any');

  const { rows: [character] } = await query(
    `SELECT * FROM characters WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!character) throw new AppError(404, 'Character not found');

  // Only owner or DM gets full detail
  if (role !== 'dm' && character.owner_user_id !== userId) {
    const { id, name, class: cls, level, hp_current, hp_max, ac } = character;
    return res.json({ characterId: id, name, class: cls, level, hpCurrent: hp_current, hpMax: hp_max, ac });
  }

  res.json(character);
});

// PATCH /v1/campaigns/:campaignId/characters/:characterId
router.patch('/:characterId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  const { userId } = req.user!;
  const role = await assertRole(userId, campaignId, 'any');

  const { rows: [character] } = await query(
    `SELECT owner_user_id FROM characters WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!character) throw new AppError(404, 'Character not found');
  if (role !== 'dm' && character.owner_user_id !== userId) throw new AppError(403, 'Not your character');

  // TODO: Build dynamic SET clause from allowed fields
  res.status(501).json({ error: 'Not implemented — build PATCH logic per field set' });
});

// DELETE /v1/campaigns/:campaignId/characters/:characterId
router.delete('/:characterId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  await query(`DELETE FROM characters WHERE id = $1 AND campaign_id = $2`, [characterId, campaignId]);
  res.status(204).send();
});

const ResourcesSchema = z.object({
  spellSlots: z.record(z.string(), z.number().int().min(0)).optional(),
  features: z.array(z.object({
    featureName: z.string(),
    usesRemaining: z.number().int().min(0),
  })).optional(),
});

// PATCH /v1/campaigns/:campaignId/characters/:characterId/resources
router.patch('/:characterId/resources', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  const { userId } = req.user!;
  const role = await assertRole(userId, campaignId, 'any');

  const { rows: [character] } = await query(
    `SELECT owner_user_id FROM characters WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!character) throw new AppError(404, 'Character not found');
  if (role !== 'dm' && character.owner_user_id !== userId) throw new AppError(403, 'Not your character');

  const body = ResourcesSchema.parse(req.body);
  const sets: string[] = ['updated_at = NOW()'];
  const values: unknown[] = [];
  let i = 1;
  if (body.spellSlots !== undefined) { sets.push(`spell_slots = $${i++}`); values.push(JSON.stringify(body.spellSlots)); }
  if (body.features !== undefined)   { sets.push(`features = $${i++}`); values.push(JSON.stringify(body.features)); }

  values.push(characterId);
  const { rows: [updated] } = await query(
    `UPDATE characters SET ${sets.join(', ')} WHERE id = $${i}
     RETURNING id AS "characterId", spell_slots AS "spellSlots", features, updated_at AS "updatedAt"`,
    values
  );

  await publish(campaignId, 'character.resources_updated', {
    characterId,
    spellSlots: updated.spellSlots,
    features: updated.features,
  });

  res.json(updated);
});

// POST /v1/campaigns/:campaignId/characters/:characterId/sync
router.post('/:characterId/sync', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  const { userId } = req.user!;
  await assertRole(userId, campaignId, 'any');

  const { rows: [character] } = await query(
    `SELECT owner_user_id, ddb_character_id FROM characters WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!character) throw new AppError(404, 'Character not found');
  if (character.owner_user_id !== userId) throw new AppError(403, 'Can only sync your own character');
  if (!character.ddb_character_id) throw new AppError(400, 'Character has no D&D Beyond ID');

  // TODO: Fetch from DDB, map fields, persist
  // const ddbData = await fetchFromDDB(character.ddb_character_id);
  // const mapped = mapDDBToCharacter(ddbData);
  // await query(`UPDATE characters SET ... WHERE id = $1`, [..., characterId]);
  res.status(501).json({ error: 'DDB sync not yet implemented' });
});

export default router;
