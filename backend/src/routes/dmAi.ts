import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query, getClient } from '../db/client';
import { assertRole } from './campaigns';
import { createChatProvider } from '../services/chat';
import { buildCampaignContext } from '../services/campaignContext';
import { clampHistory } from '../services/chatContext';
import { applyAction, bulkApply, WorldActionSchema } from '../services/worldActions';
import { resolveCharacterByName } from '../services/characterNameResolver';
import {
  getOrCreateOpenDraft,
  runDmNarrationExtract,
} from '../services/dmNarrationExtract';
import { publish } from '../events';
import { indexLocation, reindexNpcFromDatabase } from '../services/campaignEmbeddingWrites';
import { emitTimelineEvent } from '../services/timeline';
import { runWorldBuildChat } from '../services/worldBuildChat';

const router = Router({ mergeParams: true });

const ChatTurnSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().min(1).max(4000),
});

const AskSchema = z.object({
  message: z.string().min(1).max(4000).optional(),
  question: z.string().min(1).max(4000).optional(),
  conversationHistory: z.array(ChatTurnSchema).max(40).optional(),
}).refine((v) => Boolean(v.message ?? v.question), {
  message: 'message is required',
});

const NarrateSchema = z.object({
  message: z.string().min(1).max(4000).optional(),
  question: z.string().min(1).max(4000).optional(),
  conversationHistory: z.array(ChatTurnSchema).max(40).optional(),
  sessionId: z.string().uuid().optional(),
  sceneId: z.string().uuid().nullable().optional(),
}).refine((v) => Boolean(v.message ?? v.question), {
  message: 'message is required',
});

async function loadDraftWithProposals(campaignId: string, dmUserId: string, draftId: string) {
  const { rows: [draft] } = await query<{
    id: string;
    campaignId: string;
    dmUserId: string;
    sessionId: string | null;
    sceneId: string | null;
    status: string;
    chatHistory: unknown;
    askHistory: unknown;
    createdAt: string;
    appliedAt: string | null;
  }>(
    `SELECT id,
            campaign_id AS "campaignId",
            dm_user_id AS "dmUserId",
            session_id AS "sessionId",
            scene_id AS "sceneId",
            status,
            chat_history AS "chatHistory",
            ask_history AS "askHistory",
            created_at AS "createdAt",
            applied_at AS "appliedAt"
       FROM dm_narration_drafts
      WHERE id = $1 AND campaign_id = $2 AND dm_user_id = $3`,
    [draftId, campaignId, dmUserId]
  );
  if (!draft) throw new AppError(404, 'Draft not found');

  const { rows: proposals } = await query<{
    id: string;
    kind: string;
    payload: unknown;
    summary: string;
    proposedRefs: unknown;
    unresolvedRefs: unknown;
    orderIndex: number;
    status: string;
    error: string | null;
    createdAt: string;
  }>(
    `SELECT id, kind, payload, summary,
            proposed_refs AS "proposedRefs",
            unresolved_refs AS "unresolvedRefs",
            order_index AS "orderIndex",
            status, error, created_at AS "createdAt"
       FROM dm_draft_proposals
      WHERE draft_id = $1
      ORDER BY order_index ASC, created_at ASC`,
    [draftId]
  );

  return { draft, proposals };
}

