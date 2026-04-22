import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query, getClient } from '../db/client';
import { assertRole } from './campaigns';
import { publish } from '../events';
import { indexSessionSummary } from '../services/campaignEmbeddingWrites';
import { createChatProvider } from '../services/chat';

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
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const { rows: [session] } = await client.query(
      `INSERT INTO sessions (campaign_id, started_by, name, status)
       VALUES ($1, $2, $3, 'active')
       RETURNING id AS "sessionId", campaign_id AS "campaignId", started_at AS "startedAt", status`,
      [campaignId, req.user!.userId, body.name ?? null]
    );
    await client.query(
      `UPDATE campaigns
       SET active_session_id = $1, current_mode = 'adventuring', updated_at = NOW()
       WHERE id = $2`,
      [session.sessionId, campaignId]
    );
    await client.query('COMMIT');
    res.status(201).json(session);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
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

  const client = await getClient();
  let session: { sessionId: string; endedAt: string; status: string } | undefined;
  try {
    await client.query('BEGIN');
    const { rows: [ended] } = await client.query(
      `UPDATE sessions SET status = 'ended', ended_at = NOW()
       WHERE id = $1 AND campaign_id = $2 AND status = 'active'
       RETURNING id AS "sessionId", ended_at AS "endedAt", status`,
      [sessionId, campaignId]
    );
    if (!ended) throw new AppError(404, 'Active session not found');
    session = ended;

    await client.query(
      `UPDATE campaigns
       SET active_session_id = NULL,
           active_encounter_id = NULL,
           current_mode = 'adventuring',
           updated_at = NOW()
       WHERE id = $1`,
      [campaignId]
    );

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  await publish(campaignId, 'session.ended', { campaignId, sessionId, endedAt: session!.endedAt });

  // Phase 1: placeholder recap from the structured timeline; Phase 6 adds DM AI recap UI.
  setImmediate(async () => {
    try {
      const { rows: events } = await query<{ summary: string }>(
        `SELECT summary
           FROM campaign_timeline_events
          WHERE session_id = $1
            AND visibility = 'public'
          ORDER BY occurred_at ASC
          LIMIT 200`,
        [sessionId]
      );

      const joined = events
        .map((e) => `- ${e.summary}`)
        .join('\n')
        .slice(0, 4000);

      const generatedSummary = joined
        ? `Session highlights (raw timeline):\n${joined}`
        : 'Session ended. AI-synthesized recap is pending (see Phase 6).';

      await query(
        `UPDATE sessions
         SET summary = $1, summary_generated_at = NOW()
         WHERE id = $2`,
        [generatedSummary, sessionId]
      );

      const { rows: [sessionNameRow] } = await query<{ name: string | null }>(
        `SELECT name FROM sessions WHERE id = $1`,
        [sessionId]
      );
      indexSessionSummary({
        campaignId,
        sessionId,
        name: sessionNameRow?.name ?? null,
        summary: generatedSummary,
      });

      await publish(campaignId, 'session.summary_ready', { campaignId, sessionId });
    } catch (err) {
      console.error('session summary generation failed', err);
    }
  });

  res.json({ ...session!, summaryPending: true });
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

// PATCH /v1/campaigns/:campaignId/sessions/:sessionId/summary  (DM — save edited recap)
router.patch('/:sessionId/summary', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, sessionId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  const { summary } = z.object({ summary: z.string().min(1).max(20000) }).parse(req.body ?? {});

  const { rows: [row] } = await query(
    `UPDATE sessions SET summary = $1, summary_generated_at = NOW()
      WHERE id = $2 AND campaign_id = $3 AND status = 'ended'
      RETURNING id AS "sessionId", summary`,
    [summary, sessionId, campaignId]
  );
  if (!row) throw new AppError(404, 'Ended session not found');

  indexSessionSummary({
    campaignId,
    sessionId,
    name: null,
    summary,
  });
  await publish(campaignId, 'session.summary_ready', { campaignId, sessionId });
  res.json(row);
});

