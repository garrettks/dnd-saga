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
import { publish } from '../events';
import { resolveCharacterByName } from './characterNameResolver';
import { resolveStrictItemConfigForAward } from './dndItemCatalogSearch';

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

const TransferCurrencySchema = z.object({
  kind:       z.literal('transfer_currency'),
  targetId:   z.string().optional(),
  targetType: z.enum(['character', 'npc']),
  targetName: z.string().min(1).max(100),
  cp:         z.number().int().min(0).optional(),
  sp:         z.number().int().min(0).optional(),
  ep:         z.number().int().min(0).optional(),
  gp:         z.number().int().min(0).optional(),
  pp:         z.number().int().min(0).optional(),
});

const GiveItemSchema = z.object({
  kind:       z.literal('give_item'),
  targetId:   z.string().optional(),
  targetType: z.enum(['character', 'npc']),
  targetName: z.string().min(1).max(100),
  name:       z.string().min(1).max(200),
  quantity:   z.number().int().min(1).max(999).optional(),
});

const HealOtherSchema = z.object({
  kind:       z.literal('heal_other'),
  targetId:   z.string().uuid(),
  targetName: z.string().min(1).max(100),
  delta:      z.number().int().min(1),
  reason:     z.string().max(200).optional(),
});

const AdjustSpellSlotsSchema = z.object({
  kind:   z.literal('adjust_spell_slots'),
  level:  z.number().int().min(1).max(9),
  delta:  z.number().int(),
  reason: z.string().max(200).optional(),
});

const ActivateClassFeatureSchema = z.object({
  kind:            z.literal('activate_class_feature'),
  featureSlug:     z.string().min(1).max(80),
  featureName:     z.string().min(1).max(120),
  // For Hunter's Mark: name of the target (advisor can't know the combatant UUID)
  markedTargetName: z.string().max(100).optional(),
  reason:          z.string().max(200).optional(),
});

