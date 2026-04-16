import { Router, Response } from 'express';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';

const router = Router({ mergeParams: true });

// GET /v1/campaigns/:campaignId/alerts
router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { rows } = await query(
    `SELECT id AS "alertId", alert_type AS "type", title, message, navigates_to AS "navigateTo", created_at AS "createdAt"
     FROM alerts WHERE campaign_id = $1 AND user_id = $2 AND is_dismissed = false ORDER BY created_at DESC`,
    [campaignId, req.user!.userId]
  );
  res.json(rows);
});

// PATCH /v1/campaigns/:campaignId/alerts/:alertId/dismiss
router.patch('/:alertId/dismiss', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, alertId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { rowCount } = await query(
    `UPDATE alerts SET is_dismissed = true, dismissed_at = NOW()
     WHERE id = $1 AND campaign_id = $2 AND user_id = $3`,
    [alertId, campaignId, req.user!.userId]
  );
  if (!rowCount) throw new AppError(404, 'Alert not found');
  res.status(204).send();
});

// POST /v1/campaigns/:campaignId/alerts/dismiss-all
router.post('/dismiss-all', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');
  await query(
    `UPDATE alerts SET is_dismissed = true, dismissed_at = NOW()
     WHERE campaign_id = $1 AND user_id = $2 AND is_dismissed = false`,
    [campaignId, req.user!.userId]
  );
  res.status(204).send();
});

export default router;
