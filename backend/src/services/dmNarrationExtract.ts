import { query } from '../db/client';
import { publish } from '../events';
import { buildCampaignContext } from './campaignContext';
import { clampHistory, type ChatTurn } from './chatContext';
import { createChatProvider, type ChatMessage } from './chat';
import { WORLD_ACTION_KINDS, WorldActionSchema } from './worldActions';
import { searchItemConfigs } from './dndItemCatalogSearch';
import { NARRATE_TOOLS, buildNarrateSystemPrompt, summarizeToolCall } from './narrateTools';
import { resolveCharacterByName } from './characterNameResolver';

const NARRATE_ACTION_KINDS = WORLD_ACTION_KINDS.filter((k) => k !== 'item_used');
// Ensure we only offer tools the DM narrate flow supports.
const ACTIVE_NARRATE_TOOLS = NARRATE_TOOLS.filter((t) =>
  NARRATE_ACTION_KINDS.includes(t.name as typeof NARRATE_ACTION_KINDS[number])
);

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface DmNarrationExtractInput {
  campaignId: string;
  dmUserId: string;
  message: string;
  conversationHistory?: ChatTurn[];
  sessionId?: string | null;
  sceneId?: string | null;
}

export interface DmNarrationExtractResult {
  draftId: string;
  assistantText: string;
  proposalCount: number;
}

export interface StreamedProposal {
  id: string;
  kind: string;
  payload: unknown;
  summary: string;
  proposedRefs: unknown[];
  unresolvedRefs: unknown[];
  orderIndex: number;
  status: string;
  error: string | null;
  createdAt: string;
}

export interface NarrateCallbacks {
  onChunk?: (text: string) => void;
  onStatus?: (message: string) => void;
  onProposal?: (proposal: StreamedProposal) => void;
}

interface DraftRow {
  id: string;
  sessionId: string | null;
  sceneId: string | null;
}

// ---------------------------------------------------------------------------
// Draft management
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Ask-check — fast lightweight pre-flight before the full extraction call
// ---------------------------------------------------------------------------

const ASK_CHECK_SYSTEM_PROMPT = [
  'You are screening a DM\'s table summary before it is processed into D&D 5e game data.',
  'Your ONLY job: decide if a critical piece of information is genuinely missing.',
  '',
  'Output EXACTLY ONE of:',
  '  <ask>One concise question for the DM</ask>   — when the answer would materially change what proposals you make',
  '  <ready/>                                      — when you have enough to proceed',
  '',
  'Ask ONLY for facts that would change the proposals. Good reasons to ask:',
  '  - Who specifically paid / received something when multiple characters are present',
  '  - How much something cost when a currency action is needed and no price was given',
  'Do NOT ask about:',
  '  - Non-SRD / homebrew item details (allowUnmatched handles those)',
  '  - NPC names or background lore',
  '  - Anything resolvable from context or reasonable defaults',
  '',
  'If conversation history already answers the question, output <ready/>.',
  'Output NOTHING else — no prose, no explanation.',
].join('\n');