// POST /v1/campaigns/:campaignId/sessions/:sessionId/recap
// Query: persist=0 — stream only; DM saves via PATCH .../summary
router.post('/:sessionId/recap', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, sessionId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  const persist =
    String(req.query.persist ?? '1') !== '0' && String(req.query.persist ?? '1') !== 'false';

  const [eventsRes, scenesRes, dispositionsRes, questsRes] = await Promise.all([
    query<{ summary: string; category: string; eventType: string; occurredAt: string }>(
      `SELECT summary, category, event_type AS "eventType", occurred_at AS "occurredAt"
         FROM campaign_timeline_events
        WHERE campaign_id = $1
          AND session_id = $2
          AND visibility = 'public'
        ORDER BY occurred_at ASC`,
      [campaignId, sessionId]
    ),
    query<{ name: string; finalSummary: string | null }>(
      `SELECT name, final_summary AS "finalSummary"
         FROM interaction_scenes
        WHERE campaign_id = $1
          AND session_id = $2
        ORDER BY started_at ASC`,
      [campaignId, sessionId]
    ),
    query<{ npcName: string; disposition: string; updatedAt: string }>(
      `SELECT n.name AS "npcName",
              d.disposition,
              d.updated_at AS "updatedAt"
         FROM npc_dispositions d
         JOIN npcs n ON n.id = d.npc_id
        WHERE n.campaign_id = $1
        ORDER BY d.updated_at DESC
        LIMIT 30`,
      [campaignId]
    ),
    query<{ title: string; status: string }>(
      `SELECT title, status
         FROM quests
        WHERE campaign_id = $1
        ORDER BY updated_at DESC
        LIMIT 30`,
      [campaignId]
    ),
  ]);

  const context = [
    'Public timeline events:',
    ...eventsRes.rows.map((e) => `- [${e.category}/${e.eventType}] ${e.summary}`),
    '',
    'Interaction scenes:',
    ...scenesRes.rows.map((s) => `- ${s.name}${s.finalSummary ? `: ${s.finalSummary}` : ''}`),
    '',
    'Recent NPC disposition updates:',
    ...dispositionsRes.rows.map((d) => `- ${d.npcName}: ${d.disposition}`),
    '',
    'Recent quest statuses:',
    ...questsRes.rows.map((q) => `- ${q.title}: ${q.status}`),
  ].join('\n');

  res.status(200);
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  const writeEvent = (event: Record<string, unknown>) => {
    res.write(JSON.stringify(event) + '\n');
  };

  let recapText = '';
  try {
    await createChatProvider().chat(
      [
        {
          role: 'system',
          content: [
            'You are generating a D&D session recap for the DM.',
            'Write concise, vivid prose in 2-5 short paragraphs.',
            'Include notable events, scene outcomes, disposition changes, quest movement, and loot/currency changes when present.',
            'Do not invent facts not grounded in context.',
          ].join('\n'),
        },
        { role: 'user', content: context },
      ],
      (chunk) => {
        recapText += chunk;
        writeEvent({ type: 'chunk', text: chunk });
      },
      { label: 'session-recap' }
    );

    const finalSummary = recapText.trim() || 'No recap generated.';
    if (persist) {
      await query(
        `UPDATE sessions
            SET summary = $1,
                summary_generated_at = NOW()
          WHERE id = $2 AND campaign_id = $3`,
        [finalSummary, sessionId, campaignId]
      );
      indexSessionSummary({
        campaignId,
        sessionId,
        name: null,
        summary: finalSummary,
      });
      await publish(campaignId, 'session.summary_ready', { campaignId, sessionId });
    }
    writeEvent({ type: 'done', persisted: persist, text: finalSummary });
  } catch (err) {
    writeEvent({
      type: 'error',
      message: err instanceof Error ? err.message : 'Failed to generate recap',
    });
  } finally {
    res.end();
  }
});

// GET /v1/campaigns/:campaignId/sessions/:sessionId/events
//
// Now reads from the structured timeline (replacing session_events). Returns
// the public-visibility slice unless the caller is the DM.
router.get('/:sessionId/events', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, sessionId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');

  const { rows } = await query(
    `SELECT id AS "eventId",
            category,
            event_type AS "eventType",
            visibility,
            actor_user_id AS "actorUserId",
            actor_character_id AS "actorCharacterId",
            actor_combatant_id AS "actorCombatantId",
            originated_via AS "originatedVia",
            summary,
            event_data AS "eventData",
            occurred_at AS "occurredAt"
       FROM campaign_timeline_events
      WHERE session_id = $1
        ${role === 'dm' ? '' : "AND visibility = 'public'"}
      ORDER BY occurred_at ASC`,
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

export default router;
