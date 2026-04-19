import { query } from '../db/client';
import { publish } from '../events';
import { buildCampaignContext } from './campaignContext';
import { clampHistory, type ChatTurn } from './chatContext';
import { createChatProvider, type ChatMessage } from './chat';
import { WORLD_ACTION_KINDS, WorldActionSchema } from './worldActions';

export interface DmNarrationExtractInput {
  campaignId: string;
  dmUserId: string;
  message: string;
  conversationHistory?: ChatTurn[];
  sessionId?: string | null;
  sceneId?: string | null;
}

interface DraftRow {
  id: string;
  sessionId: string | null;
  sceneId: string | null;
}

interface ActionEnvelope {
  kind: string;
  payload: unknown;
  summary?: string;
  refs?: unknown[];
}

export interface DmNarrationExtractResult {
  draftId: string;
  assistantText: string;
  proposalCount: number;
}

export async function getOrCreateOpenDraft(
  campaignId: string,
  dmUserId: string,
  sessionId?: string | null,
  sceneId?: string | null
): Promise<DraftRow> {
  const { rows: existing } = await query<DraftRow>(
    `SELECT id, session_id AS "sessionId", scene_id AS "sceneId"
       FROM dm_narration_drafts
      WHERE campaign_id = $1 AND dm_user_id = $2 AND status = 'open'
      ORDER BY created_at DESC
      LIMIT 1`,
    [campaignId, dmUserId]
  );
  if (existing[0]) return existing[0];

  const { rows: [created] } = await query<DraftRow>(
    `INSERT INTO dm_narration_drafts (campaign_id, dm_user_id, session_id, scene_id, chat_history, status)
     VALUES ($1, $2, $3, $4, '[]'::jsonb, 'open')
     RETURNING id, session_id AS "sessionId", scene_id AS "sceneId"`,
    [campaignId, dmUserId, sessionId ?? null, sceneId ?? null]
  );
  return created;
}

function buildNarrateSystemPrompt(context: string): string {
  return [
    'You are the DM Narrate assistant for a D&D campaign.',
    'Respond conversationally, but whenever you infer a structured world update, emit an action tag:',
    '<action>{"kind":"...", "payload": {...}, "summary":"...", "refs":[...]}</action>',
    'Use only these action kinds:',
    WORLD_ACTION_KINDS.map((k) => `- ${k}`).join('\n'),
    'Rules:',
    '- Prefer real UUID ids already present in context when possible.',
    '- Never emit roll-resolution mechanics (attack/save/damage dice math).',
    '- Keep summary short and DM-readable.',
    '- You may emit multiple <action> tags.',
    '',
    '--- CAMPAIGN CONTEXT ---',
    context,
    '--- END CONTEXT ---',
  ].join('\n');
}

function parseActionTags(text: string): {
  assistantText: string;
  actions: ActionEnvelope[];
  invalidTagCount: number;
} {
  const actions: ActionEnvelope[] = [];
  let invalidTagCount = 0;
  const regex = /<action>\s*([\s\S]*?)\s*<\/action>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    try {
      const parsed = JSON.parse(match[1]) as ActionEnvelope;
      if (parsed && typeof parsed.kind === 'string' && parsed.payload !== undefined) {
        actions.push(parsed);
      } else {
        invalidTagCount += 1;
      }
    } catch {
      invalidTagCount += 1;
    }
  }
  const assistantText = text.replace(regex, '').trim();
  return { assistantText, actions, invalidTagCount };
}