// POST /v1/campaigns/:campaignId/dm-ai/ask
router.post('/ask', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const dmUserId = req.user!.userId;
  await assertRole(dmUserId, campaignId, 'dm');
  const body = AskSchema.parse(req.body ?? {});
  const message = (body.message ?? body.question ?? '').trim();

  res.status(200);
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const writeEvent = (event: Record<string, unknown>) => {
    res.write(JSON.stringify(event) + '\n');
  };

  try {
    // Load persisted ask history from the open draft (get-or-create so the
    // column is always available even if the DM has never used narrate).
    const draft = await getOrCreateOpenDraft(campaignId, dmUserId);
    const { rows: [draftRow] } = await query<{ askHistory: unknown }>(
      `SELECT ask_history AS "askHistory" FROM dm_narration_drafts WHERE id = $1`,
      [draft.id]
    );
    const rawHistory = Array.isArray(draftRow?.askHistory) ? draftRow.askHistory : [];
    const history = clampHistory(
      (rawHistory as { role: string; content: string }[])
        .filter((t) => t.role === 'user' || t.role === 'assistant')
        .map((t) => ({ role: t.role as 'user' | 'assistant', content: t.content })),
      { maxTurns: 12, maxChars: 5000 }
    );

    writeEvent({ type: 'status', message: 'Building campaign context\u2026' });
    const context = await buildCampaignContext(campaignId, {
      includeDm: true,
      question: message,
    });
    const systemPrompt = [
      'You are the DM campaign assistant for a D&D game.',
      'Answer clearly and concisely using the campaign context. Prefer concrete names and IDs from context.',
      'Never fabricate canon; if the context is missing detail, say that plainly.',
      'Use ENTITY UUIDs from context for any tool or note that references a specific character, NPC, location, faction, or quest.',
      '',
      '--- CAMPAIGN CONTEXT ---',
      context.text,
      '--- END CAMPAIGN CONTEXT ---',
    ].join('\n');

    let assistantText = '';
    await createChatProvider().chat(
      [
        { role: 'system', content: systemPrompt },
        ...history.map((t) => ({ role: t.role, content: t.content })),
        { role: 'user', content: message },
      ],
      (chunk) => {
        assistantText += chunk;
        writeEvent({ type: 'chunk', text: chunk });
      },
      { label: 'dm-ask', thinkingBudget: 8000, maxOutputTokens: 2048 }
    );

    // Persist the completed turn to the draft so the next request has context.
    const newHistory = [
      ...history,
      { role: 'user' as const, content: message },
      { role: 'assistant' as const, content: assistantText },
    ];
    await query(
      `UPDATE dm_narration_drafts SET ask_history = $1::jsonb WHERE id = $2`,
      [JSON.stringify(newHistory), draft.id]
    );

    writeEvent({ type: 'done', draftId: draft.id });
  } catch (err) {
    writeEvent({
      type: 'error',
      message: err instanceof Error ? err.message : 'DM Ask failed',
    });
  } finally {
    res.end();
  }
});

// POST /v1/campaigns/:campaignId/dm-ai/narrate
router.post('/narrate', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const dmUserId = req.user!.userId;
  await assertRole(dmUserId, campaignId, 'dm');
  const body = NarrateSchema.parse(req.body ?? {});
  const message = (body.message ?? body.question ?? '').trim();

  res.status(200);
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const writeEvent = (event: Record<string, unknown>) => {
    res.write(JSON.stringify(event) + '\n');
  };

  try {
    const result = await runDmNarrationExtract(
      {
        campaignId,
        dmUserId,
        message,
        conversationHistory: body.conversationHistory ?? [],
        sessionId: body.sessionId ?? null,
        sceneId: body.sceneId ?? null,
      },
      {
        onChunk: (chunk) => writeEvent({ type: 'chunk', text: chunk }),
        onStatus: (message) => writeEvent({ type: 'status', message }),
        onProposal: (proposal) => writeEvent({ type: 'proposal', proposal }),
      }
    );
    writeEvent({
      type: 'draft',
      draftId: result.draftId,
      proposalCount: result.proposalCount,
      assistantText: result.assistantText,
    });
    writeEvent({ type: 'done' });
  } catch (err) {
    writeEvent({
      type: 'error',
      message: err instanceof Error ? err.message : 'DM narrate failed',
    });
  } finally {
    res.end();
  }
});

// GET /v1/campaigns/:campaignId/dm-ai/drafts
router.get('/drafts', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const dmUserId = req.user!.userId;
  await assertRole(dmUserId, campaignId, 'dm');

  const { rows: [row] } = await query<{ id: string }>(
    `SELECT id
       FROM dm_narration_drafts
      WHERE campaign_id = $1 AND dm_user_id = $2 AND status = 'open'
      ORDER BY created_at DESC
      LIMIT 1`,
    [campaignId, dmUserId]
  );
  if (!row) {
    res.json({ draft: null, proposals: [] });
    return;
  }
  res.json(await loadDraftWithProposals(campaignId, dmUserId, row.id));
});

