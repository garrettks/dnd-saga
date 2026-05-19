import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AuthRequest } from '../types';
import { AppError } from '../middleware/error';
import { query } from '../db/client';
import { assertRole } from './campaigns';
import { publish } from '../events';
import { applyAction, WorldActionSchema } from '../services/worldActions';
import { resolveD20WithInspiration } from '../services/inspirationRolls';

const router = Router({ mergeParams: true });

function skillModifierFromRow(skill: string, skills: unknown): number {
  if (!skills || typeof skills !== 'object') return 0;
  const entry = (skills as Record<string, { mod?: number }>)[skill];
  return typeof entry?.mod === 'number' ? entry.mod : 0;
}

const SkillSchema = z.enum([
  'perception', 'investigation', 'arcana', 'history', 'nature',
  'religion', 'insight', 'medicine', 'survival', 'other',
]);

// POST /v1/campaigns/:campaignId/skill-check-requests
router.post('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');
  const body = z.object({
    sessionId: z.string().uuid().optional(),
    targetKind: z.enum(['location_detail', 'scene', 'free']),
    targetId: z.string().uuid().optional(),
    skill: SkillSchema,
    note: z.string().max(2000).optional(),
  }).parse(req.body ?? {});

  const { rows: [created] } = await query<{ requestId: string }>(
    `INSERT INTO skill_check_requests
       (campaign_id, session_id, requester_user_id, target_kind, target_id, skill, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id AS "requestId"`,
    [
      campaignId,
      body.sessionId ?? null,
      req.user!.userId,
      body.targetKind,
      body.targetId ?? null,
      body.skill,
      body.note ?? null,
    ]
  );

  await publish(campaignId, 'skill_check.requested', {
    campaignId,
    requestId: created.requestId,
    requesterUserId: req.user!.userId,
  });

  res.status(201).json({ requestId: created.requestId });
});

// GET /v1/campaigns/:campaignId/skill-check-requests?status=pending
router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');
  const q = z.object({
    status: z.enum(['pending', 'running', 'resolved', 'dismissed']).optional(),
  }).parse(req.query);

  const where: string[] = ['campaign_id = $1'];
  const params: unknown[] = [campaignId];
  let i = 2;
  if (q.status) {
    where.push(`status = $${i++}`);
    params.push(q.status);
  }
  if (role !== 'dm') {
    where.push(`requester_user_id = $${i++}`);
    params.push(req.user!.userId);
  }

  const { rows } = await query(
    `SELECT id AS "requestId",
            session_id AS "sessionId",
            requester_user_id AS "requesterUserId",
            target_kind AS "targetKind",
            target_id AS "targetId",
            skill, note, status, dc,
            group_check AS "groupCheck",
            created_at AS "createdAt",
            resolved_at AS "resolvedAt"
       FROM skill_check_requests
      WHERE ${where.join(' AND ')}
      ORDER BY created_at DESC`,
    params
  );
  res.json(rows);
});

// GET /v1/campaigns/:campaignId/skill-check-requests/:requestId
router.get('/:requestId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, requestId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { rows: [row] } = await query<{
    requestId: string;
    sessionId: string | null;
    requesterUserId: string;
    targetKind: string;
    targetId: string | null;
    skill: string;
    note: string | null;
    status: string;
    dc: number | null;
    groupCheck: boolean;
    createdAt: string;
    resolvedAt: string | null;
  }>(
    `SELECT id AS "requestId",
            session_id AS "sessionId",
            requester_user_id AS "requesterUserId",
            target_kind AS "targetKind",
            target_id AS "targetId",
            skill, note, status, dc,
            group_check AS "groupCheck",
            created_at AS "createdAt",
            resolved_at AS "resolvedAt"
       FROM skill_check_requests
      WHERE id = $1 AND campaign_id = $2`,
    [requestId, campaignId]
  );
  if (!row) throw new AppError(404, 'Skill check request not found');

  const { rows: results } = await query<{
    characterId: string;
    characterName: string;
    total: number;
    d20: number;
    passed: boolean;
    submittedAt: string;
  }>(
    `SELECT r.character_id AS "characterId",
            c.name AS "characterName",
            r.total, r.d20, r.passed, r.submitted_at AS "submittedAt"
       FROM skill_check_results r
       JOIN characters c ON c.id = r.character_id
      WHERE r.request_id = $1
      ORDER BY c.name ASC`,
    [requestId]
  );

  res.json({ request: row, results });
});

