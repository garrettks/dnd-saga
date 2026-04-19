'use client';

import { useMemo, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { sessions, timeline, interactionScenes } from '@/lib/api';
import type { TimelineListRow } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { TimelineEvent } from './TimelineEvent';
import { EntityDrawer } from './EntityDrawer';
import type { EntityOpenTarget } from './EntityChip';
import { Search, ChevronDown, ChevronRight, Filter, X } from 'lucide-react';
import { cn } from '@/lib/utils';

const PAGE = 50;

type CategoryFilter = 'all' | 'combat' | 'adventuring' | 'interaction';

type RowOrScene =
  | { kind: 'event'; event: TimelineListRow }
  | { kind: 'scene'; sceneId: string; events: TimelineListRow[] };

function formatSessionDate(dateStr: string): string {
  try {
    return new Date(dateStr).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  } catch {
    return dateStr;
  }
}

function groupIntoRows(eventsNewestFirst: TimelineListRow[]): RowOrScene[] {
  const seenScene = new Set<string>();
  const out: RowOrScene[] = [];
  for (const e of eventsNewestFirst) {
    if (e.sceneId && e.category === 'interaction') {
      if (seenScene.has(e.sceneId)) continue;
      seenScene.add(e.sceneId);
      const evs = eventsNewestFirst.filter(
        (x) => x.sceneId === e.sceneId && x.category === 'interaction'
      );
      evs.sort((a, b) => new Date(a.occurredAt).getTime() - new Date(b.occurredAt).getTime());
      out.push({ kind: 'scene', sceneId: e.sceneId, events: evs });
    } else {
      out.push({ kind: 'event', event: e });
    }
  }
  return out;
}

function partitionBySession(events: TimelineListRow[]): Map<string | null, TimelineListRow[]> {
  const m = new Map<string | null, TimelineListRow[]>();
  for (const e of events) {
    const k = e.sessionId ?? null;
    const arr = m.get(k) ?? [];
    arr.push(e);
    m.set(k, arr);
  }
  for (const arr of m.values()) {
    arr.sort((a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime());
  }
  return m;
}

interface SceneBlockProps {
  sceneId: string;
  events: TimelineListRow[];
  campaignId: string;
  isDM: boolean;
  sceneName: string;
  onOpenEntity: (t: EntityOpenTarget) => void;
}

function SceneBlock({ sceneId, events, campaignId, isDM, sceneName, onOpenEntity }: SceneBlockProps) {
  const [open, setOpen] = useState(true);
  return (
    <div className="border border-violet-500/30 rounded-lg overflow-hidden bg-violet-500/[0.03]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-2 px-3 py-2.5 text-left hover:bg-violet-500/10 transition-colors"
      >
        <span className="text-muted-foreground shrink-0">
          {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium truncate">{sceneName}</p>
          <p className="text-[11px] text-muted-foreground">Interaction scene · {events.length} events</p>
        </div>
        <Badge variant="outline" className="text-[10px] shrink-0">
          {sceneId.slice(0, 8)}…
        </Badge>
      </button>
      {open && (
        <div className="border-t border-violet-500/20 px-2 pb-1">
          {events.map((ev) => (
            <TimelineEvent
              key={ev.eventId}
              event={ev}
              campaignId={campaignId}
              isDM={isDM}
              onOpenEntity={onOpenEntity}
            />
          ))}
        </div>
      )}
    </div>
  );
}

interface Props {
  campaignId: string;
  isDM: boolean;
}

export function TimelineView({ campaignId, isDM }: Props) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [entityFilter, setEntityFilter] = useState<{ type: string; id: string; label: string } | null>(null);
  const [entityPickerOpen, setEntityPickerOpen] = useState(false);
  const [drawerTarget, setDrawerTarget] = useState<EntityOpenTarget | null>(null);

  const [expandedSessions, setExpandedSessions] = useState<Set<string>>(new Set());

  const { data: sessionList, isLoading: sessionsLoading } = useQuery({
    queryKey: queryKeys.sessions.list(campaignId),
    queryFn: () => sessions.list(campaignId),
  });

  const { data: sceneRows } = useQuery({
    queryKey: queryKeys.interactionScenes.list(campaignId),
    queryFn: () => interactionScenes.list(campaignId),
  });

  const activeSession = sessionList?.find((s) => s.status === 'active');

  const {
    data: pages,
    isLoading: timelineLoading,
    isError,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    queryKey: [
      ...queryKeys.timeline.list(campaignId),
      category,
      entityFilter?.type,
      entityFilter?.id,
    ],
    queryFn: ({ pageParam }) =>
      timeline.list(campaignId, {
        cursor: pageParam,
        limit: PAGE,
        category: category === 'all' ? undefined : category,
        entityType: entityFilter?.type,
        entityId: entityFilter?.id,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => {
      if (!lastPage.length || lastPage.length < PAGE) return undefined;
      return lastPage[lastPage.length - 1].occurredAt;
    },
  });

  const flatEvents = useMemo(() => pages?.pages.flat() ?? [], [pages]);

  const searchLower = search.trim().toLowerCase();
  const filteredByText = useMemo(() => {
    if (!searchLower) return flatEvents;
    return flatEvents.filter((e) => e.summary.toLowerCase().includes(searchLower));
  }, [flatEvents, searchLower]);

  const entityChoices = useMemo(() => {
    const map = new Map<string, { type: string; id: string; label: string }>();
    for (const e of flatEvents) {
      for (const r of e.refs ?? []) {
        if (r.entityId && r.entityType) {
          const key = `${r.entityType}:${r.entityId}`;
          if (!map.has(key)) {
            map.set(key, {
              type: r.entityType,
              id: r.entityId,
              label: r.label?.trim() || `${r.entityType} ${r.entityId.slice(0, 8)}`,
            });
          }
        }
      }
    }
    return [...map.values()].sort((a, b) => a.label.localeCompare(b.label));
  }, [flatEvents]);

  const bySession = useMemo(() => partitionBySession(filteredByText), [filteredByText]);

  const sessionOrder = useMemo(() => {
    const ids = new Set(bySession.keys());
    const sortedSessions = [...(sessionList ?? [])].sort(
      (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
    );
    const ordered: Array<string | null> = [];
    for (const s of sortedSessions) {
      if (ids.has(s.sessionId) && (bySession.get(s.sessionId)?.length ?? 0) > 0) {
        ordered.push(s.sessionId);
      }
    }
    for (const id of ids) {
      if (id != null && !ordered.includes(id) && (bySession.get(id)?.length ?? 0) > 0) {
        ordered.push(id);
      }
    }
    if (ids.has(null) && (bySession.get(null)?.length ?? 0) > 0) {
      ordered.push(null);
    }
    return ordered;
  }, [sessionList, bySession]);

  function isSessionExpanded(sessionId: string | null): boolean {
    const id = sessionId ?? '__null__';
    if (!expandedSessions.has('__init__') && activeSession && sessionId === activeSession.sessionId) {
      return true;
    }
    return expandedSessions.has(id);
  }

  function toggleSessionKey(sessionId: string | null) {
    const id = sessionId ?? '__null__';
    setExpandedSessions((prev) => {
      const next = new Set(prev);
      next.add('__init__');
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function sceneTitle(sceneId: string, events: TimelineListRow[]): string {
    const row = sceneRows?.find((s) => s.sceneId === sceneId);
    if (row?.name) return row.name;
    const started = events.find((e) => e.eventType === 'scene_started');
    const d = started?.eventData as { name?: string } | undefined;
    if (d?.name) return d.name;
    const lab = events.flatMap((e) => e.refs ?? []).find((r) => r.entityType === 'scene' && r.label)?.label;
    return lab ?? 'Interaction scene';
  }

  if (sessionsLoading || timelineLoading) {
    return (
      <div className="space-y-3 p-1">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (isError) {
    return <p className="text-destructive text-sm">Failed to load timeline.</p>;
  }

  return (
    <div className="space-y-4">
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
        <Input
          placeholder="Search summary…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="pl-9"
        />
      </div>

      <div className="flex flex-wrap gap-2 items-center">
        {(['all', 'combat', 'adventuring', 'interaction'] as const).map((c) => (
          <button key={c} type="button" onClick={() => setCategory(c)} className="shrink-0">
            <Badge
              variant={category === c ? 'default' : 'outline'}
              className="cursor-pointer select-none capitalize"
            >
              {c === 'all' ? 'All' : c}
            </Badge>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setEntityPickerOpen(true)}>
          <Filter className="h-3.5 w-3.5" />
          {entityFilter ? `Filter: ${entityFilter.label}` : 'Filter by entity'}
        </Button>
        {entityFilter && (
          <Button variant="ghost" size="sm" className="h-8 px-2" onClick={() => setEntityFilter(null)} aria-label="Clear entity filter">
            <X className="h-4 w-4" />
          </Button>
        )}
      </div>

      <CommandDialog open={entityPickerOpen} onOpenChange={setEntityPickerOpen}>
        <CommandInput placeholder="Search entities from timeline…" />
        <CommandList>
          <CommandEmpty>No entities in loaded timeline yet.</CommandEmpty>
          <CommandGroup heading="Entities referenced">
            {entityChoices.map((ch) => (
              <CommandItem
                key={`${ch.type}:${ch.id}`}
                value={`${ch.label} ${ch.type}`}
                onSelect={() => {
                  setEntityFilter(ch);
                  setEntityPickerOpen(false);
                }}
              >
                <span className="truncate">{ch.label}</span>
                <span className="ml-2 text-[10px] text-muted-foreground uppercase">{ch.type.replace(/_/g, ' ')}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </CommandDialog>

      <div className="space-y-3">
        {sessionOrder.map((sessionId) => {
          const evs = bySession.get(sessionId);
          if (!evs?.length) return null;

          const sessionMeta = sessionId
            ? sessionList?.find((s) => s.sessionId === sessionId)
            : null;
          const label = sessionId
            ? sessionMeta?.name ?? `Session ${sessionId.slice(0, 8)}`
            : 'Outside sessions';
          const isActive = sessionMeta?.status === 'active';
          const expanded = isSessionExpanded(sessionId);
          const rows = groupIntoRows(evs);

          return (
            <div key={sessionId ?? 'null'} className="border border-border rounded-lg overflow-hidden">
              <button
                type="button"
                onClick={() => toggleSessionKey(sessionId)}
                className="w-full flex items-center gap-3 p-4 bg-card hover:bg-card/80 transition-colors text-left"
              >
                <span className="shrink-0 text-muted-foreground">
                  {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                </span>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium text-sm truncate">{label}</span>
                    {isActive && <Badge className="text-xs">Live</Badge>}
                  </div>
                  {sessionMeta && (
                    <p className="text-xs text-muted-foreground mt-0.5">{formatSessionDate(sessionMeta.startedAt)}</p>
                  )}
                  {!sessionMeta && sessionId == null && (
                    <p className="text-xs text-muted-foreground mt-0.5">Events not tied to a session</p>
                  )}
                </div>
              </button>

              {expanded && (
                <div className="border-t border-border bg-background/50 px-3 py-2 space-y-2">
                  {rows.length === 0 && (
                    <p className="text-sm text-muted-foreground py-2">No events match.</p>
                  )}
                  {rows.map((row, idx) =>
                    row.kind === 'scene' ? (
                      <SceneBlock
                        key={`scene-${row.sceneId}`}
                        sceneId={row.sceneId}
                        events={row.events}
                        campaignId={campaignId}
                        isDM={isDM}
                        sceneName={sceneTitle(row.sceneId, row.events)}
                        onOpenEntity={setDrawerTarget}
                      />
                    ) : (
                      <div
                        key={row.event.eventId}
                        className={cn(idx > 0 && 'border-t border-border/40')}
                      >
                        <TimelineEvent
                          event={row.event}
                          campaignId={campaignId}
                          isDM={isDM}
                          onOpenEntity={setDrawerTarget}
                        />
                      </div>
                    )
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {filteredByText.length === 0 && !timelineLoading && (
        <p className="text-sm text-muted-foreground py-4">No timeline events yet.</p>
      )}

      {hasNextPage && (
        <div className="flex justify-center pt-2">
          <Button variant="secondary" size="sm" onClick={() => fetchNextPage()} disabled={isFetchingNextPage}>
            {isFetchingNextPage ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )}

      <EntityDrawer
        campaignId={campaignId}
        root={drawerTarget}
        open={!!drawerTarget}
        onClose={() => setDrawerTarget(null)}
        isDM={isDM}
      />
    </div>
  );
}
