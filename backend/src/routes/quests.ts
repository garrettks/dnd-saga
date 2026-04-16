import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';
import { publish } from '../events';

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

const QuestPatchSchema = z.object({
  title:       z.string().min(1).max(200).optional(),
  description: z.string().optional(),
  status:      z.enum(['active', 'completed', 'failed', 'abandoned']).optional(),
  giverNpcId:  z.string().uuid().nullable().optional(),
});

// PATCH /v1/campaigns/:campaignId/quests/:questId
router.patch('/:questId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, questId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const body = QuestPatchSchema.parse(req.body);
  const sets: string[] = ['updated_at = NOW()'];
  const values: unknown[] = [];
  let i = 1;

  if (body.title       !== undefined) { sets.push(`title = $${i++}`);        values.push(body.title); }
  if (body.description !== undefined) { sets.push(`description = $${i++}`);  values.push(body.description); }
  if (body.status      !== undefined) { sets.push(`status = $${i++}`);       values.push(body.status); }
  if (body.giverNpcId  !== undefined) { sets.push(`giver_npc_id = $${i++}`); values.push(body.giverNpcId); }

  if (sets.length === 1) throw new AppError(400, 'No fields to update');

  values.push(questId, campaignId);
  const { rows: [quest] } = await query(
    `UPDATE quests SET ${sets.join(', ')}
     WHERE id = $${i} AND campaign_id = $${i + 1}
     RETURNING id AS "questId", title, status`,
    values
  );
  if (!quest) throw new AppError(404, 'Quest not found');

  await publish(campaignId, 'world.quest_updated', { questId, ...body });
  res.json(quest);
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
router.patch('/:questId/objectives/:objectiveId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, questId, objectiveId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const body = z.object({
    description: z.string().min(1).optional(),
    status:      z.enum(['pending', 'completed', 'failed']).optional(),
    order:       z.number().int().optional(),
  }).parse(req.body);

  const sets: string[] = [];
  const values: unknown[] = [];
  let i = 1;

  if (body.description !== undefined) { sets.push(`description = $${i++}`); values.push(body.description); }
  if (body.status      !== undefined) { sets.push(`status = $${i++}`);      values.push(body.status); }
  if (body.order       !== undefined) { sets.push(`sort_order = $${i++}`);  values.push(body.order); }

  if (!sets.length) throw new AppError(400, 'No fields to update');

  values.push(objectiveId, questId);
  const { rows: [obj] } = await query(
    `UPDATE quest_objectives SET ${sets.join(', ')}
     WHERE id = $${i} AND quest_id = $${i + 1}
     RETURNING id AS "objectiveId", description, status`,
    values
  );
  if (!obj) throw new AppError(404, 'Objective not found');

  await publish(campaignId, 'world.quest_updated', { questId, objectiveId, ...body });
  res.json(obj);
});

// DELETE /v1/campaigns/:campaignId/quests/:questId/objectives/:objectiveId
router.delete('/:questId/objectives/:objectiveId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { objectiveId } = req.params;
  await query(`DELETE FROM quest_objectives WHERE id = $1`, [objectiveId]);
  res.status(204).send();
});

export default router;