// PATCH /v1/campaigns/:campaignId/skill-check-requests/:requestId/run
router.patch('/:requestId/run', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, requestId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  const body = z.object({
    dc: z.number().int().min(1).max(40),
    characterIds: z.array(z.string().uuid()).min(1),
    groupCheck: z.boolean().default(false),
    /** When true, no dice prompts — results are written from passive Perception / Investigation / Insight only. */
    resolveWithPassives: z.boolean().optional(),
    advantage: z.enum(['none', 'advantage', 'disadvantage']).optional().default('none'),
  }).parse(req.body ?? {});

  const { rows: [request] } = await query<{
    requestId: string;
    skill: string;
    sessionId: string | null;
  }>(
    `UPDATE skill_check_requests
        SET status = 'running', dc = $1, group_check = $2
      WHERE id = $3 AND campaign_id = $4
      RETURNING id AS "requestId", skill, session_id AS "sessionId"`,
    [body.dc, body.groupCheck, requestId, campaignId]
  );
  if (!request) throw new AppError(404, 'Skill check request not found');

  const { rows: targets } = await query<{
    userId: string;
    characterId: string;
    skills: unknown;
    inspiration: boolean;
    passivePerception: number;
    passiveInvestigation: number;
    passiveInsight: number;
  }>(
    `SELECT COALESCE(assigned_user_id, owner_user_id) AS "userId",
            c.id AS "characterId",
            c.skills AS skills,
            c.inspiration AS inspiration,
            COALESCE((c.passive_overrides->>'perception')::int, c.passive_perception, 10) AS "passivePerception",
            COALESCE((c.passive_overrides->>'investigation')::int, c.passive_investigation, 10) AS "passiveInvestigation",
            COALESCE((c.passive_overrides->>'insight')::int, c.passive_insight, 10) AS "passiveInsight"
       FROM characters c
      WHERE c.campaign_id = $1
        AND c.id = ANY($2::uuid[])`,
    [campaignId, body.characterIds]
  );
  if (targets.length === 0) throw new AppError(400, 'No valid target characters');

  const skillPassive = (skill: string, t: (typeof targets)[0]): number | null => {
    if (skill === 'perception') return t.passivePerception;
    if (skill === 'investigation') return t.passiveInvestigation;
    if (skill === 'insight') return t.passiveInsight;
    return null;
  };

  if (body.resolveWithPassives) {
    const sk = request.skill;
    if (!['perception', 'investigation', 'insight'].includes(sk)) {
      throw new AppError(400, 'Passive resolution is only available for Perception, Investigation, or Insight');
    }
    for (const target of targets) {
      const passive = skillPassive(sk, target);
      if (passive == null) {
        throw new AppError(400, 'Passive resolution is only available for Perception, Investigation, or Insight');
      }
      const passed = passive >= body.dc;
      await query(
        `INSERT INTO skill_check_results (request_id, character_id, total, d20, passed)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (request_id, character_id)
           DO UPDATE SET total = EXCLUDED.total, d20 = EXCLUDED.d20, passed = EXCLUDED.passed, submitted_at = NOW()`,
        [requestId, target.characterId, passive, 10, passed]
      );
      await publish(campaignId, 'skill_check.result_submitted', {
        campaignId,
        requestId,
        characterId: target.characterId,
        total: passive,
        d20: 10,
        passed,
      });
    }
  } else {
    for (const target of targets) {
      const skillModifier = skillModifierFromRow(request.skill, target.skills);
      const modLabel = skillModifier >= 0 ? `+${skillModifier}` : `${skillModifier}`;
      await publish(campaignId, 'dice.prompt', {
        campaignId,
        targetUserId: target.userId,
        type: 'check',
        label: `${request.skill} check — DC ${body.dc} (mod ${modLabel})`,
        dice: '1d20',
        advantage: body.advantage,
        meta: {
          requestId,
          characterId: target.characterId,
          skill: request.skill,
          dc: body.dc,
          skillModifier,
          inspirationAvailable: target.inspiration === true,
        },
      });
    }
  }

  await publish(campaignId, 'skill_check.started', {
    campaignId,
    requestId,
    dc: body.dc,
    groupCheck: body.groupCheck,
    targetCharacterIds: targets.map((t) => t.characterId),
  });

  res.json({
    requestId,
    dc: body.dc,
    groupCheck: body.groupCheck,
    targets: targets.map((t) => t.characterId),
  });
});

