import { randomUUID } from 'crypto';
import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AuthRequest } from '../types';
import { assertRole } from './campaigns';
import { createChatProvider } from '../services/chat';
import { buildCampaignContext } from '../services/campaignContext';
import { clampHistory, PLAYER_ENEMY_HEALTH_RULE } from '../services/chatContext';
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
});

const LogSchema = z.object({
  summary: z.string().min(1).max(200),
  category: z.enum(['combat', 'adventuring', 'interaction']),
});

const LOG_ACTION_TOOL = {
  name: 'log_player_action',
  description:
    'Propose a short public timeline entry for what happened at the table. ' +
    'Call once per distinct meaningful event the player described. ' +
    'Infer involved party members and NPCs from the player text and CAMPAIGN CONTEXT. ' +
    'Do NOT call it for questions, rules lookups, or out-of-character chat.',
  parameters: {
    type: 'object',
    properties: {
      summary: {
        type: 'string',
        description:
          'One or two sentences, past tense, third person. Name every involved party member ' +
          '(or "the party" when the whole group acted). Max 200 characters.',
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

function buildPlayerChronicleSystemPrompt(contextText: string): string {
  return [
    'You are a D&D 5e chronicle scribe. The player described what happened at the table.',
    'Your ONLY job is to call log_player_action for each meaningful in-world event worth recording.',
    'Do NOT write narrative prose, XML tags, or markdown — use the tool only.',
    '',
    'PARTICIPANTS:',
    '- Match party member names exactly as listed under "Party members" in CAMPAIGN CONTEXT.',
    '- Phrases like "the party", "whole party", "all of us", or "everyone" mean the full party.',
    '- When the player names specific characters, include only those (plus any NPCs they mention).',
    '- Do not add characters the player did not imply.',
    '',
    'RULES:',
    '- Call log_player_action once per distinct event. Skip questions, rules lookups, or OOC chat.',
    '- Timeline summaries must reflect whoever the player indicated.',
    '- Do not invent facts beyond what the player described and CAMPAIGN CONTEXT.',
    '- All entries are public — never record anything the DM has not revealed to players.',
    `- ${PLAYER_ENEMY_HEALTH_RULE}`,
    '',
    'CAMPAIGN CONTEXT:',
    contextText,
  ].join('\n');
}

// POST /v1/campaigns/:campaignId/player-ai/chat
router.post('/chat', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const userId = req.user!.userId;
  await assertRole(userId, campaignId, 'any');

  const body = ChatSchema.parse(req.body ?? {});

  res.status(200);
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const writeEvent = (event: Record<string, unknown>) => {
    res.write(JSON.stringify(event) + '\n');
  };

  try {
    writeEvent({ type: 'status', message: 'Building campaign context…' });

    const ctx = await buildCampaignContext(campaignId, {
      includeDm: false,
      question: body.message,
      tokenBudget: 3000,
    });

    const systemPrompt = buildPlayerChronicleSystemPrompt(ctx.text);
    const history = clampHistory(body.conversationHistory ?? [], { maxTurns: 16, maxChars: 8000 });
    const provider = createChatProvider();

    writeEvent({ type: 'status', message: 'Analyzing events…' });

    const { toolCalls } = await provider.extractWithTools(
      [
        { role: 'system', content: systemPrompt },
        ...history,
        { role: 'user', content: body.message },
      ],
      [LOG_ACTION_TOOL],
      { label: 'player-ai-chronicle', maxOutputTokens: 512 }
    );

    let proposalCount = 0;
    for (const call of toolCalls) {
      if (call.name !== 'log_player_action') continue;

      const summary = String(call.arguments.summary ?? '').slice(0, 200).trim();
      const rawCategory = String(call.arguments.category ?? '');
      const category = VALID_CATEGORIES.has(rawCategory)
        ? (rawCategory as 'combat' | 'adventuring' | 'interaction')
        : 'adventuring';

      if (!summary) continue;

      proposalCount += 1;
      writeEvent({
        type: 'proposal',
        proposal: {
          id: randomUUID(),
          kind: 'log_event',
          summary,
          category,
          payload: { summary, category },
          status: 'pending',
        },
      });
    }

    const assistantText =
      proposalCount > 0
        ? `Found ${proposalCount} chronicle ${proposalCount === 1 ? 'entry' : 'entries'} to review — tap **Log** to add ${proposalCount === 1 ? 'it' : 'them'} to the shared timeline.`
        : '*(No timeline entries extracted — try describing a specific in-world event, or ask a rules question in Advisor.)*';

    writeEvent({ type: 'chunk', text: assistantText });
    writeEvent({ type: 'done', proposalCount });
  } catch (err) {
    writeEvent({
      type: 'error',
      message: err instanceof Error ? err.message : 'Player AI chat failed',
    });
  } finally {
    res.end();
  }
});

// POST /v1/campaigns/:campaignId/player-ai/log — confirm a proposed chronicle entry
router.post('/log', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const userId = req.user!.userId;
  await assertRole(userId, campaignId, 'any');

  const body = LogSchema.parse(req.body ?? {});

  const event = await emitTimelineEvent({
    campaignId,
    category: body.category,
    eventType: 'player_note',
    actor: { userId },
    visibility: 'public',
    originatedVia: 'player_action',
    summary: body.summary,
  });

  res.json({
    eventId: event.eventId,
    summary: event.summary,
    category: event.category,
    occurredAt: event.occurredAt,
  });
});

export default router;
