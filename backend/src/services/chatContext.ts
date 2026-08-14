// Shared helpers for conversational AI endpoints (advisor + DM AI ask).
//
// These utilities centralize three concerns:
//
//   1. Rough token estimation — lets us enforce a budget on the prompt
//      without paying for a real tokenizer. char/4 is a well-known
//      approximation for English text against BPE tokenizers; it errs
//      on the low side for code/JSON, so keep a safety margin in the
//      budget itself.
//
//   2. Chat-history clamping — prevents an unbounded UI chat log from
//      blowing the context window. Callers pass their full history; we
//      return the trailing window that fits within (maxTurns, maxChars).
//
//   3. Retrieval-query composition — anaphora like "tell me more about
//      him" is useless to a vector search on its own. Joining the last
//      user/assistant turns with the new message gives the embedding a
//      disambiguated query without sending a separate clarification
//      round-trip.

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

// chars → approximate tokens. BPE tokenizers average ~4 chars/token for
// English prose; denser content (code, JSON) trends lower, which means
// we'll slightly under-count. That's fine — the budget is soft and we
// leave a cushion.
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

// Cap a string field to `maxChars`, appending an ellipsis when truncated.
// Used on free-text fields (descriptions, notes, dm_notes) inside the
// structured campaign context so a single verbose row can't blow the
// budget.
export function clampText(text: string | null | undefined, maxChars: number): string | null {
  if (!text) return null;
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars).trimEnd()}…`;
}

export interface ClampHistoryOptions {
  // Maximum number of prior turns to keep (most-recent wins).
  maxTurns?: number;
  // Soft character cap on the total history payload (most-recent wins).
  // A turn is dropped from the head once adding it would exceed this.
  maxChars?: number;
}

// Return the trailing window of `history` that fits within the given
// limits. Preserves the original ordering of the surviving turns.
export function clampHistory(
  history: ChatTurn[],
  opts: ClampHistoryOptions = {}
): ChatTurn[] {
  const maxTurns = opts.maxTurns ?? 8;
  const maxChars = opts.maxChars ?? 6000;
  if (history.length === 0) return [];

  const recent = history.slice(-maxTurns);
  // Walk newest → oldest, keeping turns while the char budget allows.
  const kept: ChatTurn[] = [];
  let used = 0;
  for (let i = recent.length - 1; i >= 0; i--) {
    const turn = recent[i];
    const cost = turn.content.length;
    if (used + cost > maxChars && kept.length > 0) break;
    kept.unshift(turn);
    used += cost;
  }
  return kept;
}

// Build an embedding-friendly query string from the new user message
// plus a small rolling window of prior turns. Prior turns are heavily
// truncated — we only need enough signal to disambiguate pronouns and
// carry entity names forward.
/** System-prompt rule shared by player-facing AI endpoints. */
export const PLAYER_ENEMY_HEALTH_RULE =
  'Never share enemy or NPC health stats (current HP, max HP, remaining HP, bloodied status, or hit point totals from stat blocks). The DM tracks that — if asked, say you do not know and the DM will describe visible wounds or defeat.';

// Lines from SRD monster stat blocks that expose HP the player UI hides.
const ENEMY_HP_LINE =
  /^\s*(hit_points|hp|hit dice|average hit points)\s*:/i;

/** Strip HP fields from SRD retrieval chunks before player-facing prompts. */
export function redactEnemyHealthFromSrdContent(content: string): string {
  return content
    .split('\n')
    .filter((line) => !ENEMY_HP_LINE.test(line))
    .join('\n');
}

export function buildRetrievalQuery(
  message: string,
  history: ChatTurn[],
  opts: { maxTurns?: number; maxCharsPerTurn?: number } = {}
): string {
  const trimmedMessage = message.trim();
  if (!trimmedMessage) return '';
  if (history.length === 0) return trimmedMessage;

  const maxTurns = opts.maxTurns ?? 3;
  const maxCharsPerTurn = opts.maxCharsPerTurn ?? 200;
  const recent = history.slice(-maxTurns);

  const parts: string[] = [];
  for (const turn of recent) {
    const snippet = turn.content.length > maxCharsPerTurn
      ? `${turn.content.slice(0, maxCharsPerTurn).trimEnd()}…`
      : turn.content;
    const prefix = turn.role === 'user' ? 'Earlier question' : 'Earlier answer';
    parts.push(`${prefix}: ${snippet}`);
  }
  parts.push(`Current question: ${trimmedMessage}`);
  return parts.join('\n');
}
