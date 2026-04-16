import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';

const router = Router({ mergeParams: true });

// GET /v1/campaigns/:campaignId/scribe/pending  (DM only)
router.get('/pending', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const { rows } = await query(
    `SELECT se.id AS "entryId", se.raw_text AS "text", pr.clarification_question AS "clarificationQuestion",
            se.session_id AS "sessionId", se.submitted_by AS "submittedBy", se.submitted_at AS "submittedAt"
     FROM scribe_entries se
     JOIN pending_reviews pr ON pr.scribe_entry_id = se.id
     WHERE se.campaign_id = $1 AND pr.status = 'pending'
     ORDER BY se.submitted_at ASC`,
    [campaignId]
  );
  res.json(rows);
});

// GET /v1/campaigns/:campaignId/scribe/mine
router.get('/mine', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const { userId } = req.user!;
  await assertRole(userId, campaignId, 'any');

  const { rows } = await query(
    `SELECT se.id AS "entryId", se.raw_text AS "text", se.status,
            pr.clarification_question AS "clarificationQuestion",
            se.session_id AS "sessionId", se.submitted_at AS "submittedAt"
     FROM scribe_entries se
     LEFT JOIN pending_reviews pr ON pr.scribe_entry_id = se.id AND pr.status = 'pending'
     WHERE se.campaign_id = $1 AND se.submitted_by = $2
     ORDER BY se.submitted_at DESC`,
    [campaignId, userId]
  );
  res.json(rows);
});

const ResolveSchema = z.object({
  action: z.enum(['answer', 'skip']),
  response: z.string().optional(),
});

// POST /v1/campaigns/:campaignId/scribe/:entryId/resolve
router.post('/:entryId/resolve', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, entryId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { action, response } = ResolveSchema.parse(req.body);
  if (action === 'answer' && !response) throw new AppError(400, 'response required when action is answer');

  const status = action === 'skip' ? 'skipped' : 'answered';
  const { rows: [updated] } = await query(
    `UPDATE pending_reviews pr
     SET status = $1, user_response = $2, resolved_at = NOW(), resolved_by = $3
     FROM scribe_entries se
     WHERE pr.scribe_entry_id = se.id AND se.id = $4 AND se.campaign_id = $5
     RETURNING se.id AS "entryId"`,
    [status, response ?? null, req.user!.userId, entryId, campaignId]
  );
  if (!updated) throw new AppError(404, 'Entry not found');

  const newEntryStatus = action === 'skip' ? 'skipped' : 'processing';
  await query(`UPDATE scribe_entries SET status = $1 WHERE id = $2`, [newEntryStatus, entryId]);
  // TODO: If answered, re-trigger AI parsing Lambda with the clarification

  res.json({ entryId: updated.entryId, status: newEntryStatus });
});

export default router;
