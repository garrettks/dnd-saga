import { Router, Response } from 'express';
import { requireAuth } from '../middleware/auth';
import { AuthRequest } from '../types';
import { assertRole } from './campaigns';
import { query } from '../db/client';
import { partyCharacterPredicate } from '../services/partyRoster';

const router = Router({ mergeParams: true });

// GET /v1/campaigns/:campaignId/party/passives
router.get('/passives', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { rows } = await query(
    `SELECT c.id AS "characterId",
            c.name,
            c.inspiration,
            COALESCE((c.passive_overrides->>'perception')::int, c.passive_perception, 10) AS "passivePerception",
            COALESCE((c.passive_overrides->>'investigation')::int, c.passive_investigation, 10) AS "passiveInvestigation",
            COALESCE((c.passive_overrides->>'insight')::int, c.passive_insight, 10) AS "passiveInsight"
       FROM characters c
      WHERE ${partyCharacterPredicate('c')}
      ORDER BY c.name ASC`,
    [campaignId]
  );

  res.json(rows.map((row) => ({
    characterId: row.characterId,
    name: row.name,
    inspiration: row.inspiration,
    passive: {
      perception: row.passivePerception,
      investigation: row.passiveInvestigation,
      insight: row.passiveInsight,
    },
  })));
});

export default router;
