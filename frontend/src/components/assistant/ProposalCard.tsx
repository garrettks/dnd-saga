'use client';

import { Trash2 } from 'lucide-react';
import type { DmDraftProposalRow } from '@/lib/api';
import { draftProposalNarrative } from './dmDraftProposalDisplay';
import { cn } from '@/lib/utils';

// ── Tags ─────────────────────────────────────────────────────────────────────

type TagColor = 'blue' | 'green' | 'red' | 'amber' | 'violet' | 'slate';

interface Tag {
  label: string;
  color: TagColor;
}

const TAG_COLOR: Record<TagColor, string> = {
  blue:   'bg-blue-500/15   text-blue-700   dark:text-blue-400',
  green:  'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
  red:    'bg-red-500/15    text-red-700    dark:text-red-400',
  amber:  'bg-amber-500/15  text-amber-700  dark:text-amber-400',
  violet: 'bg-violet-500/15 text-violet-700 dark:text-violet-400',
  slate:  'bg-muted         text-muted-foreground',
};

function extractTags(p: DmDraftProposalRow): Tag[] {
  const pl = (p.payload ?? {}) as Record<string, unknown>;
  const tags: Tag[] = [];

  switch (p.kind) {
    case 'log_event': {
      const cat = typeof pl.category === 'string' ? pl.category : null;
      if (cat) tags.push({ label: cat, color: 'blue' });
      if (pl.visibility === 'dm_only') tags.push({ label: 'DM only', color: 'amber' });
      break;
    }

    case 'award_item': {
      const name = typeof pl.name === 'string' ? pl.name : '';
      const qty  = typeof pl.quantity === 'number' ? pl.quantity : 1;
      if (name) tags.push({ label: qty > 1 ? `${qty}× ${name}` : name, color: 'green' });
      tags.push({ label: 'free', color: 'slate' });
      break;
    }

    case 'purchase_item': {
      const name = typeof pl.name === 'string' ? pl.name : '';
      const qty  = typeof pl.quantity === 'number' ? pl.quantity : 1;
      if (name) tags.push({ label: qty > 1 ? `${qty}× ${name}` : name, color: 'green' });
      for (const d of ['pp', 'gp', 'ep', 'sp', 'cp'] as const) {
        const v = typeof pl[d] === 'number' ? (pl[d] as number) : 0;
        if (v > 0) tags.push({ label: `${v} ${d}`, color: 'red' });
      }
      break;
    }

    case 'award_currency': {
      for (const d of ['pp', 'gp', 'ep', 'sp', 'cp'] as const) {
        const v = typeof pl[d] === 'number' ? (pl[d] as number) : 0;
        if (v !== 0)
          tags.push({ label: `${v > 0 ? '+' : ''}${v} ${d}`, color: v > 0 ? 'green' : 'red' });
      }
      if (pl.scope === 'party') tags.push({ label: 'party', color: 'slate' });
      break;
    }

    case 'set_npc_disposition': {
      const disp = typeof pl.disposition === 'string' ? pl.disposition : '';
      const dispColor: Record<string, TagColor> = {
        hostile: 'red', unfriendly: 'amber', indifferent: 'slate',
        friendly: 'green', helpful: 'green',
      };
      if (disp) tags.push({ label: disp, color: dispColor[disp] ?? 'slate' });
      tags.push({ label: 'NPC', color: 'violet' });
      break;
    }

    case 'adjust_character_hp': {
      const d = typeof pl.delta === 'number' ? pl.delta : 0;
      tags.push({ label: `${d > 0 ? '+' : ''}${d} HP`, color: d >= 0 ? 'green' : 'red' });
      break;
    }

    case 'apply_character_condition':
    case 'apply_condition': {
      const c = typeof pl.condition === 'string' ? pl.condition : '';
      if (c) tags.push({ label: c, color: 'amber' });
      break;
    }

    case 'remove_character_condition':
    case 'remove_condition': {
      const c = typeof pl.condition === 'string' ? pl.condition : '';
      if (c) tags.push({ label: `remove: ${c}`, color: 'slate' });
      break;
    }

    case 'update_quest_status': {
      const status = typeof pl.status === 'string' ? pl.status : '';
      const name   = typeof pl.name   === 'string' ? pl.name   : '';
      const statusColor: Record<string, TagColor> = {
        completed: 'green', failed: 'red', active: 'blue', introduced: 'blue',
      };
      if (name) tags.push({ label: name, color: 'violet' });
      if (status) tags.push({ label: status, color: statusColor[status] ?? 'slate' });
      break;
    }

    case 'adjust_faction_standing': {
      const d = typeof pl.delta === 'number' ? pl.delta : 0;
      tags.push({ label: `${d > 0 ? '+' : ''}${d}`, color: d >= 0 ? 'green' : 'red' });
      tags.push({ label: 'faction', color: 'violet' });
      break;
    }

    case 'log_rest': {
      const kind = typeof pl.kind === 'string' ? pl.kind : '';
      if (kind) tags.push({ label: `${kind} rest`, color: 'slate' });
      break;
    }

    case 'grant_inspiration':
      tags.push({ label: 'inspiration', color: 'amber' });
      break;

    case 'create_npc': {
      const name = typeof pl.name === 'string' ? pl.name : '';
      if (name) tags.push({ label: name, color: 'violet' });
      tags.push({ label: 'new NPC', color: 'slate' });
      break;
    }

    case 'update_npc_notes':
    case 'update_npc_dm_notes':
      tags.push({ label: 'NPC', color: 'violet' });
      break;

    case 'set_current_location':
      tags.push({ label: 'move party', color: 'blue' });
      break;
  }

  return tags;
}

