'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { TimelineListRow, TimelineEventRef } from '@/lib/api';
import { timeline } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EntityChip, type EntityOpenHints, type EntityOpenTarget } from './EntityChip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  BookOpen,
  Eye,
  EyeOff,
  FileText,
  Flag,
  Gem,
  Heart,
  MapPin,
  MoreHorizontal,
  Scroll,
  Shield,
  Skull,
  Sparkles,
  Swords,
  User,
  Users,
  Wand2,
} from 'lucide-react';
import { cn } from '@/lib/utils';

function hintsFromEventData(d: Record<string, unknown> | undefined): EntityOpenHints {
  if (!d) return {};
  return {
    locationId: typeof d.locationId === 'string' ? d.locationId : undefined,
    encounterId: typeof d.encounterId === 'string' ? d.encounterId : undefined,
    characterId: typeof d.characterId === 'string' ? d.characterId : undefined,
  };
}

function eventTypeIcon(eventType: string) {
  const t = eventType.toLowerCase();
  if (t.includes('attack') || t === 'opportunity_attack') return Swords;
  if (t.includes('damage')) return Swords;
  if (t.includes('spell') || t.includes('cast')) return Wand2;
  if (t.includes('save')) return Shield;
  if (t.includes('combat') || t.includes('turn') || t === 'ac_revealed') return Swords;
  if (t.includes('rest') || t.includes('hp')) return Heart;
  if (t.includes('quest')) return Scroll;
  if (t.includes('faction')) return Flag;
  if (t.includes('location') || t.includes('detail')) return MapPin;
  if (t.includes('scene')) return Users;
  if (t.includes('npc')) return User;
  if (t.includes('loot') || t.includes('currency') || t.includes('item')) return Gem;
  if (t.includes('inspiration')) return Sparkles;
  if (t.includes('ko') || t.includes('defeat')) return Skull;
  if (t.includes('note')) return BookOpen;
  return FileText;
}

function categoryStyle(category: string) {
  switch (category) {
    case 'combat':
      return 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300';
    case 'interaction':
      return 'border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300';
    default:
      return 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
  }
}

function SummaryWithRefs({
  summary,
  refs,
  hints,
  onOpenEntity,
}: {
  summary: string;
  refs: TimelineEventRef[];
  hints: EntityOpenHints;
  onOpenEntity: (target: EntityOpenTarget) => void;
}) {
  const labeled = refs.filter((r) => r.label?.trim());
  if (!labeled.length) {
    return <p className="text-sm text-foreground/90 leading-snug">{summary}</p>;
  }

  const parts: React.ReactNode[] = [];
  let remaining = summary;
  let guard = 0;

  while (remaining.length > 0 && guard++ < 400) {
    let bestIdx = -1;
    let bestRef: TimelineEventRef | null = null;
    for (const r of labeled) {
      const lab = r.label!.trim();
      const idx = remaining.indexOf(lab);
      if (idx >= 0 && (bestIdx < 0 || idx < bestIdx)) {
        bestIdx = idx;
        bestRef = r;
      }
    }
    if (bestIdx < 0 || !bestRef) {
      parts.push(<span key={`rest-${parts.length}`}>{remaining}</span>);
      break;
    }
    if (bestIdx > 0) {
      parts.push(<span key={`pre-${parts.length}`}>{remaining.slice(0, bestIdx)}</span>);
    }
    parts.push(
      <EntityChip
        key={`chip-${bestRef.entityType}-${bestRef.entityId ?? bestRef.label}-${parts.length}`}
        refEntry={bestRef}
        hints={hints}
        onOpen={onOpenEntity}
        compact
        className="align-baseline mx-0.5"
      />
    );
    remaining = remaining.slice(bestIdx + bestRef.label!.trim().length);
  }

  return (
    <p className="text-sm text-foreground/90 leading-snug break-words">
      {parts}
    </p>
  );
}

interface Props {
  event: TimelineListRow;
  campaignId: string;
  isDM: boolean;
  onOpenEntity: (target: EntityOpenTarget) => void;
}

