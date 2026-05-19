import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';
import { createChatProvider } from '../services/chat';
import { buildCampaignContext } from '../services/campaignContext';
import { clampHistory } from '../services/chatContext';
import { emitTimelineEvent } from '../services/timeline';

const router = Router({ mergeParams: true });

const ChatSchema = z.object({
  message: z.string().min(1).max(2000),
  conversationHistory: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().min(1).max(4000),
      })
    )
    .max(20)
    .optional(),
  // Which character to narrate for. Defaults to the caller's linked character.
  // Any campaign member can act as scribe for any character.
  characterId: z.string().uuid().optional(),
});

const LOG_ACTION_TOOL = {
  name: 'log_player_action',
  description:
    'Commit a short public timeline entry describing what the player character did. ' +
    'Call this once per turn when the player describes a meaningful in-world action worth recording. ' +
    'Do NOT call it for questions, rules lookups, or out-of-character chat.',
  parameters: {
    type: 'object',
    properties: {
      summary: {
        type: 'string',
        description:
          'One or two sentences in past tense, third person. Use the character name. Max 200 characters.',
        maxLength: 200,
      },
      category: {
        type: 'string',
        enum: ['combat', 'adventuring', 'interaction'],
        description: 'The nature of the action.',
      },
    },
    required: ['summary', 'category'],
  },
};

const VALID_CATEGORIES = new Set(['combat', 'adventuring', 'interaction']);

// POST /v1/campaigns/:campaignId/player-ai/chat
router.post('/chat', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const userId = req.user!.userId;
  await assertRole(userId, campaignId, 'any');

  const body = ChatSchema.parse(req.body ?? {});

  // Resolve target character: use the requested characterId if provided,
  // otherwise fall back to the caller's linked character.
  let characterId: string | null = null;
  let characterName = 'the character';

  if (body.characterId) {
    // Validate the requested character belongs to this campaign.
    const { rows: [charRow] } = await query<{ id: string; name: string }>(
      `SELECT id, name FROM characters WHERE id = $1 AND campaign_id = $2`,
      [body.characterId, campaignId]
    );
    if (!charRow) throw new AppError(404, 'Character not found in this campaign');
    characterId = charRow.id;
    characterName = charRow.name;
  } else {
    // Fall back to caller's linked character.
    const { rows: [memberRow] } = await query<{ characterId: string | null; name: string | null }>(
      `SELECT cm.character_id AS "characterId", c.name
         FROM campaign_members cm
         LEFT JOIN characters c ON c.id = cm.character_id
        WHERE cm.campaign_id = $1 AND cm.user_id = $2`,
      [campaignId, userId]
    );
    if (!memberRow) throw new AppError(403, 'Not a member of this campaign');
    characterId = memberRow.characterId;
    if (memberRow.name) characterName = memberRow.name;
  }

  res.status(200);
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const writeEvent = (event: Record<string, unknown>) => {
    res.write(JSON.stringify(event) + '\n');
  };

  try {
    const ctx = await buildCampaignContext(campaignId, {
      includeDm: false,
      viewerCharacterId: characterId ?? undefined,
      question: body.message,
      tokenBudget: 3000,
    });

    const systemPrompt = [
      `You are a chronicle assistant for ${characterName} in a D&D 5e campaign.`,
      `Help the player narrate their character's actions in vivid, in-world terms and record meaningful moments to the shared campaign timeline.`,
      ``,
      `RULES:`,
      `- Only record actions ${characterName} is actually taking. Do not assert facts about the world, NPCs, or other characters that the DM hasn't established.`,
      `- Timeline entries must be concise (1–2 sentences, past tense, third person, use the character's name).`,
      `- Call log_player_action when the player describes a meaningful in-world action. Skip it for questions, rules lookups, or out-of-character conversation.`,
      `- All entries are public — never record anything the DM hasn't revealed to players.`,
      `- If the player's message is a question or casual chat rather than an action, just respond helpfully without calling the tool.`,
      ``,
      `CAMPAIGN CONTEXT:`,
      ctx.text,
    ].join('\n');

    const history = clampHistory(body.conversationHistory ?? [], { maxTurns: 16, maxChars: 8000 });
    const provider = createChatProvider();

    // Phase 1: stream the narrative response the player reads.
    let assistantText = '';
    await provider.chat(
      [
        { role: 'system', content: systemPrompt },
        ...history,
        { role: 'user', content: body.message },
      ],
      (chunk) => {
        assistantText += chunk;
        writeEvent({ type: 'chunk', text: chunk });
      },
      { label: 'player-ai-chat', maxOutputTokens: 512 }
    );

    // Phase 2: non-streaming tool extraction to decide whether to log.
    const { toolCalls } = await provider.extractWithTools(
      [
        { role: 'system', content: systemPrompt },
        ...history,
        { role: 'user', content: body.message },
        { role: 'assistant', content: assistantText },
      ],
      [LOG_ACTION_TOOL],
      { label: 'player-ai-log', maxOutputTokens: 256 }
    );

    for (const call of toolCalls) {
      if (call.name !== 'log_player_action') continue;

      const summary = String(call.arguments.summary ?? '').slice(0, 200).trim();
      const rawCategory = String(call.arguments.category ?? '');
      const category = VALID_CATEGORIES.has(rawCategory)
        ? (rawCategory as 'combat' | 'adventuring' | 'interaction')
        : 'adventuring';

      if (!summary) continue;

      writeEvent({ type: 'status', message: 'Recording to timeline…' });

      const event = await emitTimelineEvent({
        campaignId,
        category,
        eventType: 'player.action_logged',
        actor: {
          userId,
          ...(characterId ? { characterId } : {}),
        },
        visibility: 'public',
        originatedVia: 'player_action',
        summary,
      });

      writeEvent({
        type: 'timeline_event',
        eventId: event.eventId,
        summary: event.summary,
        category: event.category,
        occurredAt: event.occurredAt,
      });
    }

    writeEvent({ type: 'done' });
  } catch (err) {
    writeEvent({
      type: 'error',
      message: err instanceof Error ? err.message : 'Player AI chat failed',
    });
  } finally {
    res.end();
  }
});

export default router;
