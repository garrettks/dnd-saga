import type { DmDraftProposalRow } from '@/lib/api';

/** Short labels for world-action kinds (shown in draft list badges). */
export const DM_ACTION_KIND_LABEL: Record<string, string> = {
  log_event: 'Timeline',
  set_npc_disposition: 'Disposition',
  update_npc_notes: 'NPC notes (players)',
  update_npc_dm_notes: 'NPC notes (DM)',
  create_npc: 'New NPC',
  update_npc: 'NPC profile',
  update_location: 'Location',
  reveal_location_detail: 'Reveal detail',
  create_location_detail: 'Location detail',
  set_current_location: 'Party location',
  adjust_character_hp: 'HP',
  apply_condition: 'Condition',
  remove_condition: 'Remove condition',
  apply_combatant_condition: 'Combatant condition',
  remove_combatant_condition: 'Remove combatant condition',
  apply_character_condition: 'Character condition',
  remove_character_condition: 'Remove character condition',
  award_currency: 'Currency',
  award_item: 'Item',
  purchase_item: 'Purchase',
  update_quest_status: 'Quest',
  adjust_faction_standing: 'Faction',
  log_rest: 'Rest',
  grant_inspiration: 'Inspiration',
  spend_inspiration: 'Spend inspiration',
  item_used: 'Item used',
  transfer_currency: 'Transfer Currency',
  transfer_item: 'Transfer Item',
};

const GENERIC_SUMMARY = /^(?:\w+)\s+action$/i;

/**
 * One-line title for the draft card: prefers `summary`, then payload hints, then kind.
 */
export function draftProposalTitle(p: DmDraftProposalRow): string {
  const raw = p.summary?.trim() ?? '';
  if (raw && !GENERIC_SUMMARY.test(raw)) return raw;

  const payload = (p.payload ?? {}) as Record<string, unknown>;

  if (p.kind === 'log_event') {
    const s = typeof payload.summary === 'string' ? payload.summary.trim() : '';
    if (s) return s;
  }

  if (p.kind === 'set_npc_disposition') {
    const disp = typeof payload.disposition === 'string' ? payload.disposition : '';
    if (disp) return `NPC attitude → ${disp}`;
  }

  if (p.kind === 'update_npc_notes' && typeof payload.appendNotes === 'string') {
    const t = payload.appendNotes.trim();
    if (t) return t.length > 120 ? `${t.slice(0, 117)}…` : t;
  }

  if (p.kind === 'update_npc_dm_notes' && typeof payload.appendDmNotes === 'string') {
    const t = payload.appendDmNotes.trim();
    if (t) return t.length > 120 ? `${t.slice(0, 117)}…` : t;
  }

  if (p.kind === 'update_npc') {
    const keys = Object.keys(payload).filter(
      (k) => k !== 'npcId' && payload[k as keyof typeof payload] !== undefined
    );
    if (keys.length > 0) return `Update: ${keys.join(', ')}`;
  }

  if (p.kind === 'update_location' && typeof payload.locationId === 'string') {
    return 'Location update';
  }

  if (p.kind === 'award_item') {
    const n = typeof payload.name === 'string' ? payload.name.trim() : '';
    const q = typeof payload.quantity === 'number' ? payload.quantity : 1;
    if (n) return q > 1 ? `${q}× ${n}` : `Grant: ${n}`;
  }

  if (p.kind === 'purchase_item') {
    const n = typeof payload.name === 'string' ? payload.name.trim() : '';
    const q = typeof payload.quantity === 'number' ? payload.quantity : 1;
    if (n) return q > 1 ? `${q}× ${n}` : `Buy: ${n}`;
  }

  if (p.kind === 'award_currency') {
    const denoms = ['gp', 'pp', 'ep', 'sp', 'cp'] as const;
    const parts: string[] = [];
    for (const d of denoms) {
      const v = payload[d];
      if (typeof v === 'number' && v !== 0) parts.push(`${v > 0 ? '+' : ''}${v} ${d}`);
    }
    if (parts.length) return parts.join(', ');
  }

  if (p.kind === 'transfer_currency') {
    const src = typeof payload.sourceCharacterName === 'string' ? payload.sourceCharacterName : '?';
    const tgt = typeof payload.targetCharacterName === 'string' ? payload.targetCharacterName : '?';
    const denoms = ['gp', 'pp', 'ep', 'sp', 'cp'] as const;
    const parts: string[] = [];
    for (const d of denoms) {
      const v = payload[d];
      if (typeof v === 'number' && v > 0) parts.push(`${v} ${d}`);
    }
    return `${src} → ${tgt}${parts.length ? `: ${parts.join(', ')}` : ''}`;
  }

  if (p.kind === 'transfer_item') {
    const src = typeof payload.sourceCharacterName === 'string' ? payload.sourceCharacterName : '?';
    const tgt = typeof payload.targetCharacterName === 'string' ? payload.targetCharacterName : '?';
    const name = typeof payload.itemName === 'string' ? payload.itemName : 'item';
    const qty = typeof payload.quantity === 'number' && payload.quantity > 1 ? `${payload.quantity}× ` : '';
    return `${src} → ${tgt}: ${qty}${name}`;
  }

  if (raw) return raw;
  return fallbackKindPhrase(p.kind);
}

function fallbackKindPhrase(kind: string): string {
  return (
    DM_ACTION_KIND_LABEL[kind] ??
    kind.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
  );
}

export function draftProposalKindLabel(kind: string): string {
  return DM_ACTION_KIND_LABEL[kind] ?? kind.replace(/_/g, ' ');
}

/**
 * Story-style one-liner for the running action list. Prefers the AI-generated
 * summary (which already includes entity names) and falls back to draftProposalTitle.
 */
export function draftProposalNarrative(p: DmDraftProposalRow): string {
  const s = p.summary?.trim() ?? '';
  if (s) return s;
  return draftProposalTitle(p);
}
