import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';
import { publish } from '../events';

const router = Router({ mergeParams: true });

// GET /v1/campaigns/:campaignId/sessions
router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { rows } = await query(
    `SELECT id AS "sessionId", name, started_at AS "startedAt", ended_at AS "endedAt",
            status, (summary IS NOT NULL) AS "summaryAvailable"
     FROM sessions WHERE campaign_id = $1 ORDER BY started_at DESC`,
    [campaignId]
  );
  res.json(rows);
});

const CreateSessionSchema = z.object({ name: z.string().max(100).optional() });

// POST /v1/campaigns/:campaignId/sessions
router.post('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { rows: [active] } = await query(
    `SELECT id FROM sessions WHERE campaign_id = $1 AND status = 'active'`,
    [campaignId]
  );
  if (active) throw new AppError(409, 'A session is already active');

  const body = CreateSessionSchema.parse(req.body);
  const { rows: [session] } = await query(
    `INSERT INTO sessions (campaign_id, started_by, name, status)
     VALUES ($1, $2, $3, 'active')
     RETURNING id AS "sessionId", campaign_id AS "campaignId", started_at AS "startedAt", status`,
    [campaignId, req.user!.userId, body.name ?? null]
  );
  res.status(201).json(session);
});

// GET /v1/campaigns/:campaignId/sessions/:sessionId
router.get('/:sessionId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, sessionId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { rows: [session] } = await query(
    `SELECT s.id AS "sessionId", s.name, s.started_at AS "startedAt", s.ended_at AS "endedAt",
            s.status, s.summary,
            COALESCE(json_agg(e.id) FILTER (WHERE e.id IS NOT NULL), '[]') AS "encounterIds"
     FROM sessions s
     LEFT JOIN encounters e ON e.session_id = s.id
     WHERE s.id = $1 AND s.campaign_id = $2
     GROUP BY s.id`,
    [sessionId, campaignId]
  );
  if (!session) throw new AppError(404, 'Session not found');
  res.json(session);
});

// POST /v1/campaigns/:campaignId/sessions/:sessionId/end
router.post('/:sessionId/end', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, sessionId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { rows: [session] } = await query(
    `UPDATE sessions SET status = 'ended', ended_at = NOW()
     WHERE id = $1 AND campaign_id = $2 AND status = 'active'
     RETURNING id AS "sessionId", ended_at AS "endedAt", status`,
    [sessionId, campaignId]
  );
  if (!session) throw new AppError(404, 'Active session not found');

  await publish(campaignId, 'session.ended', { sessionId, endedAt: session.endedAt });
  // TODO: Trigger async AI summary generation Lambda

  res.json({ ...session, summaryPending: true });
});

// GET /v1/campaigns/:campaignId/sessions/:sessionId/summary
router.get('/:sessionId/summary', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, sessionId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { rows: [session] } = await query(
    `SELECT summary, summary_generated_at AS "generatedAt"
     FROM sessions WHERE id = $1 AND campaign_id = $2`,
    [sessionId, campaignId]
  );
  if (!session) throw new AppError(404, 'Session not found');
  if (!session.summary) throw new AppError(404, 'Summary not yet available');

  res.json({ sessionId, summary: session.summary, generatedAt: session.generatedAt });
});

// GET /v1/campaigns/:campaignId/sessions/:sessionId/events
router.get('/:sessionId/events', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, sessionId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { rows } = await query(
    `SELECT id AS "eventId", event_type AS "eventType", event_data AS "eventData",
            scribe_entry_id AS "scribeEntryId", created_at AS "createdAt"
     FROM session_events WHERE session_id = $1 ORDER BY created_at ASC`,
    [sessionId]
  );
  res.json(rows);
});

// GET /v1/campaigns/:campaignId/sessions/:sessionId/stats
router.get('/:sessionId/stats', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, sessionId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const { rows: [stats] } = await query(
    `SELECT session_id AS "sessionId", encounter_count AS "encounterCount",
            per_character_stats AS "perCharacter", totals, computed_at AS "computedAt"
     FROM session_stats_summary WHERE session_id = $1`,
    [sessionId]
  );
  // Stats may not exist yet if no encounters have ended
  res.json(stats ?? { sessionId, encounterCount: 0, perCharacter: [], totals: {} });
});

// POST /v1/campaigns/:campaignId/sessions/:sessionId/scribe
router.post('/:sessionId/scribe', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, sessionId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { text } = z.object({ text: z.string().min(1) }).parse(req.body);
  const { rows: [entry] } = await query(
    `INSERT INTO scribe_entries (campaign_id, session_id, submitted_by, raw_text, status)
     VALUES ($1, $2, $3, $4, 'processing')
     RETURNING id AS "entryId", status`,
    [campaignId, sessionId, req.user!.userId, text]
  );
  // TODO: Trigger async AI parsing Lambda
  res.status(202).json(entry);
});

// GET /v1/campaigns/:campaignId/sessions/:sessionId/scribe
router.get('/:sessionId/scribe', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, sessionId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { rows } = await query(
    `SELECT id AS "entryId", raw_text AS "text", status, submitted_by AS "submittedBy",
            submitted_at AS "submittedAt", parsed_json AS "parsedEvents"
     FROM scribe_entries WHERE session_id = $1 ORDER BY submitted_at ASC`,
    [sessionId]
  );
  res.json(rows);
});

export default router;
