import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import type { PoolClient } from 'pg';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query, getClient } from '../db/client';
import { assertRole } from './campaigns';
import { mapDdbToCharacter, type DdbCharacterData } from '../services/ddb';
import { reindexCharacter } from './characters';
import { removeCharacter } from '../services/campaignEmbeddingWrites';

// mergeParams: true gives access to :campaignId from the parent router
const router = Router({ mergeParams: true });

// GET /v1/campaigns/:campaignId/members
router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { rows } = await query(
    `SELECT
       u.id            AS "userId",
       u.display_name  AS "displayName",
       cm.role,
       cm.character_id AS "characterId",
       ch.name         AS "characterName",
       cm.joined_at    AS "joinedAt"
     FROM campaign_members cm
     JOIN users u ON cm.user_id = u.id
     LEFT JOIN characters ch ON cm.character_id = ch.id
     WHERE cm.campaign_id = $1`,
    [campaignId]
  );
  res.json(rows);
});

const RoleSchema = z.object({ role: z.literal('dm') });

// PATCH /v1/campaigns/:campaignId/members/:userId/role
router.patch('/:userId/role', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, userId: targetUserId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  RoleSchema.parse(req.body);

  // Check target is a member
  const { rows: [target] } = await query(
    `SELECT user_id FROM campaign_members WHERE campaign_id = $1 AND user_id = $2`,
    [campaignId, targetUserId]
  );
  if (!target) throw new AppError(404, 'Member not found');

  // Invariant: a DM never has a linked character. When promoting a player
  // to DM, detach (and delete) any character bound to their member row so
  // they can't appear in party listings, the rest screen, or includeParty
  // encounter setup. Old DM stays without a character_id.
  const client = await getClient();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE campaign_members SET role = 'player' WHERE campaign_id = $1 AND user_id = $2`,
      [campaignId, req.user!.userId]
    );

    const { rows: [promoted] } = await client.query<{ character_id: string | null }>(
      `SELECT character_id FROM campaign_members WHERE campaign_id = $1 AND user_id = $2`,
      [campaignId, targetUserId]
    );
    await client.query(
      `UPDATE campaign_members SET role = 'dm', character_id = NULL WHERE campaign_id = $1 AND user_id = $2`,
      [campaignId, targetUserId]
    );
    if (promoted?.character_id) {
      await client.query(
        `DELETE FROM characters WHERE id = $1 AND campaign_id = $2`,
        [promoted.character_id, campaignId]
      );
      removeCharacter(promoted.character_id);
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  res.status(204).send();
});

// DELETE /v1/campaigns/:campaignId/members/:userId
router.delete('/:userId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, userId: targetUserId } = req.params;
  const callerId = req.user!.userId;
  const callerRole = await assertRole(callerId, campaignId, 'any');

  // A player can only remove themselves; DM can remove anyone except themselves
  if (callerId !== targetUserId && callerRole !== 'dm') {
    throw new AppError(403, 'Cannot remove another member');
  }
  if (callerId === targetUserId && callerRole === 'dm') {
    throw new AppError(400, 'DM cannot leave — transfer the role first');
  }

  await query(`DELETE FROM campaign_members WHERE campaign_id = $1 AND user_id = $2`, [campaignId, targetUserId]);
  res.status(204).send();
});

const LinkCharacterSchema = z.object({
  ddbUrl: z.string().min(1).optional(),
  // Optional source character to import inventory + currency from when the
  // new character is first linked. The server verifies ownership before copying.
  importFromCharacterId: z.string().uuid().optional(),
});

const EMPTY_CURRENCY = { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 };

function parseCurrency(value: unknown): typeof EMPTY_CURRENCY {
  let raw: unknown = value;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { return { ...EMPTY_CURRENCY }; }
  }
  if (!raw || typeof raw !== 'object') return { ...EMPTY_CURRENCY };
  const o = raw as Record<string, unknown>;
  return {
    cp: Number(o.cp) || 0,
    sp: Number(o.sp) || 0,
    ep: Number(o.ep) || 0,
    gp: Number(o.gp) || 0,
    pp: Number(o.pp) || 0,
  };
}

function currencyTotal(c: typeof EMPTY_CURRENCY): number {
  return c.cp + c.sp + c.ep + c.gp + c.pp;
}

// App currency is the source of truth (same as inventory). DDB starting gold
// is only a fallback for a brand-new character with no prior campaign sheet.
async function resolveCurrencyForNewCharacter(
  client: PoolClient,
  opts: {
    ownerUserId: string;
    ddbCharacterId: string;
    importFromCharacterId?: string;
    ddbFallback: string;
  }
): Promise<string> {
  if (opts.importFromCharacterId) {
    const { rows: [src] } = await client.query<{ currency: unknown }>(
      `SELECT currency FROM characters WHERE id = $1 AND owner_user_id = $2`,
      [opts.importFromCharacterId, opts.ownerUserId]
    );
    if (src) return JSON.stringify(parseCurrency(src.currency));
  }

  const { rows: [prior] } = await client.query<{ currency: unknown }>(
    `SELECT currency FROM characters
      WHERE owner_user_id = $1
        AND ddb_character_id = $2
        AND currency IS NOT NULL
      ORDER BY updated_at DESC
      LIMIT 1`,
    [opts.ownerUserId, opts.ddbCharacterId]
  );
  if (prior?.currency) {
    const parsed = parseCurrency(prior.currency);
    if (currencyTotal(parsed) > 0) return JSON.stringify(parsed);
  }

  return opts.ddbFallback;
}

// Copies the source character's inventory into the target character. Returns
// the number of items copied, or null if no copy occurred (no source items,
// target already has items, or source not owned by `requiredOwnerUserId`).
//
// Behavior:
//  - Source must be owned by `requiredOwnerUserId` (throws 403 otherwise).
//  - Source and target must differ.
//  - We refuse to overwrite a target that already has items so subsequent
//    re-link/sync operations don't silently wipe player edits.
//  - Each copied item gets a fresh itemId so the two inventories remain
//    independently editable in their respective campaigns.
async function copyInventoryBetweenCharacters(
  client: PoolClient,
  sourceCharacterId: string,
  targetCharacterId: string,
  requiredOwnerUserId: string
): Promise<number | null> {
  if (sourceCharacterId === targetCharacterId) return null;

  const sourceRes = await client.query<{
    ownerUserId: string;
    inventory: unknown;
  }>(
    `SELECT owner_user_id AS "ownerUserId", inventory
       FROM characters
      WHERE id = $1`,
    [sourceCharacterId]
  );
  const source = sourceRes.rows[0];
  if (!source) throw new AppError(404, 'Source character not found');
  if (source.ownerUserId !== requiredOwnerUserId) {
    throw new AppError(403, 'You can only import inventory from characters you own');
  }

  const sourceItems = Array.isArray(source.inventory)
    ? (source.inventory as Array<Record<string, unknown>>)
    : [];
  if (sourceItems.length === 0) return 0;

  const targetRes = await client.query<{ inventory: unknown }>(
    `SELECT inventory FROM characters WHERE id = $1`,
    [targetCharacterId]
  );
  const targetItems = Array.isArray(targetRes.rows[0]?.inventory)
    ? (targetRes.rows[0]!.inventory as unknown[])
    : [];
  if (targetItems.length > 0) return null;

  const cloned = sourceItems.map((item) => ({
    ...item,
    itemId: crypto.randomUUID(),
  }));

  await client.query(
    `UPDATE characters
        SET inventory = $1::jsonb,
            updated_at = NOW()
      WHERE id = $2`,
    [JSON.stringify(cloned), targetCharacterId]
  );

  return cloned.length;
}

// Extract numeric character ID from a DDB URL or bare ID string
function extractDdbId(input: string): string {
  const match = input.match(/\/characters?\/(\d+)/i) ?? input.match(/^(\d+)$/);
  if (!match) throw new AppError(400, 'Could not parse a character ID from that URL. Paste the full D&D Beyond character URL.');
  return match[1];
}

async function fetchDdbCharacter(ddbId: string): Promise<DdbCharacterData> {
  try {
    const res = await fetch(
      `https://character-service.dndbeyond.com/character/v5/character/${ddbId}`,
      { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) }
    );
    if (res.status === 401 || res.status === 403) {
      throw new AppError(
        400,
        'D&D Beyond denied access to that character URL (403). Make sure the character is public and try again.'
      );
    }
    if (!res.ok) throw new Error(`DDB returned ${res.status}`);
    const json = await res.json() as { data: DdbCharacterData };
    return json.data;
  } catch (err) {
    if (err instanceof AppError) throw err;
    const msg = err instanceof Error ? err.message : 'Unknown error';
    throw new AppError(502, `Failed to fetch from D&D Beyond: ${msg}`);
  }
}

