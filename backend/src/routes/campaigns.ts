import { Router, Response } from 'express';
import { z } from 'zod';
import crypto from 'crypto';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query, getClient } from '../db/client';
import { publish } from '../events';

// Sub-routers (each handles /:campaignId/... requests)
import membersRouter from './members';
import charactersRouter from './characters';
import characterPersonalRouter from './characterPersonal';
import sessionsRouter from './sessions';
import scribeRouter from './scribe';
import npcsRouter from './npcs';
import locationsRouter from './locations';
import questsRouter from './quests';
import factionsRouter from './factions';
import inventoryRouter from './inventory';
import encountersRouter from './encounters';
import combatStatsRouter from './combatStats';
import restRouter from './rest';
import alertsRouter from './alerts';

const router = Router();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function generateInviteCode(): string {
  return crypto.randomBytes(6).toString('base64url').toUpperCase().slice(0, 8);
}

export async function assertRole(
  userId: string,
  campaignId: string,
  role: 'dm' | 'any'
): Promise<string> {
  const { rows } = await query<{ role: string }>(
    `SELECT role FROM campaign_members WHERE campaign_id = $1 AND user_id = $2`,
    [campaignId, userId]
  );
  if (!rows[0]) throw new AppError(404, 'Campaign not found');
  if (role === 'dm' && rows[0].role !== 'dm') throw new AppError(403, 'DM access required');
  return rows[0].role;
}

// ---------------------------------------------------------------------------
// Collection routes — must appear before /:campaignId to avoid conflicts
// ---------------------------------------------------------------------------

// GET /v1/campaigns
router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { rows } = await query(
    `SELECT
       c.id              AS "campaignId",
       c.name,
       c.description,
       cm.role,
       c.current_mode   AS "currentMode",
       COUNT(cm2.user_id)::int AS "memberCount",
       c.created_at     AS "createdAt"
     FROM campaigns c
     JOIN campaign_members cm  ON c.id = cm.campaign_id AND cm.user_id = $1
     JOIN campaign_members cm2 ON c.id = cm2.campaign_id
     GROUP BY c.id, cm.role
     ORDER BY c.created_at DESC`,
    [req.user!.userId]
  );
  res.json(rows);
});

const CreateCampaignSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
});

// POST /v1/campaigns
router.post('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const body = CreateCampaignSchema.parse(req.body);
  const { userId } = req.user!;
  const inviteCode = generateInviteCode();

  const client = await getClient();
  try {
    await client.query('BEGIN');

    const { rows: [campaign] } = await client.query(
      `INSERT INTO campaigns (name, description, invite_code, invite_code_active, current_mode)
       VALUES ($1, $2, $3, true, 'exploration')
       RETURNING id AS "campaignId", name, description,
                 invite_code AS "inviteCode", current_mode AS "currentMode"`,
      [body.name, body.description ?? null, inviteCode]
    );

    await client.query(
      `INSERT INTO campaign_members (campaign_id, user_id, role) VALUES ($1, $2, 'dm')`,
      [campaign.campaignId, userId]
    );

    await client.query(
      `INSERT INTO party_currency (campaign_id) VALUES ($1)`,
      [campaign.campaignId]
    );

    await client.query('COMMIT');
    res.status(201).json(campaign);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

// POST /v1/campaigns/join
const JoinSchema = z.object({ inviteCode: z.string().min(1) });

router.post('/join', requireAuth, async (req: AuthRequest, res: Response) => {
  const { inviteCode } = JoinSchema.parse(req.body);
  const { userId } = req.user!;

  const { rows: [campaign] } = await query(
    `SELECT id, name FROM campaigns WHERE invite_code = $1 AND invite_code_active = true`,
    [inviteCode]
  );
  if (!campaign) throw new AppError(404, 'Invalid or revoked invite code');

  // Idempotent — ignore if already a member
  await query(
    `INSERT INTO campaign_members (campaign_id, user_id, role)
     VALUES ($1, $2, 'player')
     ON CONFLICT (campaign_id, user_id) DO NOTHING`,
    [campaign.id, userId]
  );

  res.json({ campaignId: campaign.id, name: campaign.name, role: 'player' });
});

// ---------------------------------------------------------------------------
// Instance routes
// ---------------------------------------------------------------------------

// GET /v1/campaigns/:campaignId
router.get('/:campaignId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { userId } = req.user!;
  const { campaignId } = req.params;

  const { rows: [campaign] } = await query(
    `SELECT
       c.id                AS "campaignId",
       c.name,
       c.description,
       c.current_mode      AS "currentMode",
       c.active_encounter_id AS "activeEncounterId",
       c.active_session_id   AS "activeSessionId",
       CASE WHEN cm.role = 'dm' THEN c.invite_code ELSE NULL END AS "inviteCode",
       c.created_at        AS "createdAt"
     FROM campaigns c
     JOIN campaign_members cm ON c.id = cm.campaign_id AND cm.user_id = $1
     WHERE c.id = $2`,
    [userId, campaignId]
  );
  if (!campaign) throw new AppError(404, 'Campaign not found');

  const { rows: members } = await query(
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

  res.json({ ...campaign, members });
});

const UpdateCampaignSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(500).optional(),
});

