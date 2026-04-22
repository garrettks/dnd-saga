import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';
import { publish } from '../events';
import { emitTimelineEvent } from '../services/timeline';

const router = Router({ mergeParams: true });

// Returns the active rest_events row for the campaign. If the campaign is in
// rest mode but no rest_events row exists yet (e.g. the rest was started by
// older code that only flipped campaigns.current_mode), this lazily creates
// one from the campaign's current rest_type. Throws 404 if the campaign is
// not in rest mode at all.
async function getOrCreateActiveRest(campaignId: string): Promise<{
  id: string;
  restType: 'short' | 'long';
  status: 'active';
  startedAt: string;
}> {
  const { rows: [existing] } = await query<{
    id: string;
    restType: 'short' | 'long';
    status: 'active';
    startedAt: string;
  }>(
    `SELECT id, rest_type AS "restType", status, started_at AS "startedAt"
       FROM rest_events
      WHERE campaign_id = $1 AND status = 'active'
      ORDER BY started_at DESC
      LIMIT 1`,
    [campaignId]
  );
  if (existing) return existing;

  const { rows: [campaign] } = await query<{
    currentMode: string | null;
    restType: 'short' | 'long' | null;
    activeSessionId: string | null;
  }>(
    `SELECT current_mode AS "currentMode",
            rest_type AS "restType",
            active_session_id AS "activeSessionId"
       FROM campaigns WHERE id = $1`,
    [campaignId]
  );

  if (!campaign || campaign.currentMode !== 'rest' || !campaign.restType) {
    throw new AppError(404, 'No active rest');
  }

  const { rows: [created] } = await query<{
    id: string;
    restType: 'short' | 'long';
    status: 'active';
    startedAt: string;
  }>(
    `INSERT INTO rest_events (campaign_id, session_id, rest_type, status)
     VALUES ($1, $2, $3, 'active')
     RETURNING id, rest_type AS "restType", status, started_at AS "startedAt"`,
    [campaignId, campaign.activeSessionId ?? null, campaign.restType]
  );
  return created;
}

// GET /v1/campaigns/:campaignId/rest/active
router.get('/active', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const rest = await getOrCreateActiveRest(campaignId);

  // One row per player member — ready if they have any ready marker, with
  // their spends aggregated. Anchor on campaign_members so we always include
  // players who haven't done anything yet, and so a player who spent a hit
  // die before clicking "I'm Done" doesn't show up as two separate progress
  // rows (one not-ready spend row, one ready marker row).
  const { rows: progress } = await query(
    `SELECT cm.character_id AS "characterId",
            cm.user_id      AS "userId",
            COALESCE(BOOL_OR(h.is_ready), FALSE) AS "isReady",
            COALESCE(SUM(h.hp_recovered), 0)::int AS "hpRecovered",
            COUNT(h.id) FILTER (WHERE h.hp_recovered IS NOT NULL)::int AS "hitDiceSpent"
       FROM campaign_members cm
       LEFT JOIN hit_dice_spends h
         ON h.rest_event_id = $1 AND h.user_id = cm.user_id
      WHERE cm.campaign_id = $2 AND cm.role = 'player'
      GROUP BY cm.character_id, cm.user_id`,
    [rest.id, campaignId]
  );

  res.json({
    restId: rest.id,
    restType: rest.restType,
    status: rest.status,
    startedAt: rest.startedAt,
    playerProgress: progress,
  });
});