// GET /v1/campaigns/:campaignId/dm-ai/drafts/:draftId
router.get('/drafts/:draftId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, draftId } = req.params;
  const dmUserId = req.user!.userId;
  await assertRole(dmUserId, campaignId, 'dm');
  res.json(await loadDraftWithProposals(campaignId, dmUserId, draftId));
});

// POST /v1/campaigns/:campaignId/dm-ai/drafts
router.post('/drafts', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const dmUserId = req.user!.userId;
  await assertRole(dmUserId, campaignId, 'dm');
  const body = z.object({
    sessionId: z.string().uuid().optional(),
    sceneId: z.string().uuid().nullable().optional(),
  }).parse(req.body ?? {});
  const draft = await getOrCreateOpenDraft(
    campaignId,
    dmUserId,
    body.sessionId ?? null,
    body.sceneId ?? null
  );
  res.status(201).json(draft);
});

// DELETE /v1/campaigns/:campaignId/dm-ai/drafts/:draftId
router.delete('/drafts/:draftId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, draftId } = req.params;
  const dmUserId = req.user!.userId;
  await assertRole(dmUserId, campaignId, 'dm');
  const { rowCount } = await query(
    `UPDATE dm_narration_drafts
        SET status = 'discarded'
      WHERE id = $1 AND campaign_id = $2 AND dm_user_id = $3 AND status = 'open'`,
    [draftId, campaignId, dmUserId]
  );
  if (!rowCount) throw new AppError(404, 'Open draft not found');
  res.status(204).send();
});

// POST /v1/campaigns/:campaignId/dm-ai/drafts/:draftId/clear-table-log
// Empties persisted Table log chat + dismisses pending proposals (world data wipes
// do not remove this; the model would still see old turns via conversationHistory).
router.post('/drafts/:draftId/clear-table-log', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, draftId } = req.params;
  const dmUserId = req.user!.userId;
  await assertRole(dmUserId, campaignId, 'dm');

  const client = await getClient();
  try {
    await client.query('BEGIN');
    const { rowCount } = await client.query(
      `UPDATE dm_narration_drafts
          SET chat_history = '[]'::jsonb,
              ask_history = '[]'::jsonb,
              scene_id = NULL
        WHERE id = $1 AND campaign_id = $2 AND dm_user_id = $3 AND status = 'open'`,
      [draftId, campaignId, dmUserId]
    );
    if (!rowCount) {
      await client.query('ROLLBACK');
      throw new AppError(404, 'Open draft not found');
    }
    await client.query(
      `UPDATE dm_draft_proposals
          SET status = 'dismissed'
        WHERE draft_id = $1
          AND status IN ('pending', 'edited')`,
      [draftId]
    );
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }

  await publish(campaignId, 'dm_draft.cleared', { campaignId, draftId });
  res.status(204).send();
});

// POST /v1/campaigns/:campaignId/dm-ai/drafts/:draftId/clear-ask
router.post('/drafts/:draftId/clear-ask', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, draftId } = req.params;
  const dmUserId = req.user!.userId;
  await assertRole(dmUserId, campaignId, 'dm');

  const { rowCount } = await query(
    `UPDATE dm_narration_drafts
        SET ask_history = '[]'::jsonb
      WHERE id = $1 AND campaign_id = $2 AND dm_user_id = $3 AND status = 'open'`,
    [draftId, campaignId, dmUserId]
  );
  if (!rowCount) throw new AppError(404, 'Open draft not found');

  res.status(204).send();
});

