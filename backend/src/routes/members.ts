import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';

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

  await query(`UPDATE campaign_members SET role = 'player' WHERE campaign_id = $1 AND user_id = $2`, [campaignId, req.user!.userId]);
  await query(`UPDATE campaign_members SET role = 'dm'     WHERE campaign_id = $1 AND user_id = $2`, [campaignId, targetUserId]);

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

export default router;
