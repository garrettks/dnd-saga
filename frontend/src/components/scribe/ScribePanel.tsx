'use client';

import { useState, useRef, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Send } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { scribe } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { toast } from '@/hooks/use-toast';
import { ClarificationDrawer } from './ClarificationDrawer';
import { DmQueryMode } from './DmQueryMode';

// ---- Types ------------------------------------------------------------------

interface ScribeEntry {
  entryId: string;
  text: string;
  status: string;
  createdAt?: string;
  question?: string;
}

// ---- Status badge -----------------------------------------------------------

function StatusBadge({ status }: { status: string }) {
  const variants: Record<string, { label: string; className: string }> = {
    processing: { label: 'Processing', className: 'bg-blue-900/50 text-blue-300 border-blue-800' },
    resolved: { label: 'Resolved', className: 'bg-green-900/50 text-green-300 border-green-800' },
    ambiguous: { label: 'Needs Clarification', className: 'bg-amber-900/50 text-amber-300 border-amber-800' },
  };
  const config = variants[status] ?? { label: status, className: 'bg-muted text-muted-foreground border-border' };

  return (
    <span className={['inline-flex items-center text-[10px] px-1.5 py-0.5 rounded border font-medium', config.className].join(' ')}>
      {config.label}
    </span>
  );
}

// ---- History tab ------------------------------------------------------------

interface HistoryTabProps {
  campaignId: string;
  sessionId: string;
  isKeeper: boolean;
}

function HistoryTab({ campaignId, sessionId, isKeeper }: HistoryTabProps) {
  const queryClient = useQueryClient();
  const bottomRef = useRef<HTMLDivElement>(null);
  const [input, setInput] = useState('');

  const { data: entries, isLoading, isError } = useQuery<ScribeEntry[]>({
    queryKey: queryKeys.scribe.session(campaignId, sessionId),
    queryFn: () => scribe.listForSession(campaignId, sessionId) as Promise<ScribeEntry[]>,
    enabled: !!campaignId && !!sessionId,
    refetchInterval: 15_000,
  });

  const submitMutation = useMutation({
    mutationFn: (text: string) => scribe.submit(campaignId, sessionId, text),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.scribe.session(campaignId, sessionId),
      });
      setInput('');
    },
    onError: () => {
      toast({ title: 'Failed to submit entry', variant: 'destructive' });
    },
  });

  // Auto-scroll to bottom when new entries arrive
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [entries?.length]);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!input.trim()) return;
    submitMutation.mutate(input.trim());
  }

  function formatTime(iso?: string): string {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  }

  return (
    <div className="flex flex-col h-full">
      {/* Entry list */}
      <div className="flex-1 overflow-y-auto space-y-2 p-4">
        {isLoading && (
          <div className="space-y-3">
            {[0, 1, 2].map((n) => (
              <Skeleton key={n} className="h-16 w-full" />
            ))}
          </div>
        )}

        {isError && (
          <p className="text-sm text-destructive text-center py-4">Failed to load entries.</p>
        )}

        {!isLoading && !isError && (!entries || entries.length === 0) && (
          <p className="text-sm text-muted-foreground text-center py-6">No entries yet.</p>
        )}

        {!isLoading && entries?.map((entry) => (
          <div key={entry.entryId} className="flex flex-col gap-1">
            {entry.createdAt && (
              <p className="text-[10px] text-muted-foreground px-1">{formatTime(entry.createdAt)}</p>
            )}
            <div className="rounded-lg bg-muted/50 border border-border px-3 py-2.5">
              <p className="text-sm text-foreground leading-relaxed">{entry.text}</p>
            </div>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>

      {/* Input (keeper only) */}
      {isKeeper && (
        <form
          onSubmit={handleSubmit}
          className="shrink-0 border-t border-border p-4 flex items-end gap-2"
        >
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="What happened in the session?"
            disabled={submitMutation.isPending}
            className={[
              'flex-1 resize-none rounded-lg border border-border bg-muted/30',
              'px-3 py-2 text-sm text-foreground leading-relaxed',
              'placeholder:text-muted-foreground',
              'focus:outline-none focus:ring-2 focus:ring-ring',
              'min-h-[72px] max-h-[160px]',
            ].join(' ')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                if (input.trim()) submitMutation.mutate(input.trim());
              }
            }}
          />
          <Button
            type="submit"
            size="icon"
            disabled={submitMutation.isPending || !input.trim()}
            className="h-10 w-10 shrink-0"
          >
            <Send className="h-4 w-4" />
            <span className="sr-only">Submit</span>
          </Button>
        </form>
      )}
    </div>
  );
}

