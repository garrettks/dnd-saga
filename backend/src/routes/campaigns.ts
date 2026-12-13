import { Router, Response } from 'express';
import { z } from 'zod';
import crypto from 'crypto';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query, getClient } from '../db/client';
import { publish } from '../events';
import { emitTimelineEvent } from '../services/timeline';
import { resolveD20WithInspiration } from '../services/inspirationRolls';

// Sub-routers (each handles /:campaignId/... requests)
import membersRouter from './members';
import charactersRouter from './characters';
import characterPersonalRouter from './characterPersonal';
import sessionsRouter from './sessions';
import npcsRouter from './npcs';
import locationsRouter from './locations';
import questsRouter from './quests';
import factionsRouter from './factions';
import inventoryRouter from './inventory';
import encountersRouter from './encounters';
import combatStatsRouter from './combatStats';
import restRouter from './rest';
import alertsRouter from './alerts';
import enemiesRouter from './enemies';
import timelineRouter from './timeline';
import locationDetailsRouter from './locationDetails';
import interactionScenesRouter from './interactionScenes';
import skillCheckRequestsRouter from './skillCheckRequests';
import dmAdjustRouter from './dmAdjust';
import partyRouter from './party';
import dmAiRouter from './dmAi';
import playerAiRouter from './playerAi';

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
       c.status,
       COALESCE(
         c.active_session_id,
         (
           SELECT s.id
           FROM sessions s
           WHERE s.campaign_id = c.id AND s.status = 'active'
           ORDER BY s.started_at DESC
           LIMIT 1
         )
       ) AS "activeSessionId",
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
       VALUES ($1, $2, $3, true, 'adventuring')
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
       cm.role,
       c.current_mode      AS "currentMode",
       c.rest_type         AS "restType",
       c.status,
       c.campaign_summary  AS "campaignSummary",
       c.active_encounter_id AS "activeEncounterId",
       COALESCE(
         c.active_session_id,
         (
           SELECT s.id
           FROM sessions s
           WHERE s.campaign_id = c.id AND s.status = 'active'
           ORDER BY s.started_at DESC
           LIMIT 1
         )
       ) AS "activeSessionId",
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

// POST /v1/campaigns/:campaignId/complete
router.post('/:campaignId/complete', requireAuth, async (req: AuthRequest, res: Response) => {
  const { userId } = req.user!;
  const { campaignId } = req.params;
  await assertRole(userId, campaignId, 'dm');

  const { rows: [campaign] } = await query(
    `UPDATE campaigns
     SET status = 'complete',
         current_mode = 'adventuring',
         active_session_id = NULL,
         active_encounter_id = NULL,
         campaign_summary = COALESCE(campaign_summary, 'Campaign marked complete.'),
         campaign_summary_generated_at = COALESCE(campaign_summary_generated_at, NOW()),
         updated_at = NOW()
     WHERE id = $1
     RETURNING id AS "campaignId", status, campaign_summary AS "campaignSummary"`,
    [campaignId]
  );
  res.json(campaign);
});

