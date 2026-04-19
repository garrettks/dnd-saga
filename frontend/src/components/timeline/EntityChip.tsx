'use client';

import type { TimelineEventRef } from '@/lib/api';
import { cn } from '@/lib/utils';

export type EntityOpenHints = {
  locationId?: string;
  encounterId?: string;
  characterId?: string;
};

export type EntityOpenTarget = {
  entityType: string;
  entityId: string | null;
  label: string | null;
  hints?: EntityOpenHints;
};

interface Props {
  refEntry: TimelineEventRef;
  hints?: EntityOpenHints;
  onOpen: (target: EntityOpenTarget) => void;
  className?: string;
  compact?: boolean;
}

function chipLabel(entry: TimelineEventRef): string {
  if (entry.label?.trim()) return entry.label.trim();
  if (entry.entityId) return entry.entityId.slice(0, 8) + '…';
  return entry.entityType.replace(/_/g, ' ');
}

export function EntityChip({ refEntry, hints, onOpen, className, compact }: Props) {
  const tappable = !!(refEntry.entityId ?? refEntry.label?.trim());

  return (
    <button
      type="button"
      disabled={!tappable}
      onClick={() =>
        onOpen({
          entityType: refEntry.entityType,
          entityId: refEntry.entityId,
          label: refEntry.label,
          hints,
        })
      }
      className={cn(
        'inline-flex max-w-full items-center rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary hover:bg-primary/15 transition-colors',
        !tappable && 'opacity-50 cursor-not-allowed',
        compact && 'px-1.5 py-0 text-[11px]',
        className
      )}
    >
      {chipLabel(refEntry)}
    </button>
  );
}