export async function runDmNarrationExtract(
  input: DmNarrationExtractInput,
  onChunk?: (text: string) => void
): Promise<DmNarrationExtractResult> {
  const draft = await getOrCreateOpenDraft(
    input.campaignId,
    input.dmUserId,
    input.sessionId,
    input.sceneId
  );

  const history = clampHistory(input.conversationHistory ?? [], {
    maxTurns: 12,
    maxChars: 6000,
  });

  const context = await buildCampaignContext(input.campaignId, {
    includeDm: true,
    question: input.message,
  });

  const chatMessages: ChatMessage[] = [
    { role: 'system', content: buildNarrateSystemPrompt(context.text) },
    ...history.map((turn) => ({ role: turn.role, content: turn.content })),
    { role: 'user', content: input.message },
  ];

  const chat = createChatProvider();
  let raw = '';
  await chat.chat(
    chatMessages,
    (chunk) => {
      raw += chunk;
      onChunk?.(chunk);
    },
    { label: 'dm-narrate' }
  );

  const { assistantText, actions, invalidTagCount } = parseActionTags(raw);
  let normalizedActions: ActionEnvelope[];
  if (actions.length > 0) {
    normalizedActions = actions;
  } else if (invalidTagCount > 0) {
    // Model tried to emit structured actions but tags were not valid JSON or lacked kind/payload.
    normalizedActions = [{
      kind: 'log_event',
      payload: {
        category: 'adventuring',
        eventType: 'dm_note',
        summary:
          `Narrate output contained ${invalidTagCount} invalid <action> tag(s). ` +
          'Review the chat transcript; edit or dismiss this proposal.',
        visibility: 'dm_only',
        refs: [],
        data: { invalidActionTags: invalidTagCount },
      },
      summary: `Invalid narrate actions (${invalidTagCount}); DM review`,
      refs: [],
    }];
  } else {
    normalizedActions = [{
      kind: 'log_event',
      payload: {
        category: 'adventuring',
        eventType: 'dm_note',
        summary: input.message,
        visibility: 'public',
        refs: [],
        data: {},
      },
      summary: `Narration note: ${input.message.slice(0, 120)}`,
      refs: [],
    }];
  }

  const { rows: [orderRow] } = await query<{ maxOrder: number | null }>(
    `SELECT MAX(order_index)::int AS "maxOrder"
       FROM dm_draft_proposals
      WHERE draft_id = $1`,
    [draft.id]
  );
  const startOrder = (orderRow?.maxOrder ?? -1) + 1;

  let insertedCount = 0;
  for (let idx = 0; idx < normalizedActions.length; idx += 1) {
    const candidate = normalizedActions[idx];
    let parsed: { kind: string; payload: unknown };
    try {
      parsed = WorldActionSchema.parse({
        kind: candidate.kind,
        payload: candidate.payload,
      });
    } catch {
      continue;
    }

    const proposalSummary = candidate.summary?.trim() || `${parsed.kind} action`;
    const proposedRefs = Array.isArray(candidate.refs) ? candidate.refs : [];
    const { rows: [proposal] } = await query<{ id: string }>(
      `INSERT INTO dm_draft_proposals
         (draft_id, kind, payload, summary, proposed_refs, unresolved_refs, order_index, status)
       VALUES ($1, $2, $3::jsonb, $4, $5::jsonb, '[]'::jsonb, $6, 'pending')
       RETURNING id`,
      [
        draft.id,
        parsed.kind,
        JSON.stringify(parsed.payload),
        proposalSummary,
        JSON.stringify(proposedRefs),
        startOrder + idx,
      ]
    );
    insertedCount += 1;

    await publish(input.campaignId, 'dm_draft.proposal_added', {
      campaignId: input.campaignId,
      draftId: draft.id,
      proposalId: proposal.id,
      kind: parsed.kind,
      summary: proposalSummary,
      orderIndex: startOrder + idx,
    });
  }

  const chatHistory = [
    ...history,
    { role: 'user', content: input.message } as const,
    { role: 'assistant', content: assistantText || raw } as const,
  ];
  await query(
    `UPDATE dm_narration_drafts
        SET chat_history = $1::jsonb,
            session_id = COALESCE($2, session_id),
            scene_id = COALESCE($3, scene_id)
      WHERE id = $4`,
    [JSON.stringify(chatHistory), input.sessionId ?? null, input.sceneId ?? null, draft.id]
  );

  return {
    draftId: draft.id,
    assistantText: assistantText || raw,
    proposalCount: insertedCount,
  };
}