// POST /v1/campaigns/:campaignId/skill-check-requests/:requestId/results
router.post('/:requestId/results', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, requestId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');
  const body = z.object({
    characterId: z.string().uuid(),
    total: z.number().int().min(0).max(100),
    d20: z.number().int().min(1).max(20),
    d20FaceValue2: z.number().int().min(1).max(20).optional(),
    spendInspiration: z.boolean().optional(),
    advantage: z.enum(['none', 'advantage', 'disadvantage']).optional(),
  }).parse(req.body ?? {});

  const { rows: [request] } = await query<{
    dc: number | null;
    status: string;
    sessionId: string | null;
    skill: string;
  }>(
    `SELECT dc, status, session_id AS "sessionId", skill
       FROM skill_check_requests WHERE id = $1 AND campaign_id = $2`,
    [requestId, campaignId]
  );
  if (!request) throw new AppError(404, 'Skill check request not found');
  if (request.status === 'dismissed' || request.status === 'resolved') {
    throw new AppError(409, 'Skill check request already closed');
  }

  const { rows: [ch] } = await query<{
    skills: unknown;
    ownerUserId: string | null;
    kind: 'pc' | 'companion';
    assignedUserId: string | null;
  }>(
    `SELECT skills,
            owner_user_id AS "ownerUserId",
            COALESCE(kind, 'pc') AS kind,
            assigned_user_id AS "assignedUserId"
       FROM characters WHERE id = $1 AND campaign_id = $2`,
    [body.characterId, campaignId]
  );
  if (!ch) throw new AppError(404, 'Character not found');
  if (
    ch.ownerUserId !== req.user!.userId &&
    !(ch.kind === 'companion' && ch.assignedUserId === req.user!.userId)
  ) {
    throw new AppError(403, 'You can only submit rolls for your own character');
  }

  const mod = skillModifierFromRow(request.skill, ch.skills);

  const rollMode: 'none' | 'advantage' | 'disadvantage' = body.advantage ?? 'none';
  if (body.d20FaceValue2 == null && (rollMode === 'advantage' || rollMode === 'disadvantage')) {
    throw new AppError(400, 'Advantage/disadvantage requires a second d20 face value');
  }
  const roll = await resolveD20WithInspiration({
    campaignId,
    characterId: body.characterId,
    primaryD20: body.d20,
    secondaryD20: body.d20FaceValue2,
    mode: rollMode,
    reason: 'Automatic inspiration on skill check',
    actionContext: {
      campaignId,
      sessionId: request.sessionId,
      actorUserId: req.user!.userId,
      originatedVia: 'player_action',
    },
  });
  const effectiveD20 = roll.d20;
  const computedTotal = effectiveD20 + mod;
  if (!roll.inspirationUsed && body.total !== computedTotal) {
    throw new AppError(
      400,
      `Total must be d20 (${effectiveD20}) + modifier (${mod}) = ${computedTotal}`
    );
  }

  const passed = request.dc != null ? computedTotal >= request.dc : false;

  await query(
    `INSERT INTO skill_check_results (request_id, character_id, total, d20, passed)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (request_id, character_id)
       DO UPDATE SET total = EXCLUDED.total, d20 = EXCLUDED.d20, passed = EXCLUDED.passed, submitted_at = NOW()`,
    [requestId, body.characterId, computedTotal, effectiveD20, passed]
  );

  await publish(campaignId, 'skill_check.result_submitted', {
    campaignId,
    requestId,
    characterId: body.characterId,
    total: computedTotal,
    d20: effectiveD20,
    passed,
    inspirationUsed: roll.inspirationUsed,
    inspirationD20: roll.inspirationD20,
  });

  res.status(201).json({
    requestId,
    characterId: body.characterId,
    passed,
    total: computedTotal,
    d20: effectiveD20,
    inspirationUsed: roll.inspirationUsed,
    inspirationD20: roll.inspirationD20,
  });
});