// PATCH /v1/campaigns/:campaignId/dm-ai/drafts/:draftId/proposals/:proposalId
router.patch('/drafts/:draftId/proposals/:proposalId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, draftId, proposalId } = req.params;
  const dmUserId = req.user!.userId;
  await assertRole(dmUserId, campaignId, 'dm');
  const body = z.object({
    payload: z.unknown().optional(),
    summary: z.string().min(1).max(500).optional(),
  }).parse(req.body ?? {});

  const { rows: [proposal] } = await query<{ kind: string }>(
    `SELECT p.kind
       FROM dm_draft_proposals p
       JOIN dm_narration_drafts d ON d.id = p.draft_id
      WHERE p.id = $1 AND p.draft_id = $2
        AND d.campaign_id = $3 AND d.dm_user_id = $4`,
    [proposalId, draftId, campaignId, dmUserId]
  );
  if (!proposal) throw new AppError(404, 'Proposal not found');

  if (body.payload !== undefined) {
    WorldActionSchema.parse({ kind: proposal.kind, payload: body.payload });
  }

  const sets: string[] = [`status = 'edited'`];
  const values: unknown[] = [];
  let i = 1;
  if (body.payload !== undefined) {
    sets.push(`payload = $${i++}::jsonb`);
    values.push(JSON.stringify(body.payload));
  }
  if (body.summary !== undefined) {
    sets.push(`summary = $${i++}`);
    values.push(body.summary);
  }

  // For transfer actions, recompute unresolved_refs after any payload patch.
  if (
    body.payload !== undefined &&
    (proposal.kind === 'transfer_currency' || proposal.kind === 'transfer_item')
  ) {
    const p = body.payload as Record<string, unknown>;
    type UnresolvedRef = { field: string; name: string; candidates?: { id: string; name: string }[] };
    const unresolvedRefs: UnresolvedRef[] = [];
    for (const field of ['sourceCharacterName', 'targetCharacterName']) {
      const name = p[field];
      if (typeof name !== 'string') continue;
      const res = await resolveCharacterByName(campaignId, name);
      if (!res || 'candidates' in res) {
        unresolvedRefs.push({ field, name, candidates: res?.candidates ?? [] });
      }
    }
    sets.push(`unresolved_refs = $${i++}::jsonb`);
    values.push(JSON.stringify(unresolvedRefs));
  }

  values.push(proposalId);
  const { rows: [updated] } = await query(
    `UPDATE dm_draft_proposals
        SET ${sets.join(', ')}
      WHERE id = $${i}
      RETURNING id, kind, payload, summary, unresolved_refs AS "unresolvedRefs", status, order_index AS "orderIndex"`,
    values
  );
  await publish(campaignId, 'dm_draft.proposal_updated', {
    campaignId,
    draftId,
    proposalId,
  });
  res.json(updated);
});

// PATCH /v1/campaigns/:campaignId/dm-ai/drafts/:draftId/proposal-order
router.patch('/drafts/:draftId/proposal-order', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, draftId } = req.params;
  const dmUserId = req.user!.userId;
  await assertRole(dmUserId, campaignId, 'dm');

  const body = z.object({
    proposalIds: z.array(z.string().uuid()).min(1),
  }).parse(req.body ?? {});

  const { rows: [draft] } = await query<{ id: string }>(
    `SELECT d.id
       FROM dm_narration_drafts d
      WHERE d.id = $1 AND d.campaign_id = $2 AND d.dm_user_id = $3 AND d.status = 'open'`,
    [draftId, campaignId, dmUserId]
  );
  if (!draft) throw new AppError(404, 'Open draft not found');

  const { rows: existing } = await query<{ id: string }>(
    `SELECT id FROM dm_draft_proposals WHERE draft_id = $1`,
    [draftId]
  );
  const existingSet = new Set(existing.map((r) => r.id));
  if (body.proposalIds.length !== existingSet.size) {
    throw new AppError(400, 'proposalIds must list every proposal on the draft exactly once');
  }
  for (const id of body.proposalIds) {
    if (!existingSet.has(id)) throw new AppError(400, 'Unknown proposal id in ordering');
  }

  const client = await getClient();
  try {
    await client.query('BEGIN');
    let ord = 0;
    for (const proposalId of body.proposalIds) {
      await client.query(
        `UPDATE dm_draft_proposals SET order_index = $1 WHERE id = $2 AND draft_id = $3`,
        [ord++, proposalId, draftId]
      );
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }

  await publish(campaignId, 'dm_draft.proposal_updated', {
    campaignId,
    draftId,
    proposalId: body.proposalIds[0] ?? '',
  });

  res.status(204).send();
});