async function runAskCheck(message: string, history: ChatTurn[]): Promise<string | null> {
  // If the last assistant turn already asked something, DM is answering — skip.
  const lastAssistant = [...history].reverse().find((t) => t.role === 'assistant');
  if (lastAssistant?.content.includes('<ask>')) return null;

  const chat = createChatProvider();
  let raw = '';
  const msgs: ChatMessage[] = [
    { role: 'system', content: ASK_CHECK_SYSTEM_PROMPT },
    ...history.slice(-4).map((t) => ({ role: t.role as 'user' | 'assistant', content: t.content })),
    { role: 'user', content: message },
  ];
  await chat.chat(msgs, (chunk) => { raw += chunk; }, {
    label: 'dm-ask-check',
    maxOutputTokens: 150,
    numCtx: 5120,
  });

  const match = /<ask>([\s\S]*?)<\/ask>/i.exec(raw);
  return match ? match[1].trim() : null;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ITEM_HINT_PATTERNS: RegExp[] = [
  /\b(bought|buy|purchase|sold|sale|paid|pay|item|gear|weapon|armor|shield|potion|scroll|loot|gave|gift|traded)\b/i,
];

function mentionsItems(text: string): boolean {
  return ITEM_HINT_PATTERNS.some((r) => r.test(text));
}

function buildEffectiveNarration(message: string, history: ChatTurn[]): {
  effectiveNarration: string;
  extractionHistory: ChatTurn[];
} {
  const lastAssistant = [...history].reverse().find((t) => t.role === 'assistant');
  if (!lastAssistant?.content.includes('<ask>')) {
    return { effectiveNarration: message, extractionHistory: history };
  }
  // DM is answering a clarification — combine original narration with the answer
  // so the extraction model sees a single coherent summary.
  const originalNarration = [...history].reverse().find((t) => t.role === 'user');
  const effectiveNarration = originalNarration
    ? `${originalNarration.content}\n\nAdditional detail: ${message}`
    : message;
  // Strip the Q&A exchange so the model sees a flat user turn.
  const extractionHistory = history.filter(
    (t) => t !== originalNarration && !t.content.includes('<ask>')
  );
  return { effectiveNarration, extractionHistory };
}

// ---------------------------------------------------------------------------
// Main extraction
// ---------------------------------------------------------------------------

export async function runDmNarrationExtract(
  input: DmNarrationExtractInput,
  callbacks: NarrateCallbacks = {}
): Promise<DmNarrationExtractResult> {
  const { onChunk, onStatus, onProposal } = callbacks;

  const draft = await getOrCreateOpenDraft(
    input.campaignId,
    input.dmUserId,
    input.sessionId,
    input.sceneId
  );

  const history = clampHistory(input.conversationHistory ?? [], {
    maxTurns: 6,
    maxChars: 2500,
  });

  // 1. Ask-check: fast call to see if we need more info before running extraction.
  onStatus?.('Checking context\u2026');
  const askQuestion = await runAskCheck(input.message, history);
  if (askQuestion) {
    onChunk?.(askQuestion);
    const chatHistory = [
      ...history,
      { role: 'user', content: input.message } as const,
      // Store with <ask> tags so the guard in runAskCheck and buildEffectiveNarration
      // can detect that the DM is answering a clarification on the next turn.
      { role: 'assistant', content: `<ask>${askQuestion}</ask>` } as const,
    ];
    await query(
      `UPDATE dm_narration_drafts
          SET chat_history = $1::jsonb,
              session_id = COALESCE($2, session_id),
              scene_id = COALESCE($3, scene_id)
        WHERE id = $4`,
      [JSON.stringify(chatHistory), input.sessionId ?? null, input.sceneId ?? null, draft.id]
    );
    return { draftId: draft.id, assistantText: askQuestion, proposalCount: 0 };
  }

  // 2. Reconstruct a single flat narration if this is an answer to an ask-check.
  const { effectiveNarration } = buildEffectiveNarration(input.message, history);

  // 3. Build campaign context + optional item catalog hints in parallel.
  onStatus?.('Building campaign context\u2026');
  const [context, itemHits] = await Promise.all([
    buildCampaignContext(input.campaignId, {
      includeDm: true,
      question: effectiveNarration,
      searchLimit: 5,
      tokenBudget: 2500,
    }),
    mentionsItems(effectiveNarration)
      ? searchItemConfigs(effectiveNarration, 3).catch((err: unknown) => {
          console.warn('[dm-narrate] item catalog lookup failed:', err);
          return [] as Awaited<ReturnType<typeof searchItemConfigs>>;
        })
      : Promise.resolve([] as Awaited<ReturnType<typeof searchItemConfigs>>),
  ]);

  const itemHints = itemHits.length
    ? itemHits
        .map((item) => {
          const parts = [`${item.name} (${item.source})`];
          if (item.cost) parts.push(item.cost);
          return `- ${parts.join(', ')}`;
        })
        .join('\n')
    : undefined;

  // 4. Single tool-calling extraction pass — replaces XML <action> parsing + second pass.
  onStatus?.('Analyzing events\u2026');
  const chat = createChatProvider();
  const { toolCalls } = await chat.extractWithTools(
    [
      { role: 'system', content: buildNarrateSystemPrompt(context.text, itemHints) },
      { role: 'user', content: effectiveNarration },
    ],
    ACTIVE_NARRATE_TOOLS,
    { label: 'dm-narrate', maxOutputTokens: 2048 }
  );

  // 5. Validate each tool call against WorldActionSchema and collect candidates.
  const { rows: [orderRow] } = await query<{ maxOrder: number | null }>(
    `SELECT MAX(order_index)::int AS "maxOrder" FROM dm_draft_proposals WHERE draft_id = $1`,
    [draft.id]
  );
  const startOrder = (orderRow?.maxOrder ?? -1) + 1;

  type UnresolvedRef = { field: string; name: string; candidates?: { id: string; name: string }[] };

  type ValidCandidate = {
    kind: string;
    payload: unknown;
    summary: string;
    orderIndex: number;
    unresolvedRefs: UnresolvedRef[];
  };

  const validCandidates: ValidCandidate[] = [];
  for (let i = 0; i < toolCalls.length; i++) {
    const tc = toolCalls[i];
    const parsed = WorldActionSchema.safeParse({ kind: tc.name, payload: tc.arguments });
    if (!parsed.success) {
      console.warn(`[dm-narrate] invalid tool call "${tc.name}":`, parsed.error.issues[0]?.message);
      continue;
    }

    let payload = parsed.data.payload as Record<string, unknown>;
    const unresolvedRefs: UnresolvedRef[] = [];

    // For transfer actions, attempt name → UUID resolution at extraction time.
    if (parsed.data.kind === 'transfer_currency' || parsed.data.kind === 'transfer_item') {
      const p = payload as { sourceCharacterName?: string; targetCharacterName?: string };
      for (const field of ['sourceCharacterName', 'targetCharacterName'] as const) {
        const name = p[field];
        if (!name) continue;
        const res = await resolveCharacterByName(input.campaignId, name);
        if (res && 'id' in res) {
          // Resolved — embed the ID into payload for apply-time use
          payload = { ...payload, [`${field.replace('Name', 'Id')}`]: res.id };
        } else {
          unresolvedRefs.push({
            field,
            name,
            candidates: res?.candidates ?? [],
          });
        }
      }
    }

    validCandidates.push({
      kind: parsed.data.kind,
      payload,
      summary: summarizeToolCall(tc.name, tc.arguments),
      orderIndex: startOrder + i,
      unresolvedRefs,
    });
  }

  // 6. Insert all proposals in parallel.
  const insertedRows = await Promise.all(
    validCandidates.map(({ kind, payload, summary, orderIndex, unresolvedRefs }) =>
      query<{ id: string; created_at: string }>(
        `INSERT INTO dm_draft_proposals
           (draft_id, kind, payload, summary, proposed_refs, unresolved_refs, order_index, status)
         VALUES ($1, $2, $3::jsonb, $4, '[]'::jsonb, $5::jsonb, $6, 'pending')
         RETURNING id, created_at`,
        [draft.id, kind, JSON.stringify(payload), summary, JSON.stringify(unresolvedRefs), orderIndex]
      ).then(({ rows: [row] }) => row)
    )
  );
  const insertedCount = insertedRows.filter(Boolean).length;

  // 7. Affordability checks for award_currency debits.
  const denomList = ['cp', 'sp', 'ep', 'gp', 'pp'] as const;
  const currencyCharacterIds = [
    ...new Set([
      ...validCandidates
        .filter((c) => c.kind === 'award_currency')
        .map((c) => {
          const p = c.payload as { scope?: string; characterId?: string } | null;
          return p?.scope === 'character' ? p.characterId : undefined;
        })
        .filter((id): id is string => !!id),
      ...validCandidates
        .filter((c) => c.kind === 'purchase_item')
        .map((c) => (c.payload as { characterId?: string } | null)?.characterId)
        .filter((id): id is string => !!id),
    ]),
  ];

  const characterCurrencyMap = new Map<string, { name: string; currency: Record<string, number> }>();
  if (currencyCharacterIds.length > 0) {
    const { rows: charRows } = await query<{ id: string; name: string; currency: Record<string, number> | null }>(
      `SELECT id, name, currency FROM characters WHERE id = ANY($1) AND campaign_id = $2`,
      [currencyCharacterIds, input.campaignId]
    );
    for (const row of charRows) {
      characterCurrencyMap.set(row.id, { name: row.name, currency: row.currency ?? {} });
    }
  }

  const proposalStatuses = validCandidates.map(() => ({ status: 'pending', error: null as string | null }));
  const affordabilityWarnings: string[] = [];

  await Promise.all(
    validCandidates.map(async ({ kind, payload }, i) => {
      const row = insertedRows[i];
      if (!row) return;

      if (kind === 'award_currency') {
        const p = payload as { scope?: string; characterId?: string; cp?: number; sp?: number; ep?: number; gp?: number; pp?: number };
        if (p.scope !== 'character' || !p.characterId) return;
        const deltas = { cp: p.cp, sp: p.sp, ep: p.ep, gp: p.gp, pp: p.pp };
        if (!denomList.some((d) => typeof deltas[d] === 'number' && (deltas[d] as number) < 0)) return;
        const ch = characterCurrencyMap.get(p.characterId);
        if (!ch) return;
        const insolvent: string[] = [];
        for (const d of denomList) {
          const delta = deltas[d] ?? 0;
          if (delta >= 0) continue;
          const have = ch.currency[d] ?? 0;
          if (have + delta < 0) insolvent.push(`has ${have} ${d} but needs ${-delta} ${d}`);
        }
        if (!insolvent.length) return;
        const errMsg = `Insufficient funds: ${insolvent.join('; ')}`;
        await query(`UPDATE dm_draft_proposals SET status = 'failed', error = $1 WHERE id = $2`, [errMsg, row.id]);
        affordabilityWarnings.push(
          `\u26a0\ufe0f **${ch.name}**: ${insolvent.join('; ')}. Currency deduction flagged — adjust before applying.`
        );
        proposalStatuses[i] = { status: 'failed', error: errMsg };
        return;
      }

      if (kind === 'purchase_item') {
        const p = payload as { characterId?: string; cp?: number; sp?: number; ep?: number; gp?: number; pp?: number; name?: string };
        if (!p.characterId) return;
        const ch = characterCurrencyMap.get(p.characterId);
        if (!ch) return;
        const insolvent: string[] = [];
        for (const d of denomList) {
          const cost = p[d] ?? 0;
          if (cost <= 0) continue;
          const have = ch.currency[d] ?? 0;
          if (have - cost < 0) insolvent.push(`has ${have} ${d} but needs ${cost} ${d}`);
        }
        if (!insolvent.length) return;
        const errMsg = `Insufficient funds: ${insolvent.join('; ')}`;
        await query(`UPDATE dm_draft_proposals SET status = 'failed', error = $1 WHERE id = $2`, [errMsg, row.id]);
        affordabilityWarnings.push(
          `\u26a0\ufe0f **${ch.name}**: ${insolvent.join('; ')}. Purchase of ${p.name ?? 'item'} flagged — adjust before applying.`
        );
        proposalStatuses[i] = { status: 'failed', error: errMsg };
      }
    })
  );

  // 8. Publish events and stream proposals to the client.
  await Promise.all(
    validCandidates.map(async ({ kind, payload, summary, orderIndex, unresolvedRefs }, i) => {
      const row = insertedRows[i];
      if (!row) return;
      const { status: proposalStatus, error: proposalError } = proposalStatuses[i];
      await publish(input.campaignId, 'dm_draft.proposal_added', {
        campaignId: input.campaignId,
        draftId: draft.id,
        proposalId: row.id,
        kind,
        summary,
        orderIndex,
      });
      onProposal?.({
        id: row.id,
        kind,
        payload,
        summary,
        proposedRefs: [],
        unresolvedRefs,
        orderIndex,
        status: proposalStatus,
        error: proposalError,
        createdAt: row.created_at,
      });
    })
  );

  // 9. Build assistant text: affordability warnings + brief summary.
  const summaryLine = insertedCount > 0
    ? `Recorded ${insertedCount} proposal${insertedCount === 1 ? '' : 's'}.`
    : '*(No proposals extracted — check the narration for mechanical events.)*';

  let assistantStored = affordabilityWarnings.length > 0
    ? `${affordabilityWarnings.join('\n\n')}\n\n${summaryLine}`
    : summaryLine;

  // Emit as a chunk so it appears in the narrate chat bubble.
  onChunk?.(assistantStored);

  // 10. Persist updated chat history.
  const chatHistory = [
    ...history,
    { role: 'user', content: input.message } as const,
    { role: 'assistant', content: assistantStored } as const,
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
    assistantText: assistantStored,
    proposalCount: insertedCount,
  };
}