export function TimelineEvent({ event, campaignId, isDM, onOpenEntity }: Props) {
  const qc = useQueryClient();
  const hints = hintsFromEventData(event.eventData);

  function openEntity(t: EntityOpenTarget) {
    onOpenEntity({
      ...t,
      hints: { ...hints, ...t.hints },
    });
  }

  const [editOpen, setEditOpen] = useState(false);
  const [editText, setEditText] = useState(event.summary);
  const [catOpen, setCatOpen] = useState(false);

  const patchMut = useMutation({
    mutationFn: (body: { summary?: string; visibility?: 'public' | 'dm_only'; category?: 'combat' | 'adventuring' | 'interaction' }) =>
      timeline.patch(campaignId, event.eventId, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
    },
  });

  const delMut = useMutation({
    mutationFn: () => timeline.delete(campaignId, event.eventId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
    },
  });

  const Icon = eventTypeIcon(event.eventType);
  const timeStr = (() => {
    try {
      return new Date(event.occurredAt).toLocaleString([], {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return event.occurredAt;
    }
  })();

  const extraRefs = (event.refs ?? []).filter((r) => {
    const lab = r.label?.trim();
    if (!lab) return true;
    return !event.summary.includes(lab);
  });

  return (
    <div className="flex items-start gap-3 py-3 border-b border-border/50 last:border-0">
      <div className="mt-0.5 shrink-0 text-muted-foreground">
        <Icon className="h-4 w-4" />
      </div>
      <div className="flex-1 min-w-0 space-y-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="outline" className={cn('text-[10px] uppercase tracking-wide', categoryStyle(event.category))}>
            {event.category}
          </Badge>
          <Badge variant="secondary" className="text-[10px] font-normal">
            {event.eventType.replace(/_/g, ' ')}
          </Badge>
          {event.visibility === 'dm_only' && (
            <Badge variant="outline" className="text-[10px] gap-0.5">
              <EyeOff className="h-3 w-3" /> DM only
            </Badge>
          )}
          {event.originatedVia === 'dm_ai_narrate' && (
            <Badge variant="outline" className="text-[10px] text-muted-foreground border-dashed">
              via DM AI
            </Badge>
          )}
        </div>

        <SummaryWithRefs
          summary={event.summary}
          refs={event.refs ?? []}
          hints={hints}
          onOpenEntity={openEntity}
        />

        {extraRefs.length > 0 && (
          <div className="flex flex-wrap gap-1 pt-1">
            {extraRefs.map((r, i) => (
              <EntityChip
                key={`${r.entityType}-${r.entityId ?? i}-${i}`}
                refEntry={r}
                hints={hints}
                onOpen={openEntity}
              />
            ))}
          </div>
        )}

        <p className="text-[11px] text-muted-foreground">{timeStr}</p>
      </div>

      {isDM && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" aria-label="Event actions">
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuItem
              onClick={() =>
                patchMut.mutate({
                  visibility: event.visibility === 'public' ? 'dm_only' : 'public',
                })
              }
            >
              {event.visibility === 'public' ? (
                <>
                  <EyeOff className="h-4 w-4 mr-2" /> Hide from players
                </>
              ) : (
                <>
                  <Eye className="h-4 w-4 mr-2" /> Show to players
                </>
              )}
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                setEditText(event.summary);
                setEditOpen(true);
              }}
            >
              Edit summary
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setCatOpen(true)}>Change category</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-destructive focus:text-destructive"
              onClick={() => {
                if (typeof window !== 'undefined' && window.confirm('Delete this timeline event?')) {
                  delMut.mutate();
                }
              }}
            >
              Delete event
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit summary</DialogTitle>
          </DialogHeader>
          <textarea
            value={editText}
            onChange={(e) => setEditText(e.target.value)}
            rows={5}
            className={cn(
              'flex min-h-[120px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 resize-y'
            )}
          />
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setEditOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                const t = editText.trim();
                if (t) patchMut.mutate({ summary: t }, { onSuccess: () => setEditOpen(false) });
              }}
              disabled={!editText.trim() || patchMut.isPending}
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={catOpen} onOpenChange={setCatOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Change category</DialogTitle>
          </DialogHeader>
          <div className="grid gap-2">
            {(['combat', 'adventuring', 'interaction'] as const).map((c) => (
              <Button
                key={c}
                variant={event.category === c ? 'default' : 'outline'}
                className="justify-start"
                onClick={() =>
                  patchMut.mutate(
                    { category: c },
                    {
                      onSuccess: () => setCatOpen(false),
                    }
                  )
                }
              >
                {c}
              </Button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