// POST /v1/campaigns/:campaignId/skill-check-requests/:requestId/compile-reveal
router.post('/:requestId/compile-reveal', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, requestId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  const body = z.object({
    revealDetailIds: z.array(z.string().uuid()).default([]),
    narration: z.string().max(4000).optional(),
    grantInspirationCharacterIds: z.array(z.string().uuid()).default([]),
  }).parse(req.body ?? {});

  const { rows: [request] } = await query<{
    groupCheck: boolean;
    dc: number | null;
    sessionId: string | null;
    status: string;
  }>(
    `SELECT group_check AS "groupCheck", dc, session_id AS "sessionId", status
       FROM skill_check_requests
      WHERE id = $1 AND campaign_id = $2`,
    [requestId, campaignId]
  );
  if (!request) throw new AppError(404, 'Skill check request not found');
  if (request.status === 'resolved' || request.status === 'dismissed') {
    throw new AppError(409, 'Skill check request already closed');
  }

  const { rows: results } = await query<{ passed: boolean }>(
    `SELECT passed FROM skill_check_results WHERE request_id = $1`,
    [requestId]
  );
  const passCount = results.filter((r) => r.passed).length;
  const resolvedSuccess = request.groupCheck
    ? passCount >= Math.ceil(results.length / 2)
    : passCount > 0;

  const revealed: string[] = [];
  for (const detailId of body.revealDetailIds) {
    const action = WorldActionSchema.parse({
      kind: 'reveal_location_detail',
      payload: { detailId },
    });
    const out = await applyAction(action, {
      campaignId,
      sessionId: request.sessionId,
      actorUserId: req.user!.userId,
      originatedVia: 'dm_direct',
    });
    revealed.push(detailId);
    await publish(campaignId, 'location.detail_revealed', {
      campaignId,
      detailId,
      eventId: out.event.eventId,
    });
  }

  for (const characterId of body.grantInspirationCharacterIds) {
    const action = WorldActionSchema.parse({
      kind: 'grant_inspiration',
      payload: { characterId, reason: 'Skill check reward' },
    });
    await applyAction(action, {
      campaignId,
      sessionId: request.sessionId,
      actorUserId: req.user!.userId,
      originatedVia: 'dm_direct',
    });
  }

  if (body.narration?.trim()) {
    const action = WorldActionSchema.parse({
      kind: 'log_event',
      payload: {
        category: 'adventuring',
        eventType: 'dm_note',
        summary: body.narration.trim(),
        visibility: 'public',
        refs: [],
        data: {
          requestId,
          groupCheck: request.groupCheck,
          success: resolvedSuccess,
          revealedDetailIds: revealed,
        },
      },
    });
    await applyAction(action, {
      campaignId,
      sessionId: request.sessionId,
      actorUserId: req.user!.userId,
      originatedVia: 'dm_direct',
    });
  }

  await query(
    `UPDATE skill_check_requests
        SET status = 'resolved',
            resolved_at = NOW()
      WHERE id = $1`,
    [requestId]
  );

  await publish(campaignId, 'skill_check.resolved', {
    campaignId,
    requestId,
    groupCheck: request.groupCheck,
    success: resolvedSuccess,
    revealedDetailIds: revealed,
  });

  res.json({
    requestId,
    groupCheck: request.groupCheck,
    success: resolvedSuccess,
    revealedDetailIds: revealed,
  });
});

export default router;
