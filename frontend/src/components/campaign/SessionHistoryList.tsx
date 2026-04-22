'use client';

import { useState } from 'react';
import Link from 'next/link';
import { AnimatePresence } from 'framer-motion';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { SessionSummaryPanel } from '@/components/sessions/SessionSummaryPanel';
import type { Session } from '@/lib/api';

interface Props {
  campaignId: string;
  sessions: Session[];
  isLoading: boolean;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    month: 'long',
    day: '2-digit',
    year: 'numeric',
  });
}

function sortSessions(sessions: Session[]): Session[] {
  return [...sessions].sort((a, b) => {
    if (a.status === 'active' && b.status !== 'active') return -1;
    if (b.status === 'active' && a.status !== 'active') return 1;
    return new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime();
  });
}

interface SessionCardProps {
  session: Session;
  index: number;
  total: number;
  campaignId: string;
}

function SessionCard({ session, index, total, campaignId }: SessionCardProps) {
  const [expanded, setExpanded] = useState(false);
  const canExpand = session.status === 'ended' && session.summaryAvailable;
  const isActive = session.status === 'active';

  const href = isActive
    ? `/campaigns/${campaignId}/gameplay`
    : `/campaigns/${campaignId}/gameplay?sessionId=${session.sessionId}&readOnly=true`;

  return (
    <Card className="p-4">
      <div className="flex items-start justify-between gap-2">
        <Link href={href} className="flex-1 min-w-0 group">
          <p className="text-sm font-medium text-foreground truncate group-hover:text-primary transition-colors">
            {session.name ?? `Session ${total - index}`}
          </p>
          <p className="text-xs text-muted-foreground mt-0.5">
            {formatDate(session.startedAt)}
          </p>
        </Link>
        <div className="flex items-center gap-1.5 shrink-0">
          {session.summaryAvailable && (
            <Badge
              variant="outline"
              className="text-xs border-amber-500 text-amber-400"
            >
              Summary
            </Badge>
          )}
          {isActive ? (
            <Badge variant="destructive" className="text-xs">
              Active
            </Badge>
          ) : (
            <Badge variant="secondary" className="text-xs">
              Ended
            </Badge>
          )}
          {canExpand && (
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6 shrink-0"
              onClick={() => setExpanded((prev) => !prev)}
              aria-label={expanded ? 'Collapse summary' : 'Expand summary'}
            >
              {expanded ? (
                <ChevronUp className="h-4 w-4 text-muted-foreground" />
              ) : (
                <ChevronDown className="h-4 w-4 text-muted-foreground" />
              )}
            </Button>
          )}
        </div>
      </div>

      <AnimatePresence initial={false}>
        {expanded && canExpand && (
          <SessionSummaryPanel
            campaignId={campaignId}
            sessionId={session.sessionId}
          />
        )}
      </AnimatePresence>
    </Card>
  );
}

export function SessionHistoryList({ campaignId, sessions, isLoading }: Props) {
  if (isLoading) {
    return (
      <div className="px-4 py-4 space-y-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-16 w-full rounded-lg" />
        ))}
      </div>
    );
  }

  if (sessions.length === 0) {
    return (
      <div className="px-4 py-10 flex flex-col items-center justify-center text-center">
        <p className="text-muted-foreground text-sm">
          No sessions yet. Start your first adventure!
        </p>
      </div>
    );
  }

  const sorted = sortSessions(sessions);

  return (
    <div className="px-4 py-4 space-y-3">
      <h2 className="text-xs font-semibold uppercase tracking-widest text-muted-foreground mb-2">
        Session History
      </h2>
      {sorted.map((session, index) => (
        <SessionCard
          key={session.sessionId}
          session={session}
          index={index}
          total={sorted.length}
          campaignId={campaignId}
        />
      ))}
    </div>
  );
}
