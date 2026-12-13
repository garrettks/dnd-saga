'use client';

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Check, Loader2, Sparkles, X } from 'lucide-react';
import { playerAi, type NdjsonEvent, type PlayerChronicleProposal } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Button } from '@/components/ui/button';
import { MarkdownMessage } from '@/components/ui/MarkdownMessage';
import { cn } from '@/lib/utils';

type ProposalStatus =
  | { kind: 'pending' }
  | { kind: 'applying' }
  | { kind: 'applied'; eventId: string }
  | { kind: 'error'; message: string }
  | { kind: 'dismissed' };

interface TrackedProposal extends Omit<PlayerChronicleProposal, 'status'> {
  status: ProposalStatus;
}

interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
  proposals?: TrackedProposal[];
}

interface Props {
  campaignId: string;
  className?: string;
}

function ChronicleProposalCard({
  proposal,
  onLog,
  onDismiss,
}: {
  proposal: TrackedProposal;
  onLog: () => void;
  onDismiss: () => void;
}) {
  const { status } = proposal;

  const tone =
    status.kind === 'applied'
      ? 'border-emerald-500/30 bg-emerald-500/10'
      : status.kind === 'error'
        ? 'border-amber-500/30 bg-amber-500/10'
        : status.kind === 'dismissed'
          ? 'border-border bg-muted/20 opacity-60'
          : 'border-emerald-500/40 bg-emerald-500/5';

  return (
    <div className={cn('rounded-lg border px-3 py-2', tone)}>
      <div className="flex items-start gap-2">
        <BookOpen className="h-3.5 w-3.5 shrink-0 text-emerald-400 mt-0.5" />
        <div className="min-w-0 flex-1">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-emerald-400 mb-0.5">
            Chronicle entry
          </p>
          <p className="text-xs text-foreground/90 leading-snug">{proposal.summary}</p>
          <span className="inline-flex mt-1.5 rounded px-1.5 py-0.5 text-[10px] font-medium bg-blue-500/15 text-blue-400">
            {proposal.category}
          </span>
        </div>
      </div>

      {status.kind === 'pending' && (
        <div className="flex items-center gap-1.5 mt-2">
          <Button size="sm" className="h-7 gap-1 px-2 text-xs" onClick={onLog}>
            <Check className="h-3 w-3" />
            Log to timeline
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 gap-1 px-2 text-xs text-muted-foreground"
            onClick={onDismiss}
          >
            <X className="h-3 w-3" />
            Dismiss
          </Button>
        </div>
      )}
      {status.kind === 'applying' && (
        <div className="flex items-center gap-1.5 mt-2 text-xs text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" />
          Logging…
        </div>
      )}
      {status.kind === 'applied' && (
        <p className="text-xs text-emerald-400 mt-1.5">✓ Logged to shared timeline</p>
      )}
      {status.kind === 'error' && (
        <p className="text-xs text-amber-400 mt-1.5">Couldn&apos;t log: {status.message}</p>
      )}
      {status.kind === 'dismissed' && (
        <p className="text-xs text-muted-foreground mt-1.5 italic">Dismissed</p>
      )}
    </div>
  );
}