// POST /v1/campaigns/:campaignId/rest/hit-dice
router.post('/hit-dice', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const body = z.object({
    characterId: z.string().uuid(),
    diceType: z.string().regex(/^d\d+$/),
    rollResult: z.number().int().min(1),
  }).parse(req.body);

  const rest = await getOrCreateActiveRest(campaignId);

  // Get character CON modifier and current HP
  const { rows: [character] } = await query(
    `SELECT hp_current AS "hpCurrent", hp_max AS "hpMax", con FROM characters WHERE id = $1`,
    [body.characterId]
  );
  if (!character) throw new AppError(404, 'Character not found');

  const conMod = Math.floor((character.con - 10) / 2);
  const hpRecovered = Math.max(1, body.rollResult + conMod);
  const newHp = Math.min(character.hpCurrent + hpRecovered, character.hpMax);

  await query(
    `UPDATE characters SET hp_current = $1 WHERE id = $2`,
    [newHp, body.characterId]
  );

  await query(
    `INSERT INTO hit_dice_spends (rest_event_id, character_id, user_id, dice_type, roll_result, hp_recovered)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [rest.id, body.characterId, req.user!.userId, body.diceType, body.rollResult, hpRecovered]
  );

  await publish(campaignId, 'rest.hit_dice_spent', {
    characterId: body.characterId,
    diceType: body.diceType,
    rollResult: body.rollResult,
    hpRecovered,
    hpCurrent: newHp,
  });

  // Hit-die spends are visible to the whole table — they're how the party
  // gauges resource pressure during a short rest.
  await emitTimelineEvent({
    campaignId,
    category: 'adventuring',
    eventType: 'hp_adjusted',
    actor: { userId: req.user!.userId, characterId: body.characterId },
    visibility: 'public',
    originatedVia: 'player_action',
    summary: `Spent ${body.diceType}, recovered ${hpRecovered} HP.`,
    data: {
      diceType: body.diceType,
      rollResult: body.rollResult,
      hpRecovered,
      hpAfter: newHp,
    },
    refs: [{ entityType: 'character', entityId: body.characterId }],
  });

  res.json({ hpRecovered, hpCurrent: newHp, hpMax: character.hpMax });
});

// POST /v1/campaigns/:campaignId/rest/ready
router.post('/ready', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const rest = await getOrCreateActiveRest(campaignId);

  // Resolve the player's character in this campaign for bookkeeping. We try
  // the campaign_members link first, then fall back to characters.owner_user_id
  // so a player without an explicit membership link still gets their character
  // recorded on the ready marker. character_id may legitimately be NULL here
  // (e.g. DM marking themselves ready, or no character linked yet) — the
  // partial unique index handles dedup, and character_id is nullable as of
  // migration 019.
  const { rows: [link] } = await query<{ characterId: string | null }>(
    `SELECT COALESCE(cm.character_id, ch.id) AS "characterId"
       FROM campaign_members cm
       LEFT JOIN characters ch
         ON ch.campaign_id = cm.campaign_id AND ch.owner_user_id = cm.user_id
      WHERE cm.campaign_id = $1 AND cm.user_id = $2
      LIMIT 1`,
    [campaignId, req.user!.userId]
  );

  await query(
    `INSERT INTO hit_dice_spends (rest_event_id, character_id, user_id, is_ready)
     VALUES ($1, $2, $3, TRUE)
     ON CONFLICT (rest_event_id, user_id) WHERE is_ready = TRUE DO NOTHING`,
    [rest.id, link?.characterId ?? null, req.user!.userId]
  );

  // Check if all members are ready
  const { rows: [readyCheck] } = await query(
    `SELECT
       COUNT(DISTINCT cm.user_id)::int AS "totalMembers",
       COUNT(DISTINCT h.user_id) FILTER (WHERE h.is_ready = true)::int AS "readyCount"
     FROM campaign_members cm
     LEFT JOIN hit_dice_spends h ON h.rest_event_id = $1 AND h.user_id = cm.user_id
     WHERE cm.campaign_id = $2 AND cm.role = 'player'`,
    [rest.id, campaignId]
  );
  const allPlayersReady = readyCheck.readyCount >= readyCheck.totalMembers;

  await publish(campaignId, 'rest.player_ready', {
    userId: req.user!.userId,
    allPlayersReady,
  });

  if (allPlayersReady) {
    await publish(campaignId, 'rest.all_players_ready', {
      campaignId,
      restId: rest.id,
      readyCount: readyCheck.readyCount,
      totalMembers: readyCheck.totalMembers,
    });
  }

  res.json({ userId: req.user!.userId, isReady: true, allPlayersReady });
});

// POST /v1/campaigns/:campaignId/rest/arcane-recovery
// Wizard-only: recover spell slots (total levels ≤ ceil(wizardLevel/2), no 6th+, once per long rest)
router.post('/arcane-recovery', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const body = z.object({
    characterId: z.string().uuid(),
    slots: z.record(z.string().regex(/^[1-9]$/), z.number().int().min(0)),
  }).parse(req.body);

  await getOrCreateActiveRest(campaignId);

  const { rows: [character] } = await query<{
    id: string;
    class: string;
    level: number;
    spellSlots: Record<string, number> | null;
    spellSlotsMax: Record<string, number> | null;
    arcaneRecoveryUsed: boolean;
    ownerId: string;
  }>(
    `SELECT id, class, level,
            spell_slots AS "spellSlots",
            spell_slots_max AS "spellSlotsMax",
            arcane_recovery_used AS "arcaneRecoveryUsed",
            owner_user_id AS "ownerId"
       FROM characters WHERE id = $1 AND campaign_id = $2`,
    [body.characterId, campaignId]
  );
  if (!character) throw new AppError(404, 'Character not found');

  if (character.class.toLowerCase() !== 'wizard') {
    throw new AppError(400, 'Arcane Recovery is a Wizard feature');
  }
  if (character.arcaneRecoveryUsed) {
    throw new AppError(400, 'Arcane Recovery already used this rest');
  }

  const maxLevels = Math.ceil(character.level / 2);
  let totalLevels = 0;
  const newSlots: Record<string, number> = { ...(character.spellSlots ?? {}) };

  for (const [levelStr, count] of Object.entries(body.slots)) {
    if (count <= 0) continue;
    const slotLevel = parseInt(levelStr, 10);
    if (slotLevel >= 6) throw new AppError(400, 'Cannot recover 6th-level or higher slots with Arcane Recovery');
    totalLevels += slotLevel * count;
    if (totalLevels > maxLevels) {
      throw new AppError(400, `Arcane Recovery can only recover up to ${maxLevels} levels of spell slots`);
    }
    const current = newSlots[levelStr] ?? 0;
    const max = character.spellSlotsMax?.[levelStr] ?? 0;
    if (current + count > max) {
      throw new AppError(400, `Cannot exceed maximum slots at level ${slotLevel}`);
    }
    newSlots[levelStr] = current + count;
  }

  if (totalLevels === 0) throw new AppError(400, 'No slots selected to recover');

  await query(
    `UPDATE characters
        SET spell_slots = $1::jsonb,
            arcane_recovery_used = true,
            updated_at = NOW()
      WHERE id = $2 AND campaign_id = $3`,
    [JSON.stringify(newSlots), body.characterId, campaignId]
  );

  await publish(campaignId, 'character.resources_updated', { campaignId, characterId: body.characterId });

  res.json({ spellSlots: newSlots, arcaneRecoveryUsed: true });
});

export default router;