// POST /v1/campaigns/:campaignId/reopen
router.post('/:campaignId/reopen', requireAuth, async (req: AuthRequest, res: Response) => {
  const { userId } = req.user!;
  const { campaignId } = req.params;
  await assertRole(userId, campaignId, 'dm');

  const { rows: [campaign] } = await query(
    `UPDATE campaigns
     SET status = 'active', updated_at = NOW()
     WHERE id = $1
     RETURNING id AS "campaignId", status`,
    [campaignId]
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
  mode: z.enum(['adventuring', 'combat', 'rest']),
  restType: z.enum(['short', 'long']).optional(),
});

async function restoreWarlockPactSlots(campaignId: string): Promise<void> {
  const { rows: chars } = await query<{
    id: string;
    spellcasting: Array<{ className: string; slotsMax: Record<string, number> }> | null;
    spell_slots:  Record<string, number> | null;
  }>(
    `SELECT id, spellcasting, spell_slots FROM characters WHERE campaign_id = $1`,
    [campaignId]
  );

  for (const ch of chars) {
    if (!ch.spellcasting || !ch.spell_slots) continue;
    const warlock = ch.spellcasting.find((sc) => sc.className?.toLowerCase() === 'warlock');
    if (!warlock?.slotsMax) continue;

    const updated = { ...ch.spell_slots };
    let changed = false;
    for (const [level, maxCount] of Object.entries(warlock.slotsMax)) {
      if ((maxCount ?? 0) > 0) {
        updated[level] = maxCount;
        changed = true;
      }
    }
    if (!changed) continue;

    await query(
      `UPDATE characters SET spell_slots = $1::jsonb, updated_at = NOW() WHERE id = $2 AND campaign_id = $3`,
      [JSON.stringify(updated), ch.id, campaignId]
    );
  }
}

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
     RETURNING id AS "campaignId", current_mode AS "currentMode",
               active_encounter_id AS "activeEncounterId",
               active_session_id AS "activeSessionId"`,
    [mode, restType ?? null, campaignId]
  );

  // Keep rest_events in sync with the mode flag. Entering rest mode opens a
  // new active rest_event (the rest routes key off this row); leaving rest
  // mode closes any still-active rest. Without this the rest endpoints all
  // 404 with "No active rest" because the rest_events row never existed.
  if (mode === 'rest' && restType) {
    // Avoid stacking: close any prior active rest first.
    await query(
      `UPDATE rest_events SET status = 'completed', ended_at = NOW()
        WHERE campaign_id = $1 AND status = 'active'`,
      [campaignId]
    );
    await query(
      `INSERT INTO rest_events (campaign_id, session_id, rest_type, status)
       VALUES ($1, $2, $3, 'active')`,
      [campaignId, campaign.activeSessionId ?? null, restType]
    );
  } else {
    // Read the rest type before closing, so we know what to restore.
    const { rows: [activeRest] } = await query<{ restType: 'short' | 'long' | null }>(
      `SELECT rest_type AS "restType" FROM rest_events WHERE campaign_id = $1 AND status = 'active' LIMIT 1`,
      [campaignId]
    );

    await query(
      `UPDATE rest_events SET status = 'completed', ended_at = NOW()
        WHERE campaign_id = $1 AND status = 'active'`,
      [campaignId]
    );

    if (activeRest?.restType === 'long') {
      await query(
        `UPDATE characters
            SET spell_slots          = COALESCE(CASE WHEN spell_slots_max IS NOT NULL AND spell_slots_max != '{}'::jsonb THEN spell_slots_max ELSE spell_slots END, spell_slots),
                arcane_recovery_used = false,
                hit_dice_current     = LEAST(
                  level,
                  GREATEST(1, COALESCE(hit_dice_current, level) + GREATEST(1, FLOOR(level::numeric / 2)::smallint))
                ),
                features = CASE
                  WHEN features IS NOT NULL AND jsonb_array_length(features) > 0 THEN (
                    SELECT jsonb_agg(
                      CASE WHEN f->>'rechargeOn' IS NOT NULL AND (f->>'usesMax') IS NOT NULL
                        THEN f || jsonb_build_object('usesRemaining', (f->>'usesMax')::int)
                        ELSE f
                      END
                    ) FROM jsonb_array_elements(features) AS f
                  )
                  ELSE features
                END,
                updated_at = NOW()
          WHERE campaign_id = $1`,
        [campaignId]
      );
      await query(
        `UPDATE character_custom_actions
            SET uses_remaining = uses_max, updated_at = NOW()
          WHERE campaign_id = $1 AND uses_max IS NOT NULL AND recharge IS NOT NULL`,
        [campaignId]
      );
    } else if (activeRest?.restType === 'short') {
      await restoreWarlockPactSlots(campaignId);
      await query(
        `UPDATE characters
            SET features = CASE
                  WHEN features IS NOT NULL AND jsonb_array_length(features) > 0 THEN (
                    SELECT jsonb_agg(
                      CASE WHEN f->>'rechargeOn' = 'short' AND (f->>'usesMax') IS NOT NULL
                        THEN f || jsonb_build_object('usesRemaining', (f->>'usesMax')::int)
                        ELSE f
                      END
                    ) FROM jsonb_array_elements(features) AS f
                  )
                  ELSE features
                END,
                updated_at = NOW()
          WHERE campaign_id = $1`,
        [campaignId]
      );
      await query(
        `UPDATE character_custom_actions
            SET uses_remaining = uses_max, updated_at = NOW()
          WHERE campaign_id = $1 AND uses_max IS NOT NULL AND recharge = 'short'`,
        [campaignId]
      );
    }

    if (activeRest?.restType === 'long' || activeRest?.restType === 'short') {
      const { rows: chars } = await query<{ id: string }>(
        `SELECT id FROM characters WHERE campaign_id = $1`,
        [campaignId]
      );
      for (const ch of chars) {
        await publish(campaignId, 'character.resources_updated', { campaignId, characterId: ch.id });
      }
    }
  }

  await publish(campaignId, 'campaign.mode_changed', {
    campaignId,
    mode,
    encounterId: campaign.activeEncounterId,
    activeEncounterId: campaign.activeEncounterId,
    restType,
  });

  if (mode === 'rest' && restType) {
    await emitTimelineEvent({
      campaignId,
      category: 'adventuring',
      eventType: restType === 'short' ? 'short_rest' : 'long_rest',
      actor: { userId },
      visibility: 'public',
      originatedVia: 'dm_direct',
      summary: `${restType === 'short' ? 'Short' : 'Long'} rest started.`,
      data: { restType, phase: 'started' },
    });
  }

  res.json(campaign);
});

// ---------------------------------------------------------------------------
// DM dice prompt launcher (works outside of combat)
// ---------------------------------------------------------------------------

const DicePromptBroadcastSchema = z.object({
  targetUserIds: z.array(z.string().uuid()).min(1),
  type: z.enum(['check', 'save', 'custom']),
  label: z.string().min(1).max(80),
  dice: z.string().regex(/^\d*d\d+([+-]\d+)?$/i, 'Expected dice like 1d20+3'),
  advantage: z.enum(['none', 'advantage', 'disadvantage']).optional(),
  meta: z.record(z.unknown()).optional(),
  /** Skill name (e.g. 'perception') — backend looks up character modifier for checks. */
  skill: z.string().max(40).optional(),
  /** Ability abbreviation (e.g. 'dex') — backend looks up saving throw modifier. */
  ability: z.string().max(10).optional(),
});

// POST /v1/campaigns/:campaignId/dice-prompts
router.post('/:campaignId/dice-prompts', requireAuth, async (req: AuthRequest, res: Response) => {
  const { userId } = req.user!;
  const { campaignId } = req.params;
  await assertRole(userId, campaignId, 'dm');

  const body = DicePromptBroadcastSchema.parse(req.body);

  const { rows: members } = await query<{ userId: string }>(
    `SELECT user_id AS "userId" FROM campaign_members WHERE campaign_id = $1`,
    [campaignId]
  );
  const allowed = new Set(members.map((m) => m.userId));
  const targets = body.targetUserIds.filter((id) => allowed.has(id));
  if (targets.length === 0) throw new AppError(400, 'No valid targets in this campaign');

  // Fetch characters for modifier lookup (one character per player)
  const { rows: chars } = await query<{
    userId: string;
    skills: unknown;
    savingThrows: unknown;
    inspiration: boolean;
  }>(
    `SELECT COALESCE(assigned_user_id, owner_user_id) AS "userId",
            skills,
            saving_throws AS "savingThrows",
            inspiration
       FROM characters
      WHERE campaign_id = $1
        AND COALESCE(assigned_user_id, owner_user_id) = ANY($2::uuid[])`,
    [campaignId, targets]
  );
  const charByUser = new Map(chars.map((c) => [c.userId, c]));

  for (const targetUserId of targets) {
    const char = charByUser.get(targetUserId);
    let modifier = 0;
    let inspirationAvailable = false;

    if (char) {
      inspirationAvailable = char.inspiration === true;
      if (body.skill && body.type === 'check') {
        const skillsMap = char.skills as Record<string, { mod?: number }> | null;
        modifier = typeof skillsMap?.[body.skill]?.mod === 'number' ? skillsMap[body.skill].mod! : 0;
      } else if (body.ability && body.type === 'save') {
        const savesMap = char.savingThrows as Record<string, { mod?: number }> | null;
        modifier = typeof savesMap?.[body.ability]?.mod === 'number' ? savesMap[body.ability].mod! : 0;
      }
    }

    const promptId = crypto.randomUUID();
    const meta = {
      ...(body.meta ?? {}),
      ...(body.skill ? { skill: body.skill } : {}),
      ...(body.ability ? { ability: body.ability } : {}),
      skillModifier: modifier,
      modifier,
      inspirationAvailable,
      pendingPromptId: promptId,
    };

    await query(
      `INSERT INTO pending_dice_prompts (id, campaign_id, target_user_id, type, label, dice, advantage, meta)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [promptId, campaignId, targetUserId, body.type, body.label, body.dice, body.advantage ?? 'none', JSON.stringify(meta)]
    );

    await publish(campaignId, 'dice.prompt', {
      campaignId,
      targetUserId,
      type: body.type,
      label: body.label,
      dice: body.dice,
      advantage: body.advantage ?? 'none',
      meta,
    });
  }

  res.status(201).json({ campaignId, targets: targets.length });
});

