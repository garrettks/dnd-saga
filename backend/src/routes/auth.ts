import { Router, Request, Response } from 'express';
import { requireAuth } from '../middleware/auth';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';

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

// ---------------------------------------------------------------------------
// Local auth endpoints — only meaningful when AUTH_PROVIDER=local
// ---------------------------------------------------------------------------

const RegisterSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  displayName: z.string().min(1).max(100),
});

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

function signLocalToken(userId: string, email: string, displayName: string): string {
  return jwt.sign(
    { sub: userId, email, name: displayName },
    process.env.JWT_SECRET!,
    { algorithm: 'HS256', expiresIn: '30d' }
  );
}

// POST /v1/auth/local/register
router.post('/local/register', async (req: Request, res: Response) => {
  if (process.env.AUTH_PROVIDER !== 'local') {
    res.status(404).json({ error: 'Not found' });
    return;
  }

  const parsed = RegisterSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0].message });
    return;
  }

  const { email, password, displayName } = parsed.data;

  const { rows: existing } = await query('SELECT id FROM users WHERE email = $1', [email]);
  if (existing.length > 0) {
    res.status(409).json({ error: 'An account with that email already exists' });
    return;
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const cognitoUserId = `local-${uuidv4()}`;

  const { rows: [user] } = await query(
    `INSERT INTO users (cognito_user_id, email, display_name, password_hash)
     VALUES ($1, $2, $3, $4)
     RETURNING id AS "userId", email, display_name AS "displayName"`,
    [cognitoUserId, email, displayName, passwordHash]
  );

  const token = signLocalToken(user.userId, user.email, user.displayName);
  res.status(201).json({ token, user });
});

// POST /v1/auth/local/login
router.post('/local/login', async (req: Request, res: Response) => {
  if (process.env.AUTH_PROVIDER !== 'local') {
    res.status(404).json({ error: 'Not found' });
    return;
  }

  const parsed = LoginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0].message });
    return;
  }

  const { email, password } = parsed.data;

  const { rows: [user] } = await query(
    `SELECT id AS "userId", email, display_name AS "displayName", password_hash AS "passwordHash"
     FROM users WHERE email = $1`,
    [email]
  );

  if (!user || !user.passwordHash) {
    res.status(401).json({ error: 'Invalid email or password' });
    return;
  }

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    res.status(401).json({ error: 'Invalid email or password' });
    return;
  }

  const token = signLocalToken(user.userId, user.email, user.displayName);
  res.json({ token, user: { userId: user.userId, email: user.email, displayName: user.displayName } });
});

export default router;