// DELETE /v1/campaigns/:campaignId/dm-ai/drafts/:draftId/proposals/:proposalId
router.delete('/drafts/:draftId/proposals/:proposalId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, draftId, proposalId } = req.params;
  const dmUserId = req.user!.userId;
  await assertRole(dmUserId, campaignId, 'dm');

  const { rowCount } = await query(
    `UPDATE dm_draft_proposals p
        SET status = 'dismissed'
       FROM dm_narration_drafts d
      WHERE p.id = $1
        AND p.draft_id = $2
        AND d.id = p.draft_id
        AND d.campaign_id = $3
        AND d.dm_user_id = $4`,
    [proposalId, draftId, campaignId, dmUserId]
  );
  if (!rowCount) throw new AppError(404, 'Proposal not found');
  res.status(204).send();
});

// POST /v1/campaigns/:campaignId/dm-ai/drafts/:draftId/apply
router.post('/drafts/:draftId/apply', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, draftId } = req.params;
  const dmUserId = req.user!.userId;
  await assertRole(dmUserId, campaignId, 'dm');

  const { rows: [draft] } = await query<{
    sessionId: string | null;
    sceneId: string | null;
  }>(
    `SELECT session_id AS "sessionId", scene_id AS "sceneId"
       FROM dm_narration_drafts
      WHERE id = $1 AND campaign_id = $2 AND dm_user_id = $3`,
    [draftId, campaignId, dmUserId]
  );
  if (!draft) throw new AppError(404, 'Draft not found');

  const outcomes = await bulkApply(draftId, {
    campaignId,
    sessionId: draft.sessionId,
    sceneId: draft.sceneId,
    actorUserId: dmUserId,
    originatedVia: 'dm_ai_narrate',
  });

  await publish(campaignId, 'dm_draft.applied', {
    campaignId,
    draftId,
    outcomes,
  });

  res.json({ draftId, outcomes });
});

// ─── World Builder ───────────────────────────────────────────────────────────

const BuildSchema = z.object({
  message: z.string().min(1).max(4000),
  conversationHistory: z.array(z.object({
    role: z.enum(['user', 'assistant']),
    content: z.string().min(1).max(4000),
  })).max(20).default([]),
  entityHint: z.enum(['location', 'npc', 'location_detail']).optional(),
});

const BuildApplyLocationSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().optional(),
  parentLocationId: z.string().uuid().optional(),
  notes: z.string().optional(),
  dmNotes: z.string().optional(),
  showInWorldRoster: z.boolean().optional(),
});

const BuildApplyNpcSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().optional(),
  locationId: z.string().uuid().optional(),
  notes: z.string().optional(),
  dmNotes: z.string().optional(),
  showInWorldRoster: z.boolean().optional(),
  travelsWithParty: z.boolean().optional(),
});

const BuildApplyLocationDetailSchema = z.object({
  name: z.string().min(1).max(200),
  locationId: z.string().uuid(),
  visibleSummary: z.string().max(2000).optional(),
  hiddenDescription: z.string().max(5000).optional(),
  skill: z.enum([
    'perception', 'investigation', 'arcana', 'history', 'nature',
    'religion', 'insight', 'medicine', 'survival', 'other',
  ]).optional(),
  dc: z.number().int().min(1).max(40).optional(),
});

const BuildApplySchema = z.object({
  kind: z.enum(['location', 'npc', 'location_detail']),
  payload: z.record(z.unknown()),
});

// POST /v1/campaigns/:campaignId/dm-ai/build
router.post('/build', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const dmUserId = req.user!.userId;
  await assertRole(dmUserId, campaignId, 'dm');
  const body = BuildSchema.parse(req.body ?? {});

  res.status(200);
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const writeEvent = (event: Record<string, unknown>) => {
    res.write(JSON.stringify(event) + '\n');
  };

  try {
    await runWorldBuildChat(
      {
        campaignId,
        message: body.message,
        conversationHistory: body.conversationHistory,
        entityHint: body.entityHint,
      },
      {
        onStatus: (message) => writeEvent({ type: 'status', message }),
        onChunk: (text) => writeEvent({ type: 'chunk', text }),
        onProposal: (proposal) => writeEvent({ type: 'proposal', proposal }),
      }
    );
    writeEvent({ type: 'done' });
  } catch (err) {
    writeEvent({
      type: 'error',
      message: err instanceof Error ? err.message : 'World build failed',
    });
  } finally {
    res.end();
  }
});

