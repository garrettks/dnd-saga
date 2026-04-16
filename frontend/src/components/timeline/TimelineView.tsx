'use client';

import { useState } from 'react';
import { useQuery as useRQQuery } from '@tanstack/react-query';
import { sessions } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import type { Session } from '@/lib/api';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { TimelineEntryRow } from './TimelineEntryRow';
import { Search, ChevronDown, ChevronRight } from 'lucide-react';

type FilterType =
  | 'all'
  | 'story'
  | 'npcs'
  | 'locations'
  | 'quests'
  | 'factions'
  | 'inventory'
  | 'combat';

const FILTER_OPTIONS: { label: string; value: FilterType }[] = [
  { label: 'All', value: 'all' },
  { label: 'Story', value: 'story' },
  { label: 'NPCs', value: 'npcs' },
  { label: 'Locations', value: 'locations' },
  { label: 'Quests', value: 'quests' },
  { label: 'Factions', value: 'factions' },
  { label: 'Inventory', value: 'inventory' },
  { label: 'Combat', value: 'combat' },
];

const FILTER_TYPE_MAP: Record<FilterType, string[]> = {
  all: [],
  story: ['story_event'],
  npcs: ['npc_introduced', 'npc_updated'],
  locations: ['location_updated'],
  quests: ['quest_added', 'quest_updated'],
  factions: ['faction_updated'],
  inventory: ['inventory_change', 'currency_change'],
  combat: ['combat_highlight'],
};

function entryMatchesFilter(entry: Record<string, unknown>, filter: FilterType): boolean {
  if (filter === 'all') return true;
  const allowed = FILTER_TYPE_MAP[filter];
  return allowed.includes(String(entry.type ?? ''));
}

function entryMatchesSearch(entry: Record<string, unknown>, search: string): boolean {
  if (!search.trim()) return true;
  const lower = search.toLowerCase();
  const text = String(entry.text ?? entry.description ?? entry.type ?? '').toLowerCase();
  return text.includes(lower);
}

function formatDate(dateStr: string): string {
  try {
    return new Date(dateStr).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  } catch {
    return dateStr;
  }
}

interface SessionGroupProps {
  session: Session;
  campaignId: string;
  isDM: boolean;
  isExpanded: boolean;
  onToggle: () => void;
  filter: FilterType;
  search: string;
}

function SessionGroup({
  session,
  campaignId,
  isDM,
  isExpanded,
  onToggle,
  filter,
  search,
}: SessionGroupProps) {
  const isActive = session.status === 'active';

  const { data: events, isLoading: eventsLoading } = useRQQuery({
    queryKey: queryKeys.sessions.events(campaignId, session.sessionId),
    queryFn: () => sessions.events(campaignId, session.sessionId),
    enabled: isExpanded,
  });

  const { data: sessionDetail } = useRQQuery({
    queryKey: queryKeys.sessions.detail(campaignId, session.sessionId),
    queryFn: () => sessions.get(campaignId, session.sessionId),
    enabled: isExpanded,
  });

  const filtered = (events ?? [])
    .map((e) => e as Record<string, unknown>)
    .filter((e) => entryMatchesFilter(e, filter) && entryMatchesSearch(e, search));

  return (
    <div className="border border-border rounded-lg overflow-hidden">
      <button
        onClick={onToggle}
        className="w-full flex items-center gap-3 p-4 bg-card hover:bg-card/80 transition-colors text-left"
      >
        <span className="shrink-0 text-muted-foreground">
          {isExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-medium text-sm truncate">
              {session.name ?? `Session ${session.sessionId.slice(0, 8)}`}
            </span>
            {isActive && (
              <Badge variant="default" className="text-xs">Live</Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground mt-0.5">
            {formatDate(session.startedAt)}
          </p>
        </div>
      </button>

      {isExpanded && (
        <div className="border-t border-border bg-background/50">
          {sessionDetail?.summary && (
            <div className="px-4 py-3 border-b border-border/50">
              <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Summary</p>
              <p className="text-sm text-foreground/80">{sessionDetail.summary}</p>
            </div>
          )}
          <div className="px-4">
            {eventsLoading && (
              <div className="py-4 space-y-3">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-3/4" />
              </div>
            )}
            {!eventsLoading && filtered.length === 0 && (
              <p className="text-sm text-muted-foreground py-4">No entries match this filter.</p>
            )}
            {!eventsLoading && filtered.map((entry, i) => (
              <TimelineEntryRow
                key={String(entry.eventId ?? entry.id ?? i)}
                entry={entry}
                campaignId={campaignId}
                isDM={isDM}
              />
            ))}
          </div>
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
  const [filter, setFilter] = useState<FilterType>('all');
  const [expandedSessions, setExpandedSessions] = useState<Set<string>>(new Set());

  const { data: sessionList, isLoading, isError } = useRQQuery({
    queryKey: queryKeys.sessions.list(campaignId),
    queryFn: () => sessions.list(campaignId),
  });

  // Initialize expansion for active session after first load
  const activeSession = sessionList?.find((s) => s.status === 'active');

  // Use a lazy init approach: expand active session once we have data
  const effectiveExpanded = new Set(expandedSessions);
  if (activeSession && !expandedSessions.has('__initialized__')) {
    effectiveExpanded.add(activeSession.sessionId);
  }

  function toggleSession(sessionId: string) {
    setExpandedSessions((prev) => {
      const next = new Set(prev);
      next.add('__initialized__');
      if (next.has(sessionId)) {
        next.delete(sessionId);
      } else {
        next.add(sessionId);
      }
      return next;
    });
  }

  function isExpanded(sessionId: string): boolean {
    if (!expandedSessions.has('__initialized__') && activeSession?.sessionId === sessionId) {
      return true;
    }
    return expandedSessions.has(sessionId);
  }

  if (isLoading) {
    return (
      <div className="space-y-3 p-4">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (isError) {
    return <p className="text-destructive text-sm p-4">Failed to load sessions.</p>;
  }

  const sorted = [...(sessionList ?? [])].sort(
    (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
  );

  return (
    <div className="space-y-4">
      {/* Search */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
        <Input
          placeholder="Search timeline..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="pl-9"
        />
      </div>

      {/* Filter chips */}
      <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-none">
        {FILTER_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            onClick={() => setFilter(opt.value)}
            className="shrink-0"
          >
            <Badge
              variant={filter === opt.value ? 'default' : 'outline'}
              className="cursor-pointer select-none"
            >
              {opt.label}
            </Badge>
          </button>
        ))}
      </div>

      {/* Session groups */}
      <div className="space-y-3">
        {sorted.length === 0 && (
          <p className="text-sm text-muted-foreground">No sessions yet.</p>
        )}
        {sorted.map((session) => (
          <SessionGroup
            key={session.sessionId}
            session={session}
            campaignId={campaignId}
            isDM={isDM}
            isExpanded={isExpanded(session.sessionId)}
            onToggle={() => toggleSession(session.sessionId)}
            filter={filter}
            search={search}
          />
        ))}
      </div>
    </div>
  );
}
