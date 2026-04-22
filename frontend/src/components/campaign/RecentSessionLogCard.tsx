'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { timeline } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { ScrollText } from 'lucide-react';

interface Props {
  campaignId: string;
  sessionId: string | null;
}

export function RecentSessionLogCard({ campaignId, sessionId }: Props) {
  const { data: events = [], isLoading } = useQuery({
    queryKey: [...queryKeys.timeline.list(campaignId), 'session-strip', sessionId ?? 'none'],
    queryFn: () => timeline.list(campaignId, { sessionId: sessionId!, limit: 15 }),
    enabled: !!sessionId,
  });

  if (!sessionId) return null;

  return (
    <div className="rounded-lg border border-border bg-card p-4 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-muted-foreground">
          <ScrollText className="h-4 w-4 shrink-0" />
          <p className="text-xs font-medium uppercase tracking-wide">Session log</p>
        </div>
        <Link
          href={`/campaigns/${campaignId}/timeline`}
          className="text-xs font-medium text-primary hover:text-primary/90 shrink-0"
        >
          Full timeline
        </Link>
      </div>
      {isLoading ? (
        <p className="text-xs text-muted-foreground">Loading…</p>
      ) : events.length === 0 ? (
        <p className="text-xs text-muted-foreground italic">No events this session yet.</p>
      ) : (
        <ul className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
          {events.map((ev) => (
            <li
              key={ev.eventId}
              className="text-xs text-foreground/90 leading-snug border-b border-border/35 pb-1.5 last:border-0 last:pb-0"
            >
              {ev.summary}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