async function resolveDdbUrl(userId: string, suppliedUrl?: string): Promise<string> {
  if (suppliedUrl?.trim()) return suppliedUrl.trim();
  const { rows: [profile] } = await query<{ defaultDdbUrl: string | null }>(
    `SELECT default_ddb_url AS "defaultDdbUrl" FROM users WHERE id = $1`,
    [userId]
  );
  if (!profile?.defaultDdbUrl) {
    throw new AppError(400, 'No D&D Beyond URL provided and no default URL is saved on your profile.');
  }
  return profile.defaultDdbUrl;
}

// POST /v1/campaigns/:campaignId/members/:userId/character
// DM links a player's D&D Beyond character URL. Fetches data immediately and
// stores the ID so DM or player can re-sync any time.
router.post('/:userId/character', requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  const { campaignId, userId: targetUserId } = req.params;
  if (targetUserId === 'me') {
    return next('route');
  }
  await assertRole(req.user!.userId, campaignId, 'dm');

  const { rows: [member] } = await query<{ role: 'dm' | 'player' }>(
    `SELECT role FROM campaign_members WHERE campaign_id = $1 AND user_id = $2`,
    [campaignId, targetUserId]
  );
  if (!member) throw new AppError(404, 'Member not found');
  if (member.role === 'dm') {
    throw new AppError(400, 'A DM cannot have a linked character. Transfer the DM role first.');
  }

  const { ddbUrl, importFromCharacterId } = LinkCharacterSchema.parse(req.body);
  const ddbId = extractDdbId(await resolveDdbUrl(targetUserId, ddbUrl));
  const ddbRaw = await fetchDdbCharacter(ddbId);

  const mapped = mapDdbToCharacter(ddbRaw);

  const client = await getClient();
  let copiedItemCount: number | null = null;
  try {
    await client.query('BEGIN');

    // Upsert: if the member already has a character, replace it
    const { rows: [existing] } = await client.query(
      `SELECT character_id FROM campaign_members WHERE campaign_id = $1 AND user_id = $2`,
      [campaignId, targetUserId]
    );

    let characterId: string;

    // NOTE: `inventory` and `currency` are intentionally omitted from UPDATE.
    // Both are owned by the app (characterPersonal / worldActions). DDB never
    // overwrites them on re-link or sync. New characters still seed currency
    // from DDB as a fallback, then prefer gold from a previous campaign sheet.
    if (existing?.character_id) {
      const { rows: [updated] } = await client.query(
        `UPDATE characters SET
           name=$1, class=$2, subclass=$3, level=$4,
           race=$5, background=$6,
           str=$7, dex=$8, con=$9, int=$10, wis=$11, cha=$12,
           hp_current=$13, hp_max=$14, hp_temp=$15, ac=$16, speed=$17,
           initiative_modifier=$18, proficiency_bonus=$19,
           speeds=$20::jsonb, senses=$21::jsonb,
           passive_perception=$22, passive_insight=$23, passive_investigation=$24,
           hit_dice=$25::jsonb, death_save_successes=$26, death_save_failures=$27,
           damage_resistances=$28::text[], damage_immunities=$29::text[], damage_vulnerabilities=$30::text[],
           condition_immunities=$31::text[], active_conditions=$32::text[], inspiration=$33,
           spellcasting=$34::jsonb, attacks=$35::jsonb,
           spell_slots=$36::jsonb, spell_slots_max=$37::jsonb,
           spells=$38::jsonb, saving_throws=$39::jsonb, skills=$40::jsonb,
           traits=$41::jsonb, proficiencies=$42::jsonb,
           multiclass=$43::jsonb, personality=$44::jsonb,
           raw_ddb_json=$45::jsonb, ddb_character_id=$46,
           last_synced_at=NOW(), updated_at=NOW()
         WHERE id=$47
         RETURNING id AS "characterId"`,
        [
          mapped.name, mapped.class, mapped.subclass, mapped.level,
          mapped.race, mapped.background,
          mapped.str, mapped.dex, mapped.con, mapped.int, mapped.wis, mapped.cha,
          mapped.hpCurrent, mapped.hpMax, mapped.hpTemp, mapped.ac, mapped.speed,
          mapped.initiative_modifier, mapped.proficiency_bonus,
          mapped.speeds, mapped.senses,
          mapped.passive_perception, mapped.passive_insight, mapped.passive_investigation,
          mapped.hit_dice, mapped.death_save_successes, mapped.death_save_failures,
          mapped.damage_resistances, mapped.damage_immunities, mapped.damage_vulnerabilities,
          mapped.condition_immunities, mapped.active_conditions, mapped.inspiration,
          mapped.spellcasting, mapped.attacks,
          mapped.spell_slots, mapped.spell_slots_max,
          mapped.spells, mapped.saving_throws, mapped.skills,
          mapped.traits, mapped.proficiencies, mapped.multiclass, mapped.personality,
          JSON.stringify(ddbRaw), ddbId,
          existing.character_id,
        ]
      );
      characterId = updated.characterId;
    } else {
      const currencyJson = await resolveCurrencyForNewCharacter(client, {
        ownerUserId: targetUserId,
        ddbCharacterId: ddbId,
        importFromCharacterId,
        ddbFallback: mapped.currency,
      });
      const { rows: [created] } = await client.query(
        `INSERT INTO characters
           (campaign_id, owner_user_id, name, class, subclass, level,
            race, background, str, dex, con, int, wis, cha,
            hp_current, hp_max, hp_temp, ac, speed,
            initiative_modifier, proficiency_bonus,
           speeds, senses, passive_perception, passive_insight, passive_investigation,
           hit_dice, death_save_successes, death_save_failures,
           damage_resistances, damage_immunities, damage_vulnerabilities,
           condition_immunities, active_conditions, inspiration,
           spellcasting, attacks, spell_slots, spell_slots_max,
           spells, saving_throws, skills, currency,
           traits, proficiencies, multiclass, personality,
           raw_ddb_json, ddb_character_id, last_synced_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,
                 $15,$16,$17,$18,$19,$20,$21,$22::jsonb,$23::jsonb,$24,$25,$26,
                 $27::jsonb,$28,$29,$30::text[],$31::text[],$32::text[],$33::text[],$34::text[],$35,
                 $36::jsonb,$37::jsonb,$38::jsonb,$39::jsonb,
                 $40::jsonb,$41::jsonb,$42::jsonb,$43::jsonb,
                 $44::jsonb,$45::jsonb,$46::jsonb,$47::jsonb,
                 $48::jsonb,$49,NOW())
         RETURNING id AS "characterId"`,
        [
          campaignId, targetUserId,
          mapped.name, mapped.class, mapped.subclass, mapped.level,
          mapped.race, mapped.background,
          mapped.str, mapped.dex, mapped.con, mapped.int, mapped.wis, mapped.cha,
          mapped.hpCurrent, mapped.hpMax, mapped.hpTemp, mapped.ac, mapped.speed,
          mapped.initiative_modifier, mapped.proficiency_bonus,
          mapped.speeds, mapped.senses, mapped.passive_perception, mapped.passive_insight, mapped.passive_investigation,
          mapped.hit_dice, mapped.death_save_successes, mapped.death_save_failures,
          mapped.damage_resistances, mapped.damage_immunities, mapped.damage_vulnerabilities,
          mapped.condition_immunities, mapped.active_conditions, mapped.inspiration,
          mapped.spellcasting, mapped.attacks, mapped.spell_slots, mapped.spell_slots_max,
          mapped.spells, mapped.saving_throws, mapped.skills, currencyJson,
          mapped.traits, mapped.proficiencies, mapped.multiclass, mapped.personality,
          JSON.stringify(ddbRaw), ddbId,
        ]
      );
      characterId = created.characterId;

      await client.query(
        `UPDATE campaign_members SET character_id = $1 WHERE campaign_id = $2 AND user_id = $3`,
        [characterId, campaignId, targetUserId]
      );
    }

    if (importFromCharacterId) {
      // Source must be owned by the player whose link this is — the DM is
      // acting on their behalf, not transferring inventory between players.
      copiedItemCount = await copyInventoryBetweenCharacters(
        client,
        importFromCharacterId,
        characterId,
        targetUserId
      );
    }

    await client.query('COMMIT');
    // Fire-and-forget: embedding pipeline runs on setImmediate so it
    // never blocks the link response.
    reindexCharacter(campaignId, characterId).catch((err) => {
      console.error('[members] reindexCharacter after link failed:', err);
    });
    res.status(201).json({
      characterId,
      name: mapped.name,
      class: mapped.class,
      level: mapped.level,
      importedItemCount: copiedItemCount,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

// POST /v1/campaigns/:campaignId/members/me/character
// Player self-link endpoint. Uses provided ddbUrl or their saved profile default.
router.post('/me/character', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const userId = req.user!.userId;
  const role = await assertRole(userId, campaignId, 'any');
  if (role === 'dm') {
    throw new AppError(400, 'The DM cannot link a character to themselves in this campaign.');
  }

  const { ddbUrl, importFromCharacterId } = LinkCharacterSchema.parse(req.body ?? {});
  const resolvedUrl = await resolveDdbUrl(userId, ddbUrl);
  const ddbId = extractDdbId(resolvedUrl);
  const ddbRaw = await fetchDdbCharacter(ddbId);
  const mapped = mapDdbToCharacter(ddbRaw);

  const client = await getClient();
  let copiedItemCount: number | null = null;
  try {
    await client.query('BEGIN');
    const { rows: [existing] } = await client.query(
      `SELECT character_id FROM campaign_members WHERE campaign_id = $1 AND user_id = $2`,
      [campaignId, userId]
    );

    let characterId: string;

    // NOTE: see UPDATE/INSERT in /:userId/character above. `inventory` and
    // `currency` are omitted from UPDATE — DDB never overwrites app gold/gear.
    if (existing?.character_id) {
      const { rows: [updated] } = await client.query(
        `UPDATE characters SET
           name=$1, class=$2, subclass=$3, level=$4,
           race=$5, background=$6,
           str=$7, dex=$8, con=$9, int=$10, wis=$11, cha=$12,
           hp_current=$13, hp_max=$14, hp_temp=$15, ac=$16, speed=$17,
           initiative_modifier=$18, proficiency_bonus=$19,
           speeds=$20::jsonb, senses=$21::jsonb,
           passive_perception=$22, passive_insight=$23, passive_investigation=$24,
           hit_dice=$25::jsonb, death_save_successes=$26, death_save_failures=$27,
           damage_resistances=$28::text[], damage_immunities=$29::text[], damage_vulnerabilities=$30::text[],
           condition_immunities=$31::text[], active_conditions=$32::text[], inspiration=$33,
           spellcasting=$34::jsonb, attacks=$35::jsonb,
           spell_slots=$36::jsonb, spell_slots_max=$37::jsonb,
           spells=$38::jsonb, saving_throws=$39::jsonb, skills=$40::jsonb,
           traits=$41::jsonb, proficiencies=$42::jsonb,
           multiclass=$43::jsonb, personality=$44::jsonb,
           raw_ddb_json=$45::jsonb, ddb_character_id=$46,
           last_synced_at=NOW(), updated_at=NOW()
         WHERE id=$47
         RETURNING id AS "characterId"`,
        [
          mapped.name, mapped.class, mapped.subclass, mapped.level,
          mapped.race, mapped.background,
          mapped.str, mapped.dex, mapped.con, mapped.int, mapped.wis, mapped.cha,
          mapped.hpCurrent, mapped.hpMax, mapped.hpTemp, mapped.ac, mapped.speed,
          mapped.initiative_modifier, mapped.proficiency_bonus,
          mapped.speeds, mapped.senses,
          mapped.passive_perception, mapped.passive_insight, mapped.passive_investigation,
          mapped.hit_dice, mapped.death_save_successes, mapped.death_save_failures,
          mapped.damage_resistances, mapped.damage_immunities, mapped.damage_vulnerabilities,
          mapped.condition_immunities, mapped.active_conditions, mapped.inspiration,
          mapped.spellcasting, mapped.attacks,
          mapped.spell_slots, mapped.spell_slots_max,
          mapped.spells, mapped.saving_throws, mapped.skills,
          mapped.traits, mapped.proficiencies, mapped.multiclass, mapped.personality,
          JSON.stringify(ddbRaw), ddbId,
          existing.character_id,
        ]
      );
      characterId = updated.characterId;
    } else {
      const currencyJson = await resolveCurrencyForNewCharacter(client, {
        ownerUserId: userId,
        ddbCharacterId: ddbId,
        importFromCharacterId,
        ddbFallback: mapped.currency,
      });
      const { rows: [created] } = await client.query(
        `INSERT INTO characters
           (campaign_id, owner_user_id, name, class, subclass, level,
            race, background, str, dex, con, int, wis, cha,
            hp_current, hp_max, hp_temp, ac, speed,
            initiative_modifier, proficiency_bonus,
           speeds, senses, passive_perception, passive_insight, passive_investigation,
           hit_dice, death_save_successes, death_save_failures,
           damage_resistances, damage_immunities, damage_vulnerabilities,
           condition_immunities, active_conditions, inspiration,
           spellcasting, attacks, spell_slots, spell_slots_max,
           spells, saving_throws, skills, currency,
           traits, proficiencies, multiclass, personality,
           raw_ddb_json, ddb_character_id, last_synced_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,
                 $15,$16,$17,$18,$19,$20,$21,$22::jsonb,$23::jsonb,$24,$25,$26,
                 $27::jsonb,$28,$29,$30::text[],$31::text[],$32::text[],$33::text[],$34::text[],$35,
                 $36::jsonb,$37::jsonb,$38::jsonb,$39::jsonb,
                 $40::jsonb,$41::jsonb,$42::jsonb,$43::jsonb,
                 $44::jsonb,$45::jsonb,$46::jsonb,$47::jsonb,
                 $48::jsonb,$49,NOW())
         RETURNING id AS "characterId"`,
        [
          campaignId, userId,
          mapped.name, mapped.class, mapped.subclass, mapped.level,
          mapped.race, mapped.background,
          mapped.str, mapped.dex, mapped.con, mapped.int, mapped.wis, mapped.cha,
          mapped.hpCurrent, mapped.hpMax, mapped.hpTemp, mapped.ac, mapped.speed,
          mapped.initiative_modifier, mapped.proficiency_bonus,
          mapped.speeds, mapped.senses, mapped.passive_perception, mapped.passive_insight, mapped.passive_investigation,
          mapped.hit_dice, mapped.death_save_successes, mapped.death_save_failures,
          mapped.damage_resistances, mapped.damage_immunities, mapped.damage_vulnerabilities,
          mapped.condition_immunities, mapped.active_conditions, mapped.inspiration,
          mapped.spellcasting, mapped.attacks, mapped.spell_slots, mapped.spell_slots_max,
          mapped.spells, mapped.saving_throws, mapped.skills, currencyJson,
          mapped.traits, mapped.proficiencies, mapped.multiclass, mapped.personality,
          JSON.stringify(ddbRaw), ddbId,
        ]
      );
      characterId = created.characterId;
      await client.query(
        `UPDATE campaign_members SET character_id = $1 WHERE campaign_id = $2 AND user_id = $3`,
        [characterId, campaignId, userId]
      );
    }

    await client.query(
      `UPDATE users SET default_ddb_url = $1, updated_at = NOW() WHERE id = $2`,
      [resolvedUrl, userId]
    );

    if (importFromCharacterId) {
      copiedItemCount = await copyInventoryBetweenCharacters(
        client,
        importFromCharacterId,
        characterId,
        userId
      );
    }

    await client.query('COMMIT');
    reindexCharacter(campaignId, characterId).catch((err) => {
      console.error('[members] reindexCharacter after self-link failed:', err);
    });
    res.status(201).json({
      characterId,
      name: mapped.name,
      class: mapped.class,
      level: mapped.level,
      importedItemCount: copiedItemCount,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

export default router;
