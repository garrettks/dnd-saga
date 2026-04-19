// Character Actions
// -----------------
// Used by the Assistant (advisor) chat to propose and apply structured updates
// to a character (inventory, currency, HP, notes).
//
// Flow:
//   1. LLM emits a tag like `<action>{"kind":"add_item","name":"..."}</action>`
//      anywhere in its streamed reply.
//   2. `parseActionTags()` strips those tags out of the visible text and returns
//      parsed proposals. Each gets a stable id + a human-readable summary.
//   3. The user clicks Apply in the UI; the frontend hits the apply endpoint,
//      which calls `applyAction()` to validate + execute a single proposal.
//
// NOTE: NO WRITES HAPPEN DURING STREAMING. Every proposal is surfaced to the
// user for explicit confirmation before the DB is touched.

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { query } from '../db/client';
import { createEmbeddingProvider } from './embedding';
import { publish } from '../events';

// ---------------------------------------------------------------------------
// Action schemas
// ---------------------------------------------------------------------------

const AddItemSchema = z.object({
  kind:        z.literal('add_item'),
  name:        z.string().min(1).max(200),
  quantity:    z.number().int().min(1).max(999).optional(),
  description: z.string().max(2000).optional(),
});

const RemoveItemSchema = z.object({
  kind:     z.literal('remove_item'),
  name:     z.string().min(1).max(200),
  quantity: z.number().int().min(1).max(999).optional(),
});

const AdjustCurrencySchema = z.object({
  kind: z.literal('adjust_currency'),
  cp:   z.number().int().optional(),
  sp:   z.number().int().optional(),
  ep:   z.number().int().optional(),
  gp:   z.number().int().optional(),
  pp:   z.number().int().optional(),
});

const AdjustHpSchema = z.object({
  kind:  z.literal('adjust_hp'),
  delta: z.number().int(),
  reason: z.string().max(200).optional(),
});

const AppendNotesSchema = z.object({
  kind: z.literal('append_notes'),
  text: z.string().min(1).max(2000),
});

export const ActionSchema = z.discriminatedUnion('kind', [
  AddItemSchema,
  RemoveItemSchema,
  AdjustCurrencySchema,
  AdjustHpSchema,
  AppendNotesSchema,
]);

export type Action = z.infer<typeof ActionSchema>;

export interface ActionProposal {
  id: string;
  kind: Action['kind'];
  summary: string;
  payload: Action;
}

// ---------------------------------------------------------------------------
// Tag parsing (streaming-aware)
// ---------------------------------------------------------------------------

const ACTION_OPEN = '<action>';
const ACTION_CLOSE = '</action>';

/**
 * Parse any number of `<action>{...}</action>` blocks from `text`, returning
 * the text with those blocks removed and a list of valid proposals. Malformed
 * or schema-invalid blocks are silently dropped (with a console.warn).
 */
export function parseActionTags(input: string): {
  text: string;
  proposals: ActionProposal[];
} {
  const proposals: ActionProposal[] = [];
  let cleaned = '';
  let cursor = 0;

  while (cursor < input.length) {
    const openIdx = input.indexOf(ACTION_OPEN, cursor);
    if (openIdx === -1) {
      cleaned += input.slice(cursor);
      break;
    }
    cleaned += input.slice(cursor, openIdx);
    const closeIdx = input.indexOf(ACTION_CLOSE, openIdx + ACTION_OPEN.length);
    if (closeIdx === -1) {
      // Unclosed tag — treat as plain text so we don't lose content.
      cleaned += input.slice(openIdx);
      break;
    }

    const raw = input.slice(openIdx + ACTION_OPEN.length, closeIdx).trim();
    cursor = closeIdx + ACTION_CLOSE.length;

    try {
      const parsed = ActionSchema.parse(JSON.parse(raw));
      if (parsed.kind === 'adjust_currency' && !hasNonZeroDelta(parsed)) {
        continue;
      }
      proposals.push({
        id: randomUUID(),
        kind: parsed.kind,
        summary: summarizeAction(parsed),
        payload: parsed,
      });
    } catch (err) {
      console.warn('[characterActions] dropped malformed action:', raw, err);
    }
  }

  return { text: collapseWhitespace(cleaned), proposals };
}

function hasNonZeroDelta(a: Extract<Action, { kind: 'adjust_currency' }>): boolean {
  return [a.cp, a.sp, a.ep, a.gp, a.pp].some(
    (n) => typeof n === 'number' && n !== 0
  );
}

function collapseWhitespace(s: string): string {
  // Collapse runs of blank lines that action-tags may have left behind.
  return s.replace(/\n{3,}/g, '\n\n');
}

/**
 * Streaming helper. Owns a running buffer; call `push(chunk)` for each LLM
 * chunk. It returns the text that is safe to forward to the client and the
 * proposals finalized so far. Keeps unfinished tags buffered until close.
 */
