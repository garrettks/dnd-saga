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

const CharacterPatchSchema = z.object({
  name:      z.string().min(1).max(100).optional(),
  level:     z.number().int().min(1).max(20).optional(),
  hpCurrent: z.number().int().optional(),
  hpTemp:    z.number().int().min(0).optional(),
  hpMax:     z.number().int().min(1).optional(),
  ac:        z.number().int().optional(),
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

  const body = CharacterPatchSchema.parse(req.body);
  const sets: string[] = ['updated_at = NOW()'];
  const values: unknown[] = [];
  let i = 1;

  if (body.name      !== undefined) { sets.push(`name = $${i++}`);       values.push(body.name); }
  if (body.level     !== undefined) { sets.push(`level = $${i++}`);      values.push(body.level); }
  if (body.hpCurrent !== undefined) { sets.push(`hp_current = $${i++}`); values.push(body.hpCurrent); }
  if (body.hpTemp    !== undefined) { sets.push(`hp_temp = $${i++}`);    values.push(body.hpTemp); }
  if (body.hpMax     !== undefined) { sets.push(`hp_max = $${i++}`);     values.push(body.hpMax); }
  if (body.ac        !== undefined) { sets.push(`ac = $${i++}`);         values.push(body.ac); }

  if (sets.length === 1) throw new AppError(400, 'No fields to update');

  values.push(characterId, campaignId);
  const { rows: [updated] } = await query(
    `UPDATE characters SET ${sets.join(', ')}
     WHERE id = $${i} AND campaign_id = $${i + 1}
     RETURNING id AS "characterId", name, level,
               hp_current AS "hpCurrent", hp_temp AS "hpTemp", hp_max AS "hpMax", ac`,
    values
  );

  await publish(campaignId, 'character.resources_updated', {
    characterId,
    hpCurrent: updated.hpCurrent,
    hpTemp:    updated.hpTemp,
    hpMax:     updated.hpMax,
    ac:        updated.ac,
  });

  res.json(updated);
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

// ---------------------------------------------------------------------------
// DDB sync helpers (FR-03)
// ---------------------------------------------------------------------------

interface DdbAbilityScore { value: number }
interface DdbModifier { subType: string; value: number; }
interface DdbSpell {
  definition: {
    name: string; level: number; concentration: boolean;
    spellGroups?: Array<{ slug?: string }>;
  };
  prepared: boolean;
}
interface DdbItem {
  definition: { name: string; slug?: string; weight?: number; };
  quantity: number; equipped: boolean;
}
interface DdbCharacterData {
  id: number;
  name: string;
  baseHitPoints: number;
  overrideHitPoints: number | null;
  removedHitPoints: number;
  temporaryHitPoints: number | null;
  armorClass: number;
  initiative: number;
  speed: { walk: number };
  race: { fullName: string };
  background: { definition: { name: string } } | null;
  stats: DdbAbilityScore[];                    // [str,dex,con,int,wis,cha]
  bonusStats: DdbAbilityScore[];
  overrideStats: DdbAbilityScore[];
  modifiers: { class?: DdbModifier[]; race?: DdbModifier[]; background?: DdbModifier[]; feat?: DdbModifier[]; };
  classes: Array<{ level: number; subclassDefinition?: { name: string }; definition: { name: string } }>;
  currencies: { cp: number; sp: number; ep: number; gp: number; pp: number };
  spells: { class?: DdbSpell[]; known?: DdbSpell[] };
  inventory: DdbItem[];
  classSpells?: Array<{ spells: DdbSpell[] }>;
}

function resolveAbility(base: DdbAbilityScore[], bonus: DdbAbilityScore[], override: DdbAbilityScore[], idx: number): number {
  if (override[idx]?.value) return override[idx].value;
  return (base[idx]?.value ?? 10) + (bonus[idx]?.value ?? 0);
}

function mapDdbToCharacter(d: DdbCharacterData) {
  const str = resolveAbility(d.stats, d.bonusStats, d.overrideStats, 0);
  const dex = resolveAbility(d.stats, d.bonusStats, d.overrideStats, 1);
  const con = resolveAbility(d.stats, d.bonusStats, d.overrideStats, 2);
  const int = resolveAbility(d.stats, d.bonusStats, d.overrideStats, 3);
  const wis = resolveAbility(d.stats, d.bonusStats, d.overrideStats, 4);
  const cha = resolveAbility(d.stats, d.bonusStats, d.overrideStats, 5);

  const primaryClass = d.classes?.[0];
  const level = d.classes?.reduce((sum, c) => sum + c.level, 0) ?? 1;
  const cls   = primaryClass?.definition.name ?? 'Unknown';
  const subclass = primaryClass?.subclassDefinition?.name ?? null;

  const hpMax     = d.overrideHitPoints ?? d.baseHitPoints;
  const hpCurrent = Math.max(0, hpMax - (d.removedHitPoints ?? 0));
  const hpTemp    = d.temporaryHitPoints ?? 0;
  const ac        = d.armorClass;
  const speed     = d.speed?.walk ?? null;
  const initiativeMod = Math.floor((dex - 10) / 2);

  // Proficiency bonus by total level
  const proficiencyBonus = Math.ceil(1 + level / 4);

  // Collect all spells
  const allSpells: DdbSpell[] = [
    ...(d.spells?.class ?? []),
    ...(d.spells?.known ?? []),
    ...(d.classSpells?.flatMap((cs) => cs.spells) ?? []),
  ];
  const spells = allSpells.map((s) => ({
    name: s.definition.name,
    slug: s.definition.spellGroups?.[0]?.slug ?? s.definition.name.toLowerCase().replace(/\s+/g, '-'),
    level: s.definition.level,
    prepared: s.prepared,
    concentration: s.definition.concentration,
  }));

  const inventory = (d.inventory ?? []).map((it) => ({
    itemId:   crypto.randomUUID(),
    name:     it.definition.name,
    slug:     it.definition.slug ?? null,
    quantity: it.quantity,
    weight:   it.definition.weight ?? null,
    equipped: it.equipped,
  }));

  const currency = d.currencies ?? { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 };

  return {
    name: d.name,
    class: cls,
    subclass,
    level,
    race: d.race?.fullName ?? null,
    background: d.background?.definition?.name ?? null,
    str, dex, con, int: int, wis, cha,
    hpCurrent, hpMax, hpTemp, ac, speed,
    initiative_modifier: initiativeMod,
    proficiency_bonus: proficiencyBonus,
    spells: JSON.stringify(spells),
    inventory: JSON.stringify(inventory),
    currency: JSON.stringify(currency),
  };
}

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

  // Fetch from unofficial DDB endpoint (unauthenticated, server-side to avoid CORS)
  const ddbUrl = `https://character-service.dndbeyond.com/character/v5/character/${character.ddb_character_id}`;
  let ddbRaw: DdbCharacterData;
  try {
    const ddbRes = await fetch(ddbUrl, {
      headers: { 'Accept': 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!ddbRes.ok) throw new Error(`DDB returned ${ddbRes.status}`);
    const json = await ddbRes.json() as { data: DdbCharacterData };
    ddbRaw = json.data;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Unknown error';
    throw new AppError(502, `Failed to fetch from D&D Beyond: ${msg}`);
  }

  const mapped = mapDdbToCharacter(ddbRaw);

  const { rows: [updated] } = await query(
    `UPDATE characters SET
       name = $1, class = $2, subclass = $3, level = $4,
       race = $5, background = $6,
       str = $7, dex = $8, con = $9, int = $10, wis = $11, cha = $12,
       hp_current = $13, hp_max = $14, hp_temp = $15, ac = $16, speed = $17,
       initiative_modifier = $18, proficiency_bonus = $19,
       spells = $20::jsonb, inventory = $21::jsonb, currency = $22::jsonb,
       raw_ddb_json = $23::jsonb, last_synced_at = NOW(), updated_at = NOW()
     WHERE id = $24 AND campaign_id = $25
     RETURNING id AS "characterId", name, class, level, hp_current AS "hpCurrent",
               hp_max AS "hpMax", ac, last_synced_at AS "lastSyncedAt"`,
    [
      mapped.name, mapped.class, mapped.subclass, mapped.level,
      mapped.race, mapped.background,
      mapped.str, mapped.dex, mapped.con, mapped.int, mapped.wis, mapped.cha,
      mapped.hpCurrent, mapped.hpMax, mapped.hpTemp, mapped.ac, mapped.speed,
      mapped.initiative_modifier, mapped.proficiency_bonus,
      mapped.spells, mapped.inventory, mapped.currency,
      JSON.stringify(ddbRaw),
      characterId, campaignId,
    ]
  );

  await publish(campaignId, 'character.resources_updated', {
    characterId, source: 'ddb_sync',
  });

  res.json(updated);
});

export default router;