// GET /v1/campaigns/:campaignId/dice-prompts/pending
router.get('/:campaignId/dice-prompts/pending', requireAuth, async (req: AuthRequest, res: Response) => {
  const { userId } = req.user!;
  const { campaignId } = req.params;
  await assertRole(userId, campaignId, 'any');

  const { rows } = await query<{
    id: string;
    type: string;
    label: string;
    dice: string;
    advantage: string;
    meta: unknown;
    result: number | null;
  }>(
    `SELECT id, type, label, dice, advantage, meta, result
       FROM pending_dice_prompts
      WHERE campaign_id = $1::uuid AND target_user_id = $2
      ORDER BY created_at ASC`,
    [campaignId, userId]
  );

  res.json(rows.map((r) => ({
    id: r.id,
    type: r.type,
    label: r.label,
    dice: r.dice,
    advantage: r.advantage as 'none' | 'advantage' | 'disadvantage',
    meta: (r.meta ?? {}) as Record<string, unknown>,
    result: r.result ?? null,
  })));
});

// GET /v1/campaigns/:campaignId/dice-prompts/active  (DM only — see all submitted results)
router.get('/:campaignId/dice-prompts/active', requireAuth, async (req: AuthRequest, res: Response) => {
  const { userId } = req.user!;
  const { campaignId } = req.params;
  await assertRole(userId, campaignId, 'dm');

  const { rows } = await query<{
    promptId: string;
    targetUserId: string;
    characterName: string | null;
    label: string;
    result: number | null;
    submittedAt: string | null;
  }>(
    `SELECT p.id AS "promptId",
            p.target_user_id AS "targetUserId",
            c.name AS "characterName",
            p.label,
            p.result,
            p.submitted_at AS "submittedAt"
       FROM pending_dice_prompts p
       LEFT JOIN characters c ON c.campaign_id = p.campaign_id
                              AND COALESCE(c.assigned_user_id, c.owner_user_id) = p.target_user_id::uuid
      WHERE p.campaign_id = $1::uuid
      ORDER BY p.created_at ASC`,
    [campaignId]
  );

  res.json(rows);
});