export class StreamingActionFilter {
  private buffer = '';

  push(chunk: string): { text: string; proposals: ActionProposal[] } {
    this.buffer += chunk;
    let safeEnd = this.buffer.length;
    const openIdx = this.buffer.indexOf(ACTION_OPEN);
    if (openIdx !== -1) {
      const closeIdx = this.buffer.indexOf(ACTION_CLOSE, openIdx + ACTION_OPEN.length);
      if (closeIdx === -1) {
        // Tag still streaming; only emit everything before the open marker.
        safeEnd = openIdx;
      }
      // else: full tag present; parseActionTags will strip it.
    } else {
      // No open tag yet. Keep the last (ACTION_OPEN.length - 1) chars buffered
      // in case the marker is split across chunks.
      const reserve = ACTION_OPEN.length - 1;
      safeEnd = Math.max(0, this.buffer.length - reserve);
    }

    const pending = this.buffer.slice(0, safeEnd);
    this.buffer = this.buffer.slice(safeEnd);
    return parseActionTags(pending);
  }

  /** Call after the stream ends to flush any remaining buffered text + tags. */
  flush(): { text: string; proposals: ActionProposal[] } {
    const rest = this.buffer;
    this.buffer = '';
    return parseActionTags(rest);
  }
}

// ---------------------------------------------------------------------------
// Summaries (shown on proposal cards)
// ---------------------------------------------------------------------------