export const ActionSchema = z.discriminatedUnion('kind', [
  AddItemSchema,
  RemoveItemSchema,
  AdjustCurrencySchema,
  AdjustHpSchema,
  AppendNotesSchema,
  TransferCurrencySchema,
  GiveItemSchema,
  HealOtherSchema,
  AdjustSpellSlotsSchema,
  ActivateClassFeatureSchema,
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
    case 'transfer_currency': {
      const denoms = ['pp', 'gp', 'ep', 'sp', 'cp'] as const;
      const parts = denoms
        .filter((d) => typeof a[d] === 'number' && a[d]! > 0)
        .map((d) => `${a[d]} ${d}`);
      return `Give ${parts.join(', ')} to ${a.targetName}`;
    }
    case 'give_item': {
      const qty = a.quantity ?? 1;
      return qty > 1
        ? `Give ${qty}× ${a.name} to ${a.targetName}`
        : `Give ${a.name} to ${a.targetName}`;
    }
    case 'heal_other': {
      const suffix = a.reason ? ` — ${a.reason}` : '';
      return `Heal ${a.targetName} (+${a.delta} HP)${suffix}`;
    }
    case 'adjust_spell_slots': {
      const sign = a.delta >= 0 ? '+' : '';
      const suffix = a.reason ? ` — ${a.reason}` : '';
      return `Spell slot level ${a.level} (${sign}${a.delta})${suffix}`;
    }
    case 'activate_class_feature': {
      const suffix = a.reason ? ` — ${a.reason}` : '';
      return `Use ${a.featureName}${suffix}`;
    }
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
// Apply
// ---------------------------------------------------------------------------

export interface ApplyResult {
  status: 'success';
  action: Action;
  /** Arbitrary result payload (new item, updated currency, etc.) */
  result: Record<string, unknown>;
  /** Human-readable confirmation for chat. */
  message: string;
  /** Additional character IDs modified by this action (for reindexing). */
  sideEffectCharacterIds?: string[];
}

export async function applyAction(
  campaignId: string,
  characterId: string,
  action: Action
): Promise<ApplyResult> {
  switch (action.kind) {
    case 'add_item':           return applyAddItem(campaignId, characterId, action);
    case 'remove_item':        return applyRemoveItem(campaignId, characterId, action);
    case 'adjust_currency':    return applyAdjustCurrency(campaignId, characterId, action);
    case 'adjust_hp':          return applyAdjustHp(campaignId, characterId, action);
    case 'append_notes':       return applyAppendNotes(campaignId, characterId, action);
    case 'transfer_currency':  return applyTransferCurrency(campaignId, characterId, action);
    case 'give_item':          return applyGiveItem(campaignId, characterId, action);
    case 'heal_other':         return applyHealOther(campaignId, characterId, action);
    case 'adjust_spell_slots':      return applyAdjustSpellSlots(campaignId, characterId, action);
    case 'activate_class_feature':  return applyActivateClassFeature(campaignId, characterId, action);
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
  source?: string;
  category?: string;
  equipable?: boolean;
  consumable?: boolean;
  rarity?: string;
  cost?: unknown;
  attunement?: boolean;
  weapon?: unknown;
  armor?: unknown;
}

async function applyAddItem(
  campaignId: string,
  characterId: string,
  a: Extract<Action, { kind: 'add_item' }>
): Promise<ApplyResult> {
  // Strict exact/prefix name match only — embedding NN remaps homebrew names
  // onto unrelated SRD items (e.g. "Iron Maiden's circlet" → Talisman of Ultimate Evil).
  const catalog = await resolveStrictItemConfigForAward(a.name);

  const base = catalog
    ? {
        name: catalog.name,
        slug: catalog.slug,
        source: catalog.source,
        category: catalog.category,
        equipable: catalog.equipable,
        consumable: catalog.consumable,
        ...(catalog.rarity != null ? { rarity: catalog.rarity } : {}),
        ...(catalog.weight != null ? { weight: catalog.weight } : {}),
        ...(catalog.cost != null ? { cost: catalog.cost } : {}),
        ...(catalog.description != null ? { description: catalog.description } : {}),
        ...(catalog.attunement != null ? { attunement: catalog.attunement } : {}),
        ...(catalog.weapon ? { weapon: catalog.weapon } : {}),
        ...(catalog.armor ? { armor: catalog.armor } : {}),
      }
    : {
        name: a.name.trim(),
        source: 'manual',
        equipable: false,
        consumable: false,
      };

  const item: InventoryItem = {
    itemId: randomUUID(),
    quantity: a.quantity ?? 1,
    ...base,
    ...(a.description ? { description: a.description } : {}),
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
    result: { item, matchedSrd: Boolean(catalog) },
    message: catalog
      ? `Added ${item.name} to your inventory (matched SRD entry).`
      : `Added ${item.name} to your inventory as a custom item.`,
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
// Validation helpers for transfer / heal actions
// ---------------------------------------------------------------------------

interface SpellEntry {
  name: string;
  slug?: string;
  level: number;
  usesSpellSlot?: boolean;
}

interface FeatureEntry {
  featureName: string;
  usesRemaining: number;
  usesMax?: number;
}

const HEALING_SPELL_SLUGS = new Set([
  'cure-wounds', 'healing-word', 'mass-healing-word', 'mass-cure-wounds',
  'prayer-of-healing', 'aura-of-vitality', 'life-transference', 'heal',
  'regenerate', 'power-word-heal',
]);

const HEALING_FEATURE_NAMES = new Set(['lay on hands']);

function assertCanHeal(actor: {
  spells:      SpellEntry[]                   | null;
  spell_slots: Record<string, number>         | null;
  features:    FeatureEntry[]                 | null;
  inventory:   InventoryItem[]                | null;
}): void {
  // 1. Healing spell + available slot (requires both spell list and slot data)
  if (actor.spells && actor.spell_slots) {
    const slots = actor.spell_slots;
    const canCast = actor.spells.some((s) => {
      if (s.usesSpellSlot === false) return false;
      const slug = s.slug ?? s.name.toLowerCase().replace(/ /g, '-');
      return HEALING_SPELL_SLUGS.has(slug) && (slots[String(s.level)] ?? 0) > 0;
    });
    if (canCast) return;
  }

  // 2. Lay on Hands or similar limited-use feature with remaining points
  const canUseFeature = (actor.features ?? []).some(
    (f) => HEALING_FEATURE_NAMES.has(f.featureName.toLowerCase()) && f.usesRemaining > 0
  );
  if (canUseFeature) return;

  // 3. Healing potion in inventory (can be used on others)
  const hasPotion = (actor.inventory ?? []).some((it) => {
    const n = it.name.toLowerCase();
    return n.includes('healing') && n.includes('potion');
  });
  if (hasPotion) return;

  // Build a diagnostic error message
  const lines: string[] = [];

  if (actor.spells && actor.spell_slots) {
    const known = actor.spells.filter((s) => {
      const slug = s.slug ?? s.name.toLowerCase().replace(/ /g, '-');
      return HEALING_SPELL_SLUGS.has(slug);
    });
    if (known.length === 0) {
      lines.push('no healing spells known');
    } else {
      const levels = [...new Set(known.map((s) => s.level))].sort((a, b) => a - b);
      const slotInfo = levels
        .map((lvl) => `lvl ${lvl}: ${(actor.spell_slots ?? {})[String(lvl)] ?? 0} slots`)
        .join(', ');
      lines.push(`healing spell slots exhausted (${slotInfo})`);
    }
  } else {
    lines.push('no spell data on record');
  }

  const layOnHands = (actor.features ?? []).find(
    (f) => HEALING_FEATURE_NAMES.has(f.featureName.toLowerCase())
  );
  if (layOnHands) {
    lines.push(`Lay on Hands exhausted (0 / ${layOnHands.usesMax ?? '?'} hp remaining)`);
  }

  lines.push('no healing potions in inventory');
  throw new Error(`Cannot heal another character: ${lines.join('; ')}.`);
}

// ---- transfer_currency -----------------------------------------------------

async function applyTransferCurrency(
  campaignId: string,
  characterId: string,
  a: Extract<Action, { kind: 'transfer_currency' }>
): Promise<ApplyResult> {
  const denoms = ['cp', 'sp', 'ep', 'gp', 'pp'] as const;
  const hasAny = denoms.some((d) => typeof a[d] === 'number' && a[d]! > 0);
  if (!hasAny) throw new Error('No currency amount specified');

  // Resolve target character by name when targetId is missing or unverified
  let resolvedTargetId = a.targetId;
  if (a.targetType === 'character') {
    const res = await resolveCharacterByName(campaignId, a.targetName);
    if (res && 'id' in res) {
      resolvedTargetId = res.id;
    } else if (!resolvedTargetId) {
      const candidates = res?.candidates.map((c) => c.name).join(', ') ?? 'none';
      throw new Error(
        `Ambiguous or unknown character "${a.targetName}". Candidates: ${candidates}. Ask the user to clarify.`
      );
    }
  }

  const { rows: [ch] } = await query<{ currency: Partial<CurrencyRecord> | null; name: string }>(
    `SELECT currency, name FROM characters WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!ch) throw new Error('Character not found');

  const current: CurrencyRecord = { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0, ...(ch.currency ?? {}) };

  // Verify sufficient funds per denomination before any write.
  for (const d of denoms) {
    const needed = a[d] ?? 0;
    if (needed > 0 && current[d] < needed) {
      throw new Error(
        `Insufficient ${d}: you have ${current[d]} but need ${needed} to give to ${a.targetName}.`
      );
    }
  }

  const after: CurrencyRecord = {
    cp: current.cp - (a.cp ?? 0),
    sp: current.sp - (a.sp ?? 0),
    ep: current.ep - (a.ep ?? 0),
    gp: current.gp - (a.gp ?? 0),
    pp: current.pp - (a.pp ?? 0),
  };

  await query(
    `UPDATE characters SET currency = $1::jsonb, updated_at = NOW() WHERE id = $2 AND campaign_id = $3`,
    [JSON.stringify(after), characterId, campaignId]
  );
  await afterWrite(campaignId, characterId);

  const sideEffectCharacterIds: string[] = [];

  if (a.targetType === 'character') {
    const { rows: [target] } = await query<{ currency: Partial<CurrencyRecord> | null }>(
      `SELECT currency FROM characters WHERE id = $1 AND campaign_id = $2`,
      [resolvedTargetId, campaignId]
    );
    if (target) {
      const tc: CurrencyRecord = { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0, ...(target.currency ?? {}) };
      const tc2: CurrencyRecord = {
        cp: tc.cp + (a.cp ?? 0),
        sp: tc.sp + (a.sp ?? 0),
        ep: tc.ep + (a.ep ?? 0),
        gp: tc.gp + (a.gp ?? 0),
        pp: tc.pp + (a.pp ?? 0),
      };
      await query(
        `UPDATE characters SET currency = $1::jsonb, updated_at = NOW() WHERE id = $2 AND campaign_id = $3`,
        [JSON.stringify(tc2), resolvedTargetId, campaignId]
      );
      await afterWrite(campaignId, resolvedTargetId!);
      sideEffectCharacterIds.push(resolvedTargetId!);
    }
  } else {
    const parts = denoms
      .filter((d) => typeof a[d] === 'number' && a[d]! > 0)
      .map((d) => `${a[d]} ${d}`)
      .join(', ');
    const note = `Received ${parts} from ${ch.name}.`;
    await query(
      `UPDATE npcs
          SET notes = CASE WHEN notes IS NULL OR notes = '' THEN $1 ELSE notes || E'\\n' || $1 END
        WHERE id = $2 AND campaign_id = $3`,
      [note, resolvedTargetId, campaignId]
    );
  }

  const summary = denoms
    .filter((d) => typeof a[d] === 'number' && a[d]! > 0)
    .map((d) => `${a[d]} ${d}`)
    .join(', ');

  return {
    status: 'success',
    action: a,
    result: { previous: current, current: after },
    message: `Gave ${summary} to ${a.targetName}.`,
    sideEffectCharacterIds,
  };
}

// ---- give_item -------------------------------------------------------------

async function applyGiveItem(
  campaignId: string,
  characterId: string,
  a: Extract<Action, { kind: 'give_item' }>
): Promise<ApplyResult> {
  // Resolve target character by name when targetId is missing or unverified
  let resolvedTargetId = a.targetId;
  if (a.targetType === 'character') {
    const res = await resolveCharacterByName(campaignId, a.targetName);
    if (res && 'id' in res) {
      resolvedTargetId = res.id;
    } else if (!resolvedTargetId) {
      const candidates = res?.candidates.map((c) => c.name).join(', ') ?? 'none';
      throw new Error(
        `Ambiguous or unknown character "${a.targetName}". Candidates: ${candidates}. Ask the user to clarify.`
      );
    }
  }

  const { rows: [ch] } = await query<{ inventory: InventoryItem[] | null; name: string }>(
    `SELECT inventory, name FROM characters WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!ch) throw new Error('Character not found');

  const items: InventoryItem[] = ch.inventory ?? [];
  const target = pickBestItemMatch(items, a.name);
  if (!target) throw new Error(`No inventory item matching "${a.name}" was found.`);

  const qty = a.quantity ?? 1;
  if (qty > target.quantity) {
    throw new Error(
      `You only have ${target.quantity}× ${target.name} — cannot give ${qty}.`
    );
  }

  const updated = items
    .map((it) => {
      if (it.itemId !== target.itemId) return it;
      const next = it.quantity - qty;
      return next > 0 ? { ...it, quantity: next } : null;
    })
    .filter((it): it is InventoryItem => it !== null);

  await query(
    `UPDATE characters SET inventory = $1::jsonb, updated_at = NOW() WHERE id = $2 AND campaign_id = $3`,
    [JSON.stringify(updated), characterId, campaignId]
  );
  await afterWrite(campaignId, characterId);

  const sideEffectCharacterIds: string[] = [];

  if (a.targetType === 'character') {
    const { rows: [tch] } = await query<{ inventory: InventoryItem[] | null }>(
      `SELECT inventory FROM characters WHERE id = $1 AND campaign_id = $2`,
      [resolvedTargetId, campaignId]
    );
    if (tch) {
      const giftItem: InventoryItem = { ...target, itemId: randomUUID(), quantity: qty };
      const targetInv = [...(tch.inventory ?? []), giftItem];
      await query(
        `UPDATE characters SET inventory = $1::jsonb, updated_at = NOW() WHERE id = $2 AND campaign_id = $3`,
        [JSON.stringify(targetInv), resolvedTargetId, campaignId]
      );
      await afterWrite(campaignId, resolvedTargetId!);
      sideEffectCharacterIds.push(resolvedTargetId!);
    }
  } else {
    const note = `Received ${qty > 1 ? `${qty}× ` : ''}${target.name} from ${ch.name}.`;
    await query(
      `UPDATE npcs
          SET notes = CASE WHEN notes IS NULL OR notes = '' THEN $1 ELSE notes || E'\\n' || $1 END
        WHERE id = $2 AND campaign_id = $3`,
      [note, resolvedTargetId, campaignId]
    );
  }

  return {
    status: 'success',
    action: a,
    result: { givenItemId: target.itemId, givenQuantity: qty, name: target.name },
    message: `Gave ${qty > 1 ? `${qty}× ` : ''}${target.name} to ${a.targetName}.`,
    sideEffectCharacterIds,
  };
}

// ---- heal_other ------------------------------------------------------------

async function applyHealOther(
  campaignId: string,
  actorCharacterId: string,
  a: Extract<Action, { kind: 'heal_other' }>
): Promise<ApplyResult> {
  const [{ rows: [actor] }, { rows: [ch] }] = await Promise.all([
    query<{
      spells:      SpellEntry[]           | null;
      spell_slots: Record<string, number> | null;
      features:    FeatureEntry[]         | null;
      inventory:   InventoryItem[]        | null;
    }>(
      `SELECT spells, spell_slots, features, inventory
         FROM characters WHERE id = $1 AND campaign_id = $2`,
      [actorCharacterId, campaignId]
    ),
    query<{ hp_current: number | null; hp_max: number | null }>(
      `SELECT hp_current, hp_max FROM characters WHERE id = $1 AND campaign_id = $2`,
      [a.targetId, campaignId]
    ),
  ]);

  if (!actor) throw new Error('Your character not found');
  if (!ch)    throw new Error(`Character "${a.targetName}" not found`);

  assertCanHeal(actor);

  const currentHp = ch.hp_current ?? ch.hp_max ?? 0;
  const maxHp = ch.hp_max ?? currentHp;
  const next = Math.max(0, Math.min(maxHp, currentHp + a.delta));

  await query(
    `UPDATE characters SET hp_current = $1, updated_at = NOW() WHERE id = $2 AND campaign_id = $3`,
    [next, a.targetId, campaignId]
  );
  await afterWrite(campaignId, a.targetId);

  return {
    status: 'success',
    action: a,
    result: { hpCurrent: next, hpMax: maxHp, previous: currentHp },
    message: `${a.targetName}: HP ${currentHp} → ${next}${maxHp ? ` / ${maxHp}` : ''}.`,
    sideEffectCharacterIds: [a.targetId],
  };
}

// ---- adjust_spell_slots ----------------------------------------------------

async function applyAdjustSpellSlots(
  campaignId: string,
  characterId: string,
  a: Extract<Action, { kind: 'adjust_spell_slots' }>
): Promise<ApplyResult> {
  const { rows: [ch] } = await query<{
    spell_slots:     Record<string, number> | null;
    spell_slots_max: Record<string, number> | null;
  }>(
    `SELECT spell_slots, spell_slots_max FROM characters WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!ch) throw new Error('Character not found');

  const slots:    Record<string, number> = ch.spell_slots     ?? {};
  const slotsMax: Record<string, number> = ch.spell_slots_max ?? {};
  const key = String(a.level);

  const current = slots[key] ?? 0;
  const max     = slotsMax[key] ?? 0;
  const next    = Math.max(0, Math.min(max, current + a.delta));

  const updated = { ...slots, [key]: next };

  await query(
    `UPDATE characters SET spell_slots = $1::jsonb, updated_at = NOW() WHERE id = $2 AND campaign_id = $3`,
    [JSON.stringify(updated), characterId, campaignId]
  );
  await afterWrite(campaignId, characterId);

  const suffix = a.reason ? ` (${a.reason})` : '';
  return {
    status:  'success',
    action:  a,
    result:  { level: a.level, previous: current, current: next, max },
    message: `Level ${a.level} spell slots: ${current} → ${next} / ${max}${suffix}.`,
  };
}

// ---- activate_class_feature ------------------------------------------------

async function applyActivateClassFeature(
  campaignId: string,
  characterId: string,
  a: Extract<Action, { kind: 'activate_class_feature' }>
): Promise<ApplyResult> {
  const { rows: [ch] } = await query<{ features: unknown }>(
    `SELECT features FROM characters WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!ch) throw new Error('Character not found');

  const features: Array<Record<string, unknown>> = Array.isArray(ch.features) ? ch.features as Array<Record<string, unknown>> : [];
  const normalised = a.featureSlug.trim().toLowerCase().replace(/^class-[a-z]+-/, '');
  const idx = features.findIndex((f) => {
    const storedSlug = ((f.slug ?? '') as string).toLowerCase().replace(/^class-[a-z]+-/, '');
    const storedName = ((f.name ?? f.featureName ?? '') as string).toLowerCase();
    return storedSlug === normalised || storedName === a.featureName.toLowerCase();
  });

  if (idx === -1) throw new Error(`Feature "${a.featureName}" not found on character`);
  const feature = features[idx];
  const remaining = (feature.usesRemaining as number | null) ?? 0;
  if (remaining <= 0) throw new Error(`No uses remaining for ${a.featureName}`);

  const newRemaining = remaining - 1;
  features[idx] = { ...feature, usesRemaining: newRemaining };

  await query(
    `UPDATE characters SET features = $1::jsonb, updated_at = NOW() WHERE id = $2 AND campaign_id = $3`,
    [JSON.stringify(features), characterId, campaignId]
  );
  await afterWrite(campaignId, characterId);

  const suffix = a.reason ? ` (${a.reason})` : '';
  return {
    status: 'success',
    action: a,
    result: { featureSlug: a.featureSlug, usesRemaining: newRemaining },
    message: `${a.featureName} used.${suffix} Uses remaining: ${newRemaining}.`,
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
suggest them when the user's message clearly states a change.

Kinds (one tag per change):
  <action>{"kind":"add_item","name":"Wand of Magic Missiles","quantity":1}</action>
  <action>{"kind":"remove_item","name":"Healing Potion","quantity":1}</action>
  <action>{"kind":"adjust_currency","gp":50,"sp":-2}</action>
  <action>{"kind":"adjust_hp","delta":-12,"reason":"goblin javelin"}</action>
  <action>{"kind":"append_notes","text":"Bram in Phandalin: 10% discount."}</action>
  <action>{"kind":"transfer_currency","targetType":"character","targetName":"Bram","gp":20}</action>
  <action>{"kind":"give_item","targetType":"npc","targetName":"Shivsy","name":"Healing Potion","quantity":1}</action>
  <action>{"kind":"heal_other","targetId":"<UUID>","targetName":"Bram","delta":8,"reason":"Cure Wounds"}</action>
  <action>{"kind":"adjust_spell_slots","level":1,"delta":-1,"reason":"cast Cure Wounds"}</action>
  <action>{"kind":"activate_class_feature","featureSlug":"rage","featureName":"Rage"}</action>
  <action>{"kind":"activate_class_feature","featureSlug":"second-wind","featureName":"Second Wind"}</action>

When to use each kind:
- add_item: YOU receive an item from someone or find it.
- remove_item: YOU use, consume, or lose an item (not given to anyone specific).
- adjust_currency: YOUR currency changes without a named recipient (found loot, reward, purchase).
- adjust_hp: YOUR own HP changes.
- append_notes: Add a personal note.
- transfer_currency: YOU give currency to a named character or NPC. Use the
  character's display name in targetName — the backend resolves it. Deducts
  from you AND credits them. Amounts are positive.
- give_item: YOU give an item to a named character or NPC. Use the character's
  display name in targetName. Removes from your inventory AND gives it to them
  (or notes it on an NPC).
- heal_other: YOU heal another character's HP (spell, ability, potion used on them).
  Use the TARGET's UUID, not yours.
- adjust_spell_slots: A spell slot is spent (delta negative) or recovered (delta positive).
  level is the slot level used (1–9). Emit whenever a spell with a slot is cast, even if you
  also emit heal_other or adjust_hp for the same cast. Do NOT emit for cantrips.
- activate_class_feature: YOU use a limited-use class feature (Rage, Second Wind, Action Surge,
  Hunter's Mark, etc.). Only propose when the user explicitly states they are using it AND
  usesRemaining > 0. Do NOT propose for cantrips, at-will abilities, or passive features.

Rules:
- Never infer the giver side — if someone gives YOU something, only propose
  the receiving action (add_item or adjust_currency), not what it cost them.
- Hypotheticals and planning questions produce NO actions.
- Use integer deltas (positive = gain, negative = loss). Use specific item
  names when given, otherwise a short canonical name ("Iron longsword").
- For homebrew / custom items, keep the player's exact name and optional
  description in add_item — do not rename them to a similar SRD item.
- Never propose adjust_spell_slots if the character has 0 remaining slots at that
  level — surface the shortfall in prose instead.
- Never repeat an action already marked [applied] in prior turns or marked
  ✓ in a [TOOL RESULTS] turn. Do not re-emit [pending]/[dismissed] actions
  unless the user explicitly asks again.
- [TOOL RESULTS] turns are auto-notifications, not user speech. Reply in
  1–2 short sentences acknowledging the outcome (add brief color if useful).
  If an action failed (✗), explain briefly and suggest a remedy. Do NOT
  emit new actions on these turns.
- Keep your prose short and natural; the UI renders action tags as cards.
`.trim();