// DELETE /v1/campaigns/:campaignId/dice-prompts/:promptId
router.delete('/:campaignId/dice-prompts/:promptId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { userId } = req.user!;
  const { campaignId, promptId } = req.params;
  await assertRole(userId, campaignId, 'any');

  await query(
    `DELETE FROM pending_dice_prompts
      WHERE id = $1::uuid AND campaign_id = $2::uuid AND target_user_id = $3`,
    [promptId, campaignId, userId]
  );
  res.status(204).send();
});

// DELETE /v1/campaigns/:campaignId/dice-prompts  (DM only — bulk dismiss all active prompts)
router.delete('/:campaignId/dice-prompts', requireAuth, async (req: AuthRequest, res: Response) => {
  const { userId } = req.user!;
  const { campaignId } = req.params;
  await assertRole(userId, campaignId, 'dm');

  await query(
    `DELETE FROM pending_dice_prompts WHERE campaign_id = $1::uuid`,
    [campaignId]
  );

  await publish(campaignId, 'dice.prompts_dismissed', { campaignId });
  res.status(204).send();
});

// PATCH /v1/campaigns/:campaignId/dice-prompts/:promptId/result  (player — submit roll result)
const DicePromptResultSchema = z.object({
  total: z.number().int().min(1).max(200),
  d20: z.number().int().min(1).max(20).optional(),
  d20FaceValue2: z.number().int().min(1).max(20).optional(),
});