export function PlayerAiChatPanel({ campaignId, className }: Props) {
  const qc = useQueryClient();
  const [history, setHistory] = useState<ChatTurn[]>([]);
  const [stream, setStream] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [streamingProposals, setStreamingProposals] = useState<TrackedProposal[]>([]);
  const [input, setInput] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);

  useEffect(() => {
    if (!stickRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    const id = requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(id);
  }, [history, stream, statusMsg, streamingProposals]);

  const updateProposalStatus = (proposalId: string, status: ProposalStatus) => {
    setStreamingProposals((prev) =>
      prev.map((p) => (p.id === proposalId ? { ...p, status } : p))
    );
    setHistory((prev) =>
      prev.map((turn) =>
        turn.proposals?.some((p) => p.id === proposalId)
          ? {
              ...turn,
              proposals: turn.proposals.map((p) =>
                p.id === proposalId ? { ...p, status } : p
              ),
            }
          : turn
      )
    );
  };

  const logProposal = async (proposal: TrackedProposal) => {
    updateProposalStatus(proposal.id, { kind: 'applying' });
    try {
      const event = await playerAi.logTimelineEntry(campaignId, {
        summary: proposal.summary,
        category: proposal.category,
      });
      updateProposalStatus(proposal.id, { kind: 'applied', eventId: event.eventId });
      qc.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
    } catch (err) {
      updateProposalStatus(proposal.id, {
        kind: 'error',
        message: err instanceof Error ? err.message : 'Failed to log',
      });
    }
  };

  const chatMut = useMutation({
    mutationFn: async () => {
      const msg = input.trim();
      if (!msg) return;
      abortRef.current?.abort();
      abortRef.current = new AbortController();

      setStream('');
      setStatusMsg('');
      setStreamingProposals([]);

      const priorTurns = history.map(({ role, content }) => ({ role, content }));

      stickRef.current = true;
      setHistory((h) => [...h, { role: 'user' as const, content: msg }]);
      setInput('');

      let acc = '';
      const collectedProposals: TrackedProposal[] = [];

      await playerAi.chatStream(
        campaignId,
        msg,
        priorTurns,
        (ev: NdjsonEvent) => {
          if (ev.type === 'status' && typeof ev.message === 'string') {
            setStatusMsg(ev.message);
          }
          if (ev.type === 'chunk' && typeof ev.text === 'string') {
            setStatusMsg('');
            acc += ev.text;
            setStream(acc);
          }
          if (ev.type === 'proposal' && ev.proposal) {
            setStatusMsg('');
            const p = ev.proposal as PlayerChronicleProposal;
            const tracked: TrackedProposal = { ...p, status: { kind: 'pending' } };
            collectedProposals.push(tracked);
            setStreamingProposals([...collectedProposals]);
          }
        },
        { signal: abortRef.current.signal }
      );

      setStream('');
      setStatusMsg('');
      setStreamingProposals([]);
      setHistory((h) => [
        ...h,
        {
          role: 'assistant' as const,
          content: acc,
          proposals: collectedProposals.length > 0 ? collectedProposals : undefined,
        },
      ]);
    },
  });

  const busy = chatMut.isPending;

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!busy && input.trim()) chatMut.mutate();
    }
  }

  return (
    <div className={cn('flex h-full min-h-0 flex-1 flex-col overflow-hidden', className)}>
      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 64;
        }}
        className="min-h-0 flex-1 touch-scroll space-y-3 overflow-y-auto overscroll-contain p-3 text-sm"
      >
        {history.length === 0 && !busy && (
          <p className="text-xs text-muted-foreground italic text-center pt-6 px-4">
            Describe what happened — name characters, say &ldquo;the party&rdquo; for everyone. I&apos;ll
            propose timeline entries for you to review and log.
          </p>
        )}

        {history.map((turn, i) => (
          <div key={i} className="space-y-2">
            <div
              className={cn(
                'rounded-lg px-3 py-2',
                turn.role === 'user'
                  ? 'bg-muted/60 ml-4'
                  : 'bg-background mr-4 border border-border'
              )}
            >
              {turn.role === 'assistant' ? (
                <MarkdownMessage content={turn.content} />
              ) : (
                <p className="whitespace-pre-wrap">{turn.content}</p>
              )}
            </div>
            {turn.proposals?.map((proposal) => (
              <ChronicleProposalCard
                key={proposal.id}
                proposal={proposal}
                onLog={() => logProposal(proposal)}
                onDismiss={() => updateProposalStatus(proposal.id, { kind: 'dismissed' })}
              />
            ))}
          </div>
        ))}

        {busy && statusMsg && !stream && streamingProposals.length === 0 ? (
          <p className="text-xs text-muted-foreground italic animate-pulse px-1">{statusMsg}</p>
        ) : null}

        {(stream !== '' || (busy && streamingProposals.length === 0)) && (
          <div className="rounded-lg px-3 py-2 bg-background mr-4 border border-border">
            {stream ? (
              <MarkdownMessage content={stream} streaming={busy} />
            ) : (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Sparkles className="h-3.5 w-3.5" />
                {statusMsg || 'Analyzing…'}
              </div>
            )}
          </div>
        )}

        {streamingProposals.map((proposal) => (
          <ChronicleProposalCard
            key={proposal.id}
            proposal={proposal}
            onLog={() => logProposal(proposal)}
            onDismiss={() => updateProposalStatus(proposal.id, { kind: 'dismissed' })}
          />
        ))}

        {chatMut.isError && (
          <p className="text-xs text-destructive px-1">
            {(chatMut.error as Error)?.message ?? 'Something went wrong.'}
          </p>
        )}
      </div>

      <div className="shrink-0 border-t border-border p-3 space-y-2">
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="What happened at the table?"
          className="w-full min-h-[72px] rounded-md border border-input bg-background px-3 py-2 text-base resize-none"
          disabled={busy}
        />
        <Button
          type="button"
          className="w-full"
          disabled={busy || !input.trim()}
          onClick={() => chatMut.mutate()}
        >
          {busy ? (
            <>
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              Analyzing…
            </>
          ) : (
            'Send'
          )}
        </Button>
      </div>
    </div>
  );
}