// PATCH /v1/campaigns/:campaignId
router.patch('/:campaignId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { userId } = req.user!;
  const { campaignId } = req.params;
  await assertRole(userId, campaignId, 'dm');

  const body = UpdateCampaignSchema.parse(req.body);
  const sets: string[] = ['updated_at = NOW()'];
  const values: unknown[] = [];
  let i = 1;
  if (body.name !== undefined) { sets.push(`name = $${i++}`); values.push(body.name); }
  if (body.description !== undefined) { sets.push(`description = $${i++}`); values.push(body.description); }

  values.push(campaignId);
  const { rows: [campaign] } = await query(
    `UPDATE campaigns SET ${sets.join(', ')} WHERE id = $${i}
     RETURNING id AS "campaignId", name, description, current_mode AS "currentMode"`,
    values
  );
  res.json(campaign);
});

// DELETE /v1/campaigns/:campaignId
router.delete('/:campaignId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { userId } = req.user!;
  const { campaignId } = req.params;
  await assertRole(userId, campaignId, 'dm');
  await query(`DELETE FROM campaigns WHERE id = $1`, [campaignId]);
  res.status(204).send();
});

// POST /v1/campaigns/:campaignId/invite/regenerate
router.post('/:campaignId/invite/regenerate', requireAuth, async (req: AuthRequest, res: Response) => {
  const { userId } = req.user!;
  const { campaignId } = req.params;
  await assertRole(userId, campaignId, 'dm');

  const inviteCode = generateInviteCode();
  await query(
    `UPDATE campaigns SET invite_code = $1, invite_code_active = true, invite_code_updated_at = NOW()
     WHERE id = $2`,
    [inviteCode, campaignId]
  );
  res.json({ inviteCode });
});

// DELETE /v1/campaigns/:campaignId/invite
router.delete('/:campaignId/invite', requireAuth, async (req: AuthRequest, res: Response) => {
  const { userId } = req.user!;
  const { campaignId } = req.params;
  await assertRole(userId, campaignId, 'dm');
  await query(
    `UPDATE campaigns SET invite_code_active = false, invite_code_updated_at = NOW() WHERE id = $1`,
    [campaignId]
  );
  res.status(204).send();
});

const ModeSchema = z.object({
  mode: z.enum(['exploration', 'combat', 'rest']),
  restType: z.enum(['short', 'long']).optional(),
});

// POST /v1/campaigns/:campaignId/mode
router.post('/:campaignId/mode', requireAuth, async (req: AuthRequest, res: Response) => {
  const { userId } = req.user!;
  const { campaignId } = req.params;
  await assertRole(userId, campaignId, 'dm');

  const { mode, restType } = ModeSchema.parse(req.body);
  if (mode === 'rest' && !restType) throw new AppError(400, 'restType required when entering rest mode');

  const { rows: [campaign] } = await query(
    `UPDATE campaigns SET current_mode = $1, rest_type = $2, updated_at = NOW()
     WHERE id = $3
     RETURNING id AS "campaignId", current_mode AS "currentMode", active_encounter_id AS "activeEncounterId"`,
    [mode, restType ?? null, campaignId]
  );

  await publish(campaignId, 'campaign.mode_changed', {
    mode,
    activeEncounterId: campaign.activeEncounterId,
    restType,
  });

  res.json(campaign);
});

// ---------------------------------------------------------------------------
// Mount campaign-scoped sub-routers
// All sub-routers use mergeParams: true to access :campaignId
// ---------------------------------------------------------------------------

router.use('/:campaignId/members', membersRouter);
router.use('/:campaignId/characters', charactersRouter);
// Personal character sub-routes: must be mounted at the specific :characterId level
router.use('/:campaignId/characters/:characterId', characterPersonalRouter);
router.use('/:campaignId/sessions', sessionsRouter);
router.use('/:campaignId/scribe', scribeRouter);
router.use('/:campaignId/npcs', npcsRouter);
router.use('/:campaignId/locations', locationsRouter);
router.use('/:campaignId/quests', questsRouter);
router.use('/:campaignId/factions', factionsRouter);
router.use('/:campaignId/inventory', inventoryRouter);
router.use('/:campaignId/encounters', encountersRouter);
router.use('/:campaignId/stats', combatStatsRouter);
router.use('/:campaignId/rest', restRouter);
router.use('/:campaignId/alerts', alertsRouter);

export default router;
