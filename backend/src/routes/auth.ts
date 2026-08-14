import { Router, Request, Response } from 'express';
import { requireAuth } from '../middleware/auth';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { AppError } from '../middleware/error';

const router = Router();
const ProfileSchema = z.object({
  defaultDdbUrl: z.string().url().max(500).nullable().optional(),
});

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
  try {
    const { rows: [user] } = await query(
      `SELECT id AS "userId", email, display_name AS "displayName",
              avatar_url AS "avatarUrl", default_ddb_url AS "defaultDdbUrl",
              created_at AS "createdAt"
       FROM users WHERE id = $1`,
      [req.user!.userId]
    );
    res.json(user);
    return;
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code !== '42703') throw err;
  }

  // Backward-compatible fallback when default_ddb_url migration has not yet been applied.
  const { rows: [legacyUser] } = await query(
    `SELECT id AS "userId", email, display_name AS "displayName",
            avatar_url AS "avatarUrl", created_at AS "createdAt"
     FROM users WHERE id = $1`,
    [req.user!.userId]
  );
  res.json({ ...legacyUser, defaultDdbUrl: null });
});

// GET /v1/auth/me/profile
router.get('/me/profile', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const { rows: [profile] } = await query(
      `SELECT id AS "userId", email, display_name AS "displayName",
              default_ddb_url AS "defaultDdbUrl", avatar_url AS "avatarUrl"
       FROM users
       WHERE id = $1`,
      [req.user!.userId]
    );
    res.json(profile);
    return;
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code !== '42703') throw err;
  }

  const { rows: [legacyProfile] } = await query(
    `SELECT id AS "userId", email, display_name AS "displayName", avatar_url AS "avatarUrl"
     FROM users
     WHERE id = $1`,
    [req.user!.userId]
  );
  res.json({ ...legacyProfile, defaultDdbUrl: null });
});

// PATCH /v1/auth/me/profile
router.patch('/me/profile', requireAuth, async (req: AuthRequest, res: Response) => {
  const body = ProfileSchema.parse(req.body);
  try {
    const { rows: [profile] } = await query(
      `UPDATE users
       SET default_ddb_url = $1, updated_at = NOW()
       WHERE id = $2
       RETURNING id AS "userId", email, display_name AS "displayName",
                 default_ddb_url AS "defaultDdbUrl", avatar_url AS "avatarUrl"`,
      [body.defaultDdbUrl ?? null, req.user!.userId]
    );
    res.json(profile);
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === '42703') {
      throw new AppError(503, 'Profile URL storage is unavailable until migration 008_user_default_ddb_url.sql is applied.');
    }
    throw err;
  }
});

// GET /v1/auth/me/importable-characters
//
// Lists the requesting user's own characters across every campaign they
// own, used by character-link dialogs to offer "import inventory and gold
// from a previous campaign". Characters with empty inventory but non-zero
// gold are still useful; the UI filters the picker.
//
// Optional ?excludeCampaignId=<uuid> filters out the campaign the link
// dialog is currently targeting (you can't usefully import from yourself).
router.get('/me/importable-characters', requireAuth, async (req: AuthRequest, res: Response) => {
  const userId = req.user!.userId;
  const exclude = typeof req.query.excludeCampaignId === 'string' ? req.query.excludeCampaignId : null;

  const { rows } = await query<{
    characterId: string;
    campaignId: string;
    campaignName: string;
    name: string;
    class: string;
    level: number;
    itemCount: number;
    gp: number;
    lastSyncedAt: string | null;
  }>(
    `SELECT c.id              AS "characterId",
            c.campaign_id     AS "campaignId",
            ca.name           AS "campaignName",
            c.name,
            c.class,
            c.level,
            COALESCE(jsonb_array_length(c.inventory), 0) AS "itemCount",
            COALESCE((c.currency->>'gp')::int, 0)        AS gp,
            c.last_synced_at  AS "lastSyncedAt"
       FROM characters c
       JOIN campaigns ca ON ca.id = c.campaign_id
      WHERE c.owner_user_id = $1
        AND ($2::uuid IS NULL OR c.campaign_id <> $2::uuid)
      ORDER BY ca.created_at DESC, c.updated_at DESC`,
    [userId, exclude]
  );

  res.json(rows);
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
