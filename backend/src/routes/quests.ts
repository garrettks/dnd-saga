import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';

const router = Router({ mergeParams: true });

// GET /v1/campaigns/:campaignId/quests
router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { rows } = await query(
    `SELECT q.id AS "questId", q.title, q.status,
            COUNT(o.id)::int AS "objectiveCount",
            COUNT(o.id) FILTER (WHERE o.status = 'completed')::int AS "completedObjectiveCount"
     FROM quests q LEFT JOIN quest_objectives o ON o.quest_id = q.id
     WHERE q.campaign_id = $1 GROUP BY q.id ORDER BY q.created_at DESC`,
    [campaignId]
  );
  res.json(rows);
});

const QuestSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().optional(),
  status: z.enum(['active', 'completed', 'failed', 'abandoned']).optional(),
  giverNpcId: z.string().uuid().optional(),
});

// POST /v1/campaigns/:campaignId/quests
router.post('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const body = QuestSchema.parse(req.body);
  const { rows: [quest] } = await query(
    `INSERT INTO quests (campaign_id, title, description, status, giver_npc_id)
     VALUES ($1,$2,$3,$4,$5) RETURNING id AS "questId", title, status`,
    [campaignId, body.title, body.description ?? null, body.status ?? 'active', body.giverNpcId ?? null]
  );
  res.status(201).json(quest);
});

// GET /v1/campaigns/:campaignId/quests/:questId
router.get('/:questId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, questId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { rows: [quest] } = await query(
    `SELECT id AS "questId", title, description, status, giver_npc_id AS "giverNpcId"
     FROM quests WHERE id = $1 AND campaign_id = $2`,
    [questId, campaignId]
  );
  if (!quest) throw new AppError(404, 'Quest not found');

  const { rows: objectives } = await query(
    `SELECT id AS "objectiveId", description, status, sort_order AS "order"
     FROM quest_objectives WHERE quest_id = $1 ORDER BY sort_order`,
    [questId]
  );
  res.json({ ...quest, objectives });
});

// PATCH /v1/campaigns/:campaignId/quests/:questId
router.patch('/:questId', requireAuth, async (_req, res: Response) => {
  res.status(501).json({ error: 'Not implemented' });
});

// DELETE /v1/campaigns/:campaignId/quests/:questId
router.delete('/:questId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, questId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  await query(`DELETE FROM quests WHERE id = $1 AND campaign_id = $2`, [questId, campaignId]);
  res.status(204).send();
});

const ObjectiveSchema = z.object({
  description: z.string().min(1),
  status: z.enum(['pending', 'completed', 'failed']).optional(),
  order: z.number().int().optional(),
});

// POST /v1/campaigns/:campaignId/quests/:questId/objectives
router.post('/:questId/objectives', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, questId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const body = ObjectiveSchema.parse(req.body);
  const { rows: [obj] } = await query(
    `INSERT INTO quest_objectives (quest_id, description, status, sort_order)
     VALUES ($1,$2,$3,$4) RETURNING id AS "objectiveId", description, status`,
    [questId, body.description, body.status ?? 'pending', body.order ?? 0]
  );
  res.status(201).json(obj);
});

// PATCH /v1/campaigns/:campaignId/quests/:questId/objectives/:objectiveId
router.patch('/:questId/objectives/:objectiveId', requireAuth, async (_req, res: Response) => {
  res.status(501).json({ error: 'Not implemented' });
});

// DELETE /v1/campaigns/:campaignId/quests/:questId/objectives/:objectiveId
router.delete('/:questId/objectives/:objectiveId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { objectiveId } = req.params;
  await query(`DELETE FROM quest_objectives WHERE id = $1`, [objectiveId]);
  res.status(204).send();
});

export default router;
