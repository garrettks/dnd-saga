import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';
import { publish } from '../events';

const router = Router({ mergeParams: true });

// GET /v1/campaigns/:campaignId/rest/active
router.get('/active', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { rows: [rest] } = await query(
    `SELECT r.id AS "restId", r.rest_type AS "restType", r.status, r.started_at AS "startedAt"
     FROM rest_events r WHERE r.campaign_id = $1 AND r.status = 'active' ORDER BY r.started_at DESC LIMIT 1`,
    [campaignId]
  );
  if (!rest) throw new AppError(404, 'No active rest');

  const { rows: progress } = await query(
    `SELECT h.character_id AS "characterId", u.id AS "userId",
            h.is_ready AS "isReady",
            COALESCE(SUM(h.hp_recovered), 0)::int AS "hpRecovered",
            COUNT(h.id) FILTER (WHERE h.hp_recovered IS NOT NULL)::int AS "hitDiceSpent"
     FROM hit_dice_spends h
     JOIN characters ch ON h.character_id = ch.id
     JOIN users u ON h.user_id = u.id
     WHERE h.rest_event_id = $1
     GROUP BY h.character_id, u.id, h.is_ready`,
    [rest.restId]
  );

  res.json({ ...rest, playerProgress: progress });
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

  // Get active rest
  const { rows: [rest] } = await query(
    `SELECT id FROM rest_events WHERE campaign_id = $1 AND status = 'active' ORDER BY started_at DESC LIMIT 1`,
    [campaignId]
  );
  if (!rest) throw new AppError(404, 'No active short rest');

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

  res.json({ hpRecovered, hpCurrent: newHp, hpMax: character.hpMax });
});

// POST /v1/campaigns/:campaignId/rest/ready
router.post('/ready', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { rows: [rest] } = await query(
    `SELECT id FROM rest_events WHERE campaign_id = $1 AND status = 'active' ORDER BY started_at DESC LIMIT 1`,
    [campaignId]
  );
  if (!rest) throw new AppError(404, 'No active rest');

  // Mark player ready (upsert their latest spend row or insert a ready marker)
  await query(
    `INSERT INTO hit_dice_spends (rest_event_id, character_id, user_id, is_ready)
     SELECT $1, cm.character_id, $2, true
     FROM campaign_members cm WHERE cm.campaign_id = $3 AND cm.user_id = $2
     ON CONFLICT DO NOTHING`,
    [rest.id, req.user!.userId, campaignId]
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

  // TODO: If allPlayersReady, publish all_players_ready DM alert

  res.json({ userId: req.user!.userId, isReady: true, allPlayersReady });
});

export default router;
