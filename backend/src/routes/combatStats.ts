import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';
import { publish } from '../events';

const router = Router({ mergeParams: true });

// POST /v1/campaigns/:campaignId/encounters/:encounterId/events
router.post('/encounters/:encounterId/events', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const body = z.object({
    type: z.enum(['damage_dealt', 'damage_taken', 'healing', 'kill']),
    sourceCombatantId: z.string().uuid().optional(),
    targetCombatantId: z.string().uuid().optional(),
    value: z.number().int().min(0),
    damageType: z.string().optional(),
    source: z.enum(['manual', 'import']),
  }).parse(req.body);

  await query(
    `INSERT INTO combat_events (encounter_id, event_type, source_combatant_id, target_combatant_id, value, damage_type, source)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [encounterId, body.type, body.sourceCombatantId ?? null, body.targetCombatantId ?? null,
     body.value, body.damageType ?? null, body.source]
  );

  res.status(204).send();
});

// GET /v1/campaigns/:campaignId/encounters/:encounterId/stats
router.get('/encounters/:encounterId/stats', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');

  const { rows: [stats] } = await query(
    `SELECT is_shared AS "isShared", per_combatant_stats AS "perCombatant", totals, computed_at AS "computedAt"
     FROM encounter_stats_summary WHERE encounter_id = $1`,
    [encounterId]
  );

  function shapeStats(perCombatant: unknown[], totalsRaw: unknown) {
    const t = (totalsRaw as Record<string, number>) ?? {};
    return {
      totalDamageDealt:  t.totalDamageDealt  ?? 0,
      totalDamageTaken:  t.totalDamageTaken  ?? 0,
      totalHealingDone:  t.totalHealingDone  ?? 0,
      totalKills:        t.totalKills        ?? 0,
      characters: perCombatant,
    };
  }

  if (!stats) {
    return res.json(shapeStats([], {}));
  }

  if (role !== 'dm') {
    if (!stats.isShared) throw new AppError(403, 'Stats not shared');
    const safePerCombatant = ((stats.perCombatant as unknown[]) ?? [])
      .filter((c: unknown) => (c as Record<string, unknown>).type !== 'enemy');
    return res.json(shapeStats(safePerCombatant, stats.totals));
  }

  res.json(shapeStats((stats.perCombatant as unknown[]) ?? [], stats.totals));
});

// PATCH /v1/campaigns/:campaignId/encounters/:encounterId/stats/share
router.patch('/encounters/:encounterId/stats/share', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const { isShared } = z.object({ isShared: z.boolean() }).parse(req.body);
  await query(
    `INSERT INTO encounter_stats_summary (encounter_id, is_shared)
     VALUES ($1, $2)
     ON CONFLICT (encounter_id) DO UPDATE SET is_shared = $2`,
    [encounterId, isShared]
  );

  await publish(campaignId, 'encounter.stats_shared', { encounterId, isShared });
  res.status(204).send();
});

// GET /v1/campaigns/:campaignId/sessions/:sessionId/stats  (mounted via campaign router at /stats/session/:sessionId)
// Note: also exposed directly via sessionsRouter — this version is for campaign-level access
router.get('/session/:sessionId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, sessionId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const { rows: [stats] } = await query(
    `SELECT session_id AS "sessionId", encounter_count AS "encounterCount",
            per_character_stats AS "perCharacter", totals, computed_at AS "computedAt"
     FROM session_stats_summary WHERE session_id = $1`,
    [sessionId]
  );
  res.json(stats ?? { sessionId, encounterCount: 0, perCharacter: [], totals: {} });
});

// GET /v1/campaigns/:campaignId/stats
router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const { rows: [stats] } = await query(
    `SELECT campaign_id AS "campaignId", session_count AS "sessionCount",
            encounter_count AS "encounterCount", per_character_stats AS "perCharacter",
            totals, chart_data AS "chartData", computed_at AS "computedAt"
     FROM campaign_stats_summary WHERE campaign_id = $1`,
    [campaignId]
  );
  res.json(stats ?? { campaignId, sessionCount: 0, encounterCount: 0, perCharacter: [], totals: {}, chartData: [] });
});

export default router;