// ---- Mine tab ---------------------------------------------------------------

interface MineTabProps {
  campaignId: string;
}

function MineTab({ campaignId }: MineTabProps) {
  const [clarifyEntry, setClarifyEntry] = useState<ScribeEntry | null>(null);

  const { data: entries, isLoading, isError } = useQuery<ScribeEntry[]>({
    queryKey: queryKeys.scribe.mine(campaignId),
    queryFn: () => scribe.mine(campaignId) as Promise<ScribeEntry[]>,
    enabled: !!campaignId,
  });

  return (
    <div className="p-4 space-y-3">
      {isLoading && (
        <div className="space-y-3">
          {[0, 1, 2].map((n) => (
            <Skeleton key={n} className="h-20 w-full" />
          ))}
        </div>
      )}

      {isError && (
        <p className="text-sm text-destructive text-center py-4">Failed to load your entries.</p>
      )}

      {!isLoading && !isError && (!entries || entries.length === 0) && (
        <p className="text-sm text-muted-foreground text-center py-6">No entries submitted yet.</p>
      )}

      {!isLoading && entries?.map((entry) => (
        <div key={entry.entryId} className="rounded-lg border border-border bg-card px-3 py-3 space-y-2">
          <div className="flex items-start justify-between gap-2">
            <p className="text-sm text-foreground leading-relaxed flex-1">{entry.text}</p>
            <StatusBadge status={entry.status} />
          </div>

          {entry.status === 'ambiguous' && (
            <div className="space-y-2">
              {entry.question && (
                <p className="text-xs text-amber-300 bg-amber-950/30 border border-amber-800/50 rounded px-2 py-1.5">
                  {entry.question}
                </p>
              )}
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => setClarifyEntry(entry)}
              >
                Respond
              </Button>
            </div>
          )}
        </div>
      ))}

      {clarifyEntry && (
        <ClarificationDrawer
          open={clarifyEntry !== null}
          onClose={() => setClarifyEntry(null)}
          campaignId={campaignId}
          entryId={clarifyEntry.entryId}
          originalText={clarifyEntry.text}
          question={clarifyEntry.question ?? 'No question provided.'}
        />
      )}
    </div>
  );
}

// ---- ScribePanel ------------------------------------------------------------

interface ScribePanelProps {
  campaignId: string;
  isDm?: boolean;
}

export function ScribePanel({ campaignId, isDm }: ScribePanelProps) {
  const activeSessionId = useDndStore((s) => s.activeSessionId);
  const currentUser = useDndStore((s) => s.currentUser);
  const scribeKeeperUserId = useDndStore((s) => s.scribeKeeperUserId);

  if (!activeSessionId) {
    return (
      <div className="flex items-center justify-center p-8">
        <p className="text-sm text-muted-foreground">No active session.</p>
      </div>
    );
  }

  const isKeeper = !!(currentUser && scribeKeeperUserId && currentUser.userId === scribeKeeperUserId);

  return (
    <div className="flex flex-col h-full">
      <Tabs defaultValue="history" className="flex flex-col flex-1">
        <TabsList className="w-full rounded-none border-b border-border bg-card shrink-0 h-auto p-0 justify-start">
          <TabsTrigger
            value="history"
            className="capitalize shrink-0 rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-4 py-2.5 text-sm"
          >
            History
          </TabsTrigger>
          <TabsTrigger
            value="mine"
            className="capitalize shrink-0 rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-4 py-2.5 text-sm"
          >
            My Entries
          </TabsTrigger>
          {isDm && (
            <TabsTrigger
              value="query"
              className="capitalize shrink-0 rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-4 py-2.5 text-sm"
            >
              Query
            </TabsTrigger>
          )}
        </TabsList>

        <TabsContent value="history" className="mt-0 flex-1 flex flex-col overflow-hidden">
          <HistoryTab
            campaignId={campaignId}
            sessionId={activeSessionId}
            isKeeper={isKeeper}
          />
        </TabsContent>

        <TabsContent value="mine" className="mt-0 flex-1 overflow-y-auto">
          <MineTab campaignId={campaignId} />
        </TabsContent>

        {isDm && (
          <TabsContent value="query" className="mt-0 flex-1 flex flex-col overflow-hidden">
            <DmQueryMode campaignId={campaignId} />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}
