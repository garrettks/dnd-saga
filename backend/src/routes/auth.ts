import { Router, Request, Response } from 'express';
import { requireAuth } from '../middleware/auth';
import { AuthRequest } from '../types';
import { query } from '../db/client';

const router = Router();

// POST /v1/auth/profile
// Called by the Cognito post-confirmation Lambda trigger.
// Creates the users row in our DB on first sign-up.
router.post('/profile', async (req: Request, res: Response) => {
  const { sub, email, name } = req.body as { sub: string; email: string; name?: string };
  const { rows: [user] } = await query(
    `INSERT INTO users (cognito_user_id, email, display_name)
     VALUES ($1, $2, $3)
     ON CONFLICT (cognito_user_id) DO UPDATE SET email = EXCLUDED.email
     RETURNING id AS "userId", email, display_name AS "displayName"`,
    [sub, email, name ?? email.split('@')[0]]
  );
  res.status(201).json(user);
});

// GET /v1/auth/me
router.get('/me', requireAuth, async (req: AuthRequest, res: Response) => {
  const { rows: [user] } = await query(
    `SELECT id AS "userId", email, display_name AS "displayName", avatar_url AS "avatarUrl", created_at AS "createdAt"
     FROM users WHERE id = $1`,
    [req.user!.userId]
  );
  res.json(user);
});

export default router;