router.patch('/:campaignId/dice-prompts/:promptId/result', requireAuth, async (req: AuthRequest, res: Response) => {
  const { userId } = req.user!;
  const { campaignId, promptId } = req.params;
  await assertRole(userId, campaignId, 'any');

  const body = DicePromptResultSchema.parse(req.body);

  const { rows: [prompt] } = await query<{
    label: string;
    dice: string;
    advantage: 'none' | 'advantage' | 'disadvantage';
    meta: Record<string, unknown> | null;
  }>(
    `SELECT label, dice, advantage, meta
       FROM pending_dice_prompts
      WHERE id = $1::uuid AND campaign_id = $2::uuid AND target_user_id = $3`,
    [promptId, campaignId, userId]
  );
  if (!prompt) throw new AppError(404, 'Prompt not found');

  let total = body.total;

  const { rows: chars } = await query<{ characterId: string; name: string }>(
    `SELECT id AS "characterId", name
       FROM characters
      WHERE campaign_id = $1
        AND COALESCE(assigned_user_id, owner_user_id) = $2
      LIMIT 1`,
    [campaignId, userId]
  );
  const characterName = chars[0]?.name ?? null;
  const characterId = chars[0]?.characterId ?? null;
  const isD20Prompt = /^1d20([+-]\d+)?$/i.test(prompt.dice.trim());
  const promptModifier = typeof prompt.meta?.modifier === 'number'
    ? prompt.meta.modifier
    : typeof prompt.meta?.skillModifier === 'number'
      ? prompt.meta.skillModifier
      : (() => {
        const match = prompt.dice.trim().match(/^1d20([+-]\d+)$/i);
        return match ? parseInt(match[1], 10) : 0;
      })();
  let inspirationUsed = false;
  let inspirationD20: number | null = null;
  if (isD20Prompt && body.d20 != null && characterId) {
    const roll = await resolveD20WithInspiration({
      campaignId,
      characterId,
      primaryD20: body.d20,
      secondaryD20: body.d20FaceValue2,
      mode: prompt.advantage ?? 'none',
      reason: `Automatic inspiration on ${prompt.label}`,
      actionContext: {
        campaignId,
        actorUserId: userId,
        originatedVia: 'player_action',
      },
    });
    total = roll.d20 + promptModifier;
    inspirationUsed = roll.inspirationUsed;
    inspirationD20 = roll.inspirationD20;
  }

  await query(
    `UPDATE pending_dice_prompts
        SET result = $1, submitted_at = now()
      WHERE id = $2::uuid AND campaign_id = $3::uuid AND target_user_id = $4`,
    [total, promptId, campaignId, userId]
  );

  await publish(campaignId, 'dice.prompt_result', {
    campaignId,
    playerUserId: userId,
    characterName,
    label: prompt.label,
    total,
    promptId,
    inspirationUsed,
    inspirationD20,
  });

  res.json({ total, inspirationUsed, inspirationD20 });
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
router.use('/:campaignId/npcs', npcsRouter);
router.use('/:campaignId/locations', locationsRouter);
router.use('/:campaignId/quests', questsRouter);
router.use('/:campaignId/factions', factionsRouter);
router.use('/:campaignId/inventory', inventoryRouter);
router.use('/:campaignId/encounters', encountersRouter);
router.use('/:campaignId/stats', combatStatsRouter);
router.use('/:campaignId/rest', restRouter);
router.use('/:campaignId/alerts', alertsRouter);
router.use('/:campaignId/enemies', enemiesRouter);
router.use('/:campaignId/timeline', timelineRouter);
router.use('/:campaignId/location-details', locationDetailsRouter);
router.use('/:campaignId/interaction-scenes', interactionScenesRouter);
router.use('/:campaignId/skill-check-requests', skillCheckRequestsRouter);
router.use('/:campaignId/adjust', dmAdjustRouter);
router.use('/:campaignId/party', partyRouter);
router.use('/:campaignId/dm-ai', dmAiRouter);
router.use('/:campaignId/player-ai', playerAiRouter);

export default router;