function summarizeAction(a: Action): string {
  switch (a.kind) {
    case 'add_item': {
      const qty = a.quantity ?? 1;
      return qty > 1 ? `Add ${qty}× ${a.name} to inventory` : `Add ${a.name} to inventory`;
    }
    case 'remove_item': {
      const qty = a.quantity ?? 1;
      return qty > 1 ? `Remove ${qty}× ${a.name} from inventory` : `Remove ${a.name} from inventory`;
    }
    case 'adjust_currency': {
      const parts: string[] = [];
      (['pp', 'gp', 'ep', 'sp', 'cp'] as const).forEach((coin) => {
        const v = a[coin];
        if (typeof v === 'number' && v !== 0) {
          const sign = v > 0 ? '+' : '';
          parts.push(`${sign}${v} ${coin}`);
        }
      });
      return `Adjust currency (${parts.join(', ')})`;
    }
    case 'adjust_hp': {
      const sign = a.delta >= 0 ? '+' : '';
      const suffix = a.reason ? ` — ${a.reason}` : '';
      return `Adjust HP (${sign}${a.delta})${suffix}`;
    }
    case 'append_notes':
      return `Append note: "${truncate(a.text, 60)}"`;
    default: {
      const _exhaustive: never = a;
      return String(_exhaustive);
    }
  }
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

// ---------------------------------------------------------------------------
// SRD item lookup (embedding top-1 among equipment + magic-item)
// ---------------------------------------------------------------------------

interface SrdItemHit {
  slug: string;
  name: string;
  entity_type: string;
  content: string;
  distance: number;
}

async function findSrdItem(name: string): Promise<SrdItemHit | null> {
  const trimmed = name.trim();
  if (!trimmed) return null;

  try {
    const embedder = createEmbeddingProvider();
    const vec = await embedder.embed(trimmed);
    const { rows } = await query<SrdItemHit>(
      `SELECT slug, name, entity_type, content, embedding <=> $1::vector AS distance
         FROM srd_embeddings
        WHERE entity_type IN ('equipment', 'magic-item')
        ORDER BY embedding <=> $1::vector
        LIMIT 1`,
      [JSON.stringify(vec)]
    );
    const hit = rows[0];
    if (!hit) return null;
    // Only accept reasonably close matches; otherwise treat as custom item.
    // Cosine distances: 0 (identical) → 2 (opposite). ~0.4 is a decent threshold
    // for "semantically similar but not identical wording".
    if (typeof hit.distance === 'number' && hit.distance > 0.4) return null;
    return hit;
  } catch (err) {
    console.warn('[characterActions] SRD item lookup failed:', err);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

export interface ApplyResult {
  status: 'success';
  action: Action;
  /** Arbitrary result payload (new item, updated currency, etc.) */
  result: Record<string, unknown>;
  /** Human-readable confirmation for chat. */
  message: string;
}

export async function applyAction(
  campaignId: string,
  characterId: string,
  action: Action
): Promise<ApplyResult> {
  switch (action.kind) {
    case 'add_item':        return applyAddItem(campaignId, characterId, action);
    case 'remove_item':     return applyRemoveItem(campaignId, characterId, action);
    case 'adjust_currency': return applyAdjustCurrency(campaignId, characterId, action);
    case 'adjust_hp':       return applyAdjustHp(campaignId, characterId, action);
    case 'append_notes':    return applyAppendNotes(campaignId, characterId, action);
    default: {
      const _exhaustive: never = action;
      throw new Error(`Unknown action kind: ${JSON.stringify(_exhaustive)}`);
    }
  }
}

// ---- add_item --------------------------------------------------------------

interface InventoryItem {
  itemId: string;
  name: string;
  quantity: number;
  weight?: number;
  equipped?: boolean;
  slug?: string;
  description?: string;
}

async function applyAddItem(
  campaignId: string,
  characterId: string,
  a: Extract<Action, { kind: 'add_item' }>
): Promise<ApplyResult> {
  const srd = await findSrdItem(a.name);
  const item: InventoryItem = {
    itemId: randomUUID(),
    name: srd?.name ?? a.name,
    quantity: a.quantity ?? 1,
    ...(srd?.slug ? { slug: srd.slug } : {}),
    ...(a.description
      ? { description: a.description }
      : srd?.content
        ? { description: srd.content }
        : {}),
  };

  await query(
    `UPDATE characters
        SET inventory = COALESCE(inventory, '[]'::jsonb) || $1::jsonb,
            updated_at = NOW()
      WHERE id = $2 AND campaign_id = $3`,
    [JSON.stringify([item]), characterId, campaignId]
  );

  await afterWrite(campaignId, characterId);

  return {
    status: 'success',
    action: a,
    result: { item, matchedSrd: Boolean(srd) },
    message: srd
      ? `Added ${item.name} to your inventory (matched SRD entry).`
      : `Added ${item.name} to your inventory.`,
  };
}

// ---- remove_item -----------------------------------------------------------

async function applyRemoveItem(
  campaignId: string,
  characterId: string,
  a: Extract<Action, { kind: 'remove_item' }>
): Promise<ApplyResult> {
  const { rows: [ch] } = await query<{ inventory: InventoryItem[] | null }>(
    `SELECT inventory FROM characters WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!ch) throw new Error('Character not found');
  const items: InventoryItem[] = ch.inventory ?? [];

  const target = pickBestItemMatch(items, a.name);
  if (!target) {
    throw new Error(`No inventory item matching "${a.name}" was found.`);
  }

  const qty = a.quantity ?? target.quantity;
  const updated = items
    .map((it) => {
      if (it.itemId !== target.itemId) return it;
      const next = it.quantity - qty;
      return next > 0 ? { ...it, quantity: next } : null;
    })
    .filter((it): it is InventoryItem => it !== null);

  await query(
    `UPDATE characters SET inventory = $1::jsonb, updated_at = NOW()
     WHERE id = $2 AND campaign_id = $3`,
    [JSON.stringify(updated), characterId, campaignId]
  );
  await afterWrite(campaignId, characterId);

  return {
    status: 'success',
    action: a,
    result: { removedItemId: target.itemId, removedQuantity: qty, name: target.name },
    message: `Removed ${qty}× ${target.name} from your inventory.`,
  };
}

function pickBestItemMatch(items: InventoryItem[], query: string): InventoryItem | null {
  if (items.length === 0) return null;
  const q = query.toLowerCase().trim();
  const exact = items.find((it) => it.name.toLowerCase() === q);
  if (exact) return exact;
  const startsWith = items.find((it) => it.name.toLowerCase().startsWith(q));
  if (startsWith) return startsWith;
  const contains = items.find(
    (it) => it.name.toLowerCase().includes(q) || q.includes(it.name.toLowerCase())
  );
  return contains ?? null;
}

// ---- adjust_currency -------------------------------------------------------

type CurrencyRecord = { cp: number; sp: number; ep: number; gp: number; pp: number };

async function applyAdjustCurrency(
  campaignId: string,
  characterId: string,
  a: Extract<Action, { kind: 'adjust_currency' }>
): Promise<ApplyResult> {
  const { rows: [ch] } = await query<{ currency: Partial<CurrencyRecord> | null }>(
    `SELECT currency FROM characters WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!ch) throw new Error('Character not found');
  const current: CurrencyRecord = {
    cp: 0, sp: 0, ep: 0, gp: 0, pp: 0, ...(ch.currency ?? {}),
  };
  const next: CurrencyRecord = {
    cp: Math.max(0, current.cp + (a.cp ?? 0)),
    sp: Math.max(0, current.sp + (a.sp ?? 0)),
    ep: Math.max(0, current.ep + (a.ep ?? 0)),
    gp: Math.max(0, current.gp + (a.gp ?? 0)),
    pp: Math.max(0, current.pp + (a.pp ?? 0)),
  };

  await query(
    `UPDATE characters SET currency = $1::jsonb, updated_at = NOW()
     WHERE id = $2 AND campaign_id = $3`,
    [JSON.stringify(next), characterId, campaignId]
  );
  await afterWrite(campaignId, characterId);

  return {
    status: 'success',
    action: a,
    result: { previous: current, current: next },
    message: `Currency updated. Now carrying ${next.gp}gp, ${next.sp}sp.`,
  };
}

// ---- adjust_hp -------------------------------------------------------------

async function applyAdjustHp(
  campaignId: string,
  characterId: string,
  a: Extract<Action, { kind: 'adjust_hp' }>
): Promise<ApplyResult> {
  const { rows: [ch] } = await query<{ hp_current: number | null; hp_max: number | null }>(
    `SELECT hp_current, hp_max FROM characters WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!ch) throw new Error('Character not found');

  const currentHp = ch.hp_current ?? ch.hp_max ?? 0;
  const maxHp = ch.hp_max ?? currentHp;
  const next = Math.max(0, Math.min(maxHp, currentHp + a.delta));

  await query(
    `UPDATE characters SET hp_current = $1, updated_at = NOW()
     WHERE id = $2 AND campaign_id = $3`,
    [next, characterId, campaignId]
  );
  await afterWrite(campaignId, characterId);

  return {
    status: 'success',
    action: a,
    result: { hpCurrent: next, hpMax: maxHp, previous: currentHp },
    message: `HP ${currentHp} → ${next}${maxHp ? ` / ${maxHp}` : ''}.`,
  };
}

// ---- append_notes ----------------------------------------------------------

async function applyAppendNotes(
  campaignId: string,
  characterId: string,
  a: Extract<Action, { kind: 'append_notes' }>
): Promise<ApplyResult> {
  const { rows: [ch] } = await query<{ notes: string | null }>(
    `SELECT notes FROM characters WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!ch) throw new Error('Character not found');

  const stamp = new Date().toISOString().slice(0, 10);
  const prefix = ch.notes?.trim() ? `${ch.notes}\n\n` : '';
  const next = `${prefix}- (${stamp}) ${a.text}`;

  await query(
    `UPDATE characters SET notes = $1, updated_at = NOW()
     WHERE id = $2 AND campaign_id = $3`,
    [next, characterId, campaignId]
  );
  await afterWrite(campaignId, characterId);

  return {
    status: 'success',
    action: a,
    result: { notes: next },
    message: 'Added to your personal notes.',
  };
}

// ---------------------------------------------------------------------------
// Shared post-write side effects (real-time + embedding refresh)
// ---------------------------------------------------------------------------

async function afterWrite(campaignId: string, characterId: string): Promise<void> {
  await publish(campaignId, 'character.resources_updated', { campaignId, characterId });
  // We avoid importing reindexCharacter from ./routes/characters to prevent a
  // circular dependency; resources_updated invalidates the character query on
  // the client and embeddings refresh on the next full reindex.
}

// ---------------------------------------------------------------------------
// System-prompt snippet (kept here so the format stays in sync with the schema)
// ---------------------------------------------------------------------------

export const ACTION_SYSTEM_PROMPT = `
You may propose character updates by emitting <action> tags (valid JSON)
alongside your reply. The player taps "Apply" to confirm each one, so
suggest them when the user's message clearly describes a change.

Kinds (one tag per change):
  <action>{"kind":"add_item","name":"Wand of Magic Missiles","quantity":1}</action>
  <action>{"kind":"remove_item","name":"Healing Potion","quantity":1}</action>
  <action>{"kind":"adjust_currency","gp":50,"sp":-2}</action>
  <action>{"kind":"adjust_hp","delta":-12,"reason":"goblin javelin"}</action>
  <action>{"kind":"append_notes","text":"Bram in Phandalin: 10% discount."}</action>

Rules:
- Propose ONLY this character's sheet mechanics (inventory, HP, currency,
  personal notes). Never propose world canon, timeline entries, NPC or party
  story facts, or anything the DM must approve as shared truth.
- Emit only when the CURRENT message literally describes the change (gain,
  loss, damage, transaction). Never infer the other side of a trade — if
  the user says "he gave me a potion" that is add_item only, not also
  adjust_currency. Hypotheticals and planning questions produce NO actions.
- Use integer deltas (positive = gain, negative = loss). Use specific item
  names when given, otherwise a short canonical name ("Iron longsword").
- Never repeat an action already marked [applied] in prior turns or marked
  ✓ in a [TOOL RESULTS] turn. Do not re-emit [pending]/[dismissed] actions
  unless the user explicitly asks again.
- [TOOL RESULTS] turns are auto-notifications, not user speech. Reply in
  1–2 short sentences acknowledging the outcome (add brief color if useful).
  If an action failed (✗), explain briefly and suggest a remedy. Do NOT
  emit new actions on these turns.
- Keep your prose short and natural; the UI renders action tags as cards.
`.trim();