// ── Kind icon (emoji keeps bundle lean, fits the DnD aesthetic) ──────────────

const KIND_ICON: Record<string, string> = {
  log_event:                   '📖',
  award_item:                  '🎁',
  purchase_item:               '🛒',
  award_currency:              '💰',
  set_npc_disposition:         '😤',
  update_npc_notes:            '📝',
  update_npc_dm_notes:         '🔏',
  create_npc:                  '👤',
  update_npc:                  '👤',
  adjust_character_hp:         '❤️',
  apply_character_condition:   '⚕️',
  remove_character_condition:  '💊',
  apply_condition:             '⚕️',
  remove_condition:            '💊',
  update_quest_status:         '📜',
  adjust_faction_standing:     '⚔️',
  log_rest:                    '💤',
  grant_inspiration:           '✨',
  spend_inspiration:           '💫',
  set_current_location:        '📍',
};

// ── Component ─────────────────────────────────────────────────────────────────

interface Props {
  proposal: DmDraftProposalRow;
  onEdit: (p: DmDraftProposalRow) => void;
  onDismiss: (id: string) => void;
}

export function ProposalCard({ proposal: p, onEdit, onDismiss }: Props) {
  const tags    = extractTags(p);
  const isFailed = p.status === 'failed';
  const isEdited = p.status === 'edited';
  const icon    = KIND_ICON[p.kind] ?? '•';

  return (
    <li
      className={cn(
        'rounded-md border group transition-colors',
        isFailed
          ? 'border-destructive/40 bg-destructive/5'
          : isEdited
          ? 'border-blue-500/40 bg-blue-500/5'
          : 'border-border/60 bg-card hover:bg-muted/40',
      )}
    >
      {/* Summary row */}
      <div className="flex items-start gap-1.5 px-2 pt-2 pb-1">
        <span className="text-sm leading-none mt-0.5 shrink-0 select-none" aria-hidden>
          {icon}
        </span>
        <button
          type="button"
          className="flex-1 min-w-0 text-left"
          onClick={() => onEdit(p)}
        >
          <p
            className={cn(
              'text-xs leading-snug line-clamp-2',
              isFailed ? 'text-destructive/80' : 'text-foreground/80',
            )}
          >
            {draftProposalNarrative(p)}
          </p>
          {isFailed && p.error ? (
            <p className="text-[10px] text-destructive mt-0.5 line-clamp-1 italic">
              {p.error}
            </p>
          ) : null}
        </button>
        <button
          type="button"
          className="opacity-0 group-hover:opacity-100 shrink-0 rounded p-1.5 mt-0.5
                     text-muted-foreground hover:text-destructive hover:bg-destructive/10
                     transition-all"
          onClick={() => onDismiss(p.id)}
          aria-label="Remove proposal"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </div>

      {/* Entity / value tags */}
      {tags.length > 0 ? (
        <div className="flex flex-wrap gap-1 px-2 pb-2">
          {tags.map((tag, i) => (
            <span
              key={i}
              className={cn(
                'inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium leading-none',
                TAG_COLOR[tag.color],
              )}
            >
              {tag.label}
            </span>
          ))}
        </div>
      ) : null}
    </li>
  );
}