// POST /v1/campaigns/:campaignId/dm-ai/build/apply
router.post('/build/apply', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const dmUserId = req.user!.userId;
  await assertRole(dmUserId, campaignId, 'dm');

  const { kind, payload } = BuildApplySchema.parse(req.body ?? {});

  if (kind === 'location') {
    const body = BuildApplyLocationSchema.parse(payload);
    const showWorld = body.showInWorldRoster ?? false;

    const { rows: [location] } = await query<{ id: string; name: string }>(
      `INSERT INTO locations (campaign_id, name, description, parent_location_id, notes, dm_notes, is_current_party_location, show_in_world_roster)
       VALUES ($1,$2,$3,$4,$5,$6,FALSE,$7)
       RETURNING id, name`,
      [campaignId, body.name, body.description ?? null, body.parentLocationId ?? null,
       body.notes ?? null, body.dmNotes ?? null, showWorld]
    );

    indexLocation({
      campaignId,
      locationId: location.id,
      name: body.name,
      description: body.description ?? null,
      notes: body.notes ?? null,
      dmNotes: body.dmNotes ?? null,
      isCurrent: false,
    });

    await emitTimelineEvent({
      campaignId,
      category: 'adventuring',
      eventType: 'dm_note',
      actor: { userId: dmUserId },
      visibility: 'dm_only',
      originatedVia: 'dm_ai_build',
      summary: `DM created location: ${body.name}`,
      data: { locationId: location.id },
      refs: [{ entityType: 'location', entityId: location.id, label: body.name }],
    });

    await publish(campaignId, 'world.location_created', { locationId: location.id, name: location.name });
    return res.status(201).json({ id: location.id, name: location.name });
  }

  if (kind === 'npc') {
    const body = BuildApplyNpcSchema.parse(payload);
    const travels = body.travelsWithParty ?? false;
    const showInWorldRoster = travels ? true : (body.showInWorldRoster ?? false);

    const { rows: [npc] } = await query<{ id: string; name: string }>(
      `INSERT INTO npcs (campaign_id, name, description, status, location_id, notes, dm_notes, show_in_world_roster, travels_with_party)
       VALUES ($1,$2,$3,'alive',$4,$5,$6,$7,$8)
       RETURNING id, name`,
      [campaignId, body.name, body.description ?? null, body.locationId ?? null,
       body.notes ?? null, body.dmNotes ?? null, showInWorldRoster, travels]
    );

    await reindexNpcFromDatabase(campaignId, npc.id);

    await emitTimelineEvent({
      campaignId,
      category: 'adventuring',
      eventType: 'npc_introduced',
      actor: { userId: dmUserId },
      visibility: 'dm_only',
      originatedVia: 'dm_ai_build',
      summary: `DM created NPC: ${body.name}`,
      data: { npcId: npc.id, locationId: body.locationId ?? null },
      refs: [{ entityType: 'npc', entityId: npc.id, label: body.name }],
    });

    await publish(campaignId, 'world.npc_created', { npcId: npc.id, name: npc.name });
    return res.status(201).json({ id: npc.id, name: npc.name });
  }

  if (kind === 'location_detail') {
    const body = BuildApplyLocationDetailSchema.parse(payload);

    const action = WorldActionSchema.parse({
      kind: 'create_location_detail',
      payload: {
        locationId: body.locationId,
        name: body.name,
        visibleSummary: body.visibleSummary,
        hiddenDescription: body.hiddenDescription,
        skill: body.skill ?? 'perception',
        dc: body.dc ?? null,
        questId: null,
      },
    });

    const result = await applyAction(action, {
      campaignId,
      actorUserId: dmUserId,
      originatedVia: 'dm_ai_build',
    });

    await publish(campaignId, 'world.location_detail_created', {
      detailId: result.resultId,
      locationId: body.locationId,
    });

    return res.status(201).json({ id: result.resultId, name: body.name });
  }

  throw new AppError(400, 'Unknown kind');
});

export default router;
