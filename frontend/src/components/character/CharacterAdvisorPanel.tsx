'use client';

import { useState, useRef, useEffect, KeyboardEvent, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Send, Check, X, Loader2, Sparkles } from 'lucide-react';
import { motion } from 'framer-motion';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { MarkdownMessage } from '@/components/ui/MarkdownMessage';
import {
  characters,
  ApiError,
  type AdvisorAction,
  type AdvisorActionProposal,
  type AdvisorActionResult,
} from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';

interface Citation {
  entityType: string;
  name: string;
}

type ProposalStatus =
  | { kind: 'pending' }
  | { kind: 'applying' }
  | { kind: 'applied'; message: string }
  | { kind: 'dismissed' }
  | { kind: 'error'; message: string };

interface TrackedProposal extends AdvisorActionProposal {
  status: ProposalStatus;
}

interface ConversationMessage {
  role: 'user' | 'assistant';
  content: string;
  citations?: Citation[];
  proposals?: TrackedProposal[];
  hidden?: boolean;
}

interface ToolResultEntry {
  proposalId: string;
  summary: string;
  applied: boolean;
  result?: Record<string, unknown>;
  error?: string;
}

export interface CharacterAdvisorPanelProps {
  campaignId: string;
  characterId: string;
  characterName: string;
  className?: string;
}

function ThinkingDots() {
  return (
    <div className="flex items-center gap-1 px-4 py-3">
      {[0, 1, 2].map((i) => (
        <motion.span
          key={i}
          className="block h-1.5 w-1.5 rounded-full bg-muted-foreground"
          animate={{ opacity: [0.3, 1, 0.3] }}
          transition={{ duration: 1.2, repeat: Infinity, delay: i * 0.2 }}
        />
      ))}
    </div>
  );
}

function ProposalCard({
  proposal,
  onApply,
  onDismiss,
}: {
  proposal: TrackedProposal;
  onApply: () => void;
  onDismiss: () => void;
}) {
  const { status } = proposal;

  const tone =
    status.kind === 'applied'
      ? 'border-emerald-800/60 bg-emerald-950/30'
      : status.kind === 'error'
        ? 'border-amber-800/60 bg-amber-950/30'
        : status.kind === 'dismissed'
          ? 'border-border bg-muted/20 opacity-60'
          : 'border-primary/40 bg-primary/5';

  return (
    <motion.div
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      className={`mr-auto max-w-[85%] rounded-xl border px-3 py-2 ${tone}`}
    >
      <div className="flex items-center gap-2">
        <Sparkles className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
        <span className="text-xs font-medium text-foreground leading-snug">{proposal.summary}</span>
      </div>

      {status.kind === 'pending' && (
        <div className="flex items-center gap-1.5 mt-2">
          <Button size="sm" className="h-7 gap-1 px-2 text-xs" onClick={onApply}>
            <Check className="h-3 w-3" />
            Apply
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
          Applying...
        </div>
      )}
      {status.kind === 'applied' && <p className="text-xs text-emerald-400 mt-1.5">✓ {status.message}</p>}
      {status.kind === 'error' && (
        <p className="text-xs text-amber-400 mt-1.5">Couldn&apos;t apply: {status.message}</p>
      )}
      {status.kind === 'dismissed' && (
        <p className="text-xs text-muted-foreground mt-1.5 italic">Dismissed</p>
      )}
    </motion.div>
  );
}

function MessageBubble({
  message,
  streaming = false,
}: {
  message: ConversationMessage;
  streaming?: boolean;
}) {
  const isUser = message.role === 'user';

  if (isUser) {
    return (
      <div className="bg-muted rounded-2xl rounded-br-sm ml-auto max-w-[85%] px-4 py-3 text-sm leading-relaxed text-foreground whitespace-pre-wrap">
        {message.content}
      </div>
    );
  }

  const hasText = message.content.trim().length > 0;

  return (
    <div className="flex flex-col gap-1.5 items-start">
      {hasText && (
        <div className="bg-card border border-border rounded-2xl rounded-bl-sm mr-auto max-w-[85%] px-4 py-3">
          <MarkdownMessage content={message.content} streaming={streaming} />
        </div>
      )}
      {message.citations && message.citations.length > 0 && (
        <div className="flex flex-wrap gap-1 mr-auto max-w-[85%] px-1">
          {message.citations.map((citation, i) => (
            <Badge
              key={`${citation.entityType}:${citation.name}:${i}`}
              variant="outline"
              className="text-[10px] text-muted-foreground border-border cursor-default"
            >
              {citation.name}
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
}

function serializeMessageForApi(m: ConversationMessage): { role: 'user' | 'assistant'; content: string } {
  if (m.role !== 'assistant' || !m.proposals || m.proposals.length === 0) {
    return { role: m.role, content: m.content };
  }
  const lines = m.proposals.map((p) => `- [${p.status.kind}] ${p.summary}`);
  const trailer = `\n\n[ACTIONS I PREVIOUSLY PROPOSED:\n${lines.join('\n')}\n]`;
  return { role: 'assistant', content: `${m.content}${trailer}` };
}

const TOOL_RESULTS_MARKER = '[TOOL RESULTS]';

function buildToolResultsDigest(entries: ToolResultEntry[]): string {
  const lines = entries.map((e) => {
    const icon = e.applied ? '✓' : '✗';
    const detail = e.applied ? summarizeResult(e.result) : e.error ? ` — ${e.error}` : '';
    return `${icon} ${e.summary}${detail}`;
  });
  return `${TOOL_RESULTS_MARKER}\n${lines.join('\n')}`;
}

function summarizeResult(result: Record<string, unknown> | undefined): string {
  if (!result) return '';
  const snippet: string[] = [];
  if (typeof result['matchedSrd'] === 'boolean') {
    snippet.push(result['matchedSrd'] ? 'SRD match' : 'custom item');
  }
  const item = result['item'] as { name?: string; slug?: string } | undefined;
  if (item?.name) snippet.push(`name="${item.name}"`);
  const hp = result['hpCurrent'];
  const hpMax = result['hpMax'];
  if (typeof hp === 'number' && typeof hpMax === 'number') {
    snippet.push(`hp=${hp}/${hpMax}`);
  }
  const current = result['current'] as Record<string, number> | undefined;
  if (current && typeof current === 'object') {
    const { gp, sp } = current;
    if (typeof gp === 'number' || typeof sp === 'number') {
      snippet.push(`now ${gp ?? 0}gp, ${sp ?? 0}sp`);
    }
  }
  return snippet.length ? ` — ${snippet.join(', ')}` : '';
}

const RATE_LIMIT = 20;
const RATE_LIMIT_MESSAGE = "You've reached your Assistant limit for this session";

export function CharacterAdvisorPanel({
  campaignId,
  characterId,
  characterName,
  className,
}: CharacterAdvisorPanelProps) {
  const queryClient = useQueryClient();
  const [history, setHistory] = useState<ConversationMessage[]>([]);
  const [input, setInput] = useState('');
  const [queryCount, setQueryCount] = useState(0);
  const [rateLimited, setRateLimited] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingContent, setStreamingContent] = useState('');
  const [streamingCitations, setStreamingCitations] = useState<Citation[]>([]);
  const [streamingProposals, setStreamingProposals] = useState<TrackedProposal[]>([]);
  const bottomRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const pendingToolResultsRef = useRef<ToolResultEntry[]>([]);
  const historyRef = useRef<ConversationMessage[]>([]);

  useEffect(() => {
    historyRef.current = history;
  }, [history]);

  const isAtLimit = rateLimited || queryCount >= RATE_LIMIT;
  const isPending = isStreaming;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [history.length, streamingContent, streamingProposals.length, isStreaming]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const invalidateCharacterQueries = useCallback(
    (action: AdvisorAction) => {
      const base = queryKeys.characters.detail(campaignId, characterId);
      void queryClient.invalidateQueries({ queryKey: base });
      if (action.kind === 'add_item' || action.kind === 'remove_item') {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.characters.inventory(campaignId, characterId),
        });
      }
      if (action.kind === 'adjust_currency') {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.characters.currency(campaignId, characterId),
        });
      }
    },
    [queryClient, campaignId, characterId],
  );

  const updateProposalStatus = useCallback((proposalId: string, status: ProposalStatus) => {
    setStreamingProposals((prev) => prev.map((p) => (p.id === proposalId ? { ...p, status } : p)));
    setHistory((prev) =>
      prev.map((msg) =>
        msg.proposals?.some((p) => p.id === proposalId)
          ? {
              ...msg,
              proposals: msg.proposals.map((p) => (p.id === proposalId ? { ...p, status } : p)),
            }
          : msg,
      ),
    );
  }, []);

  const runAdvisorRef = useRef<
    (question: string, prior: ConversationMessage[], hiddenUserTurn: boolean) => Promise<void>
  >(async () => {});

  const drainToolResults = useCallback(async () => {
    if (abortRef.current) return;
    const queued = pendingToolResultsRef.current;
    if (queued.length === 0) return;
    pendingToolResultsRef.current = [];

    const digest = buildToolResultsDigest(queued);
    const nextHistory: ConversationMessage[] = [
      ...historyRef.current,
      { role: 'user', content: digest, hidden: true },
    ];
    setHistory(nextHistory);
    await runAdvisorRef.current(digest, nextHistory, true);
  }, []);

  const queueToolResult = useCallback(
    (entry: ToolResultEntry) => {
      pendingToolResultsRef.current.push(entry);
      void drainToolResults();
    },
    [drainToolResults],
  );

  const handleApply = useCallback(
    async (proposal: TrackedProposal) => {
      updateProposalStatus(proposal.id, { kind: 'applying' });
      try {
        const result: AdvisorActionResult = await characters.applyAdvisorAction(
          campaignId,
          characterId,
          proposal.payload,
        );
        updateProposalStatus(proposal.id, {
          kind: 'applied',
          message: result.message,
        });
        invalidateCharacterQueries(proposal.payload);
        queueToolResult({
          proposalId: proposal.id,
          summary: proposal.summary,
          applied: true,
          result: result.result,
        });
      } catch (err) {
        const message = err instanceof ApiError ? err.message : (err as Error)?.message ?? 'Unknown error';
        updateProposalStatus(proposal.id, { kind: 'error', message });
        queueToolResult({
          proposalId: proposal.id,
          summary: proposal.summary,
          applied: false,
          error: message,
        });
      }
    },
    [campaignId, characterId, updateProposalStatus, invalidateCharacterQueries, queueToolResult],
  );

  const handleDismiss = useCallback(
    (proposal: TrackedProposal) => {
      updateProposalStatus(proposal.id, { kind: 'dismissed' });
    },
    [updateProposalStatus],
  );

  const runAdvisor = useCallback(
    async (question: string, prior: ConversationMessage[], hiddenUserTurn: boolean) => {
      const controller = new AbortController();
      abortRef.current = controller;

      setIsStreaming(true);
      setStreamingContent('');
      setStreamingCitations([]);
      setStreamingProposals([]);

      let buffer = '';
      let citations: Citation[] = [];
      const collectedProposals: TrackedProposal[] = [];
      let streamError: string | null = null;

      try {
        const priorForApi = prior.map(serializeMessageForApi);
        await characters.advisorStream(
          campaignId,
          characterId,
          question,
          priorForApi,
          (event) => {
            if (event.type === 'chunk' && event.text) {
              buffer += event.text;
              setStreamingContent(buffer);
            } else if (event.type === 'citations' && Array.isArray(event.citations)) {
              citations = event.citations;
              setStreamingCitations(citations);
            } else if (
              event.type === 'action_proposal' &&
              event.id &&
              event.kind &&
              event.payload &&
              event.summary
            ) {
              const tracked: TrackedProposal = {
                id: event.id,
                kind: event.kind,
                summary: event.summary,
                payload: event.payload,
                status: { kind: 'pending' },
              };
              collectedProposals.push(tracked);
              setStreamingProposals((prev) => [...prev, tracked]);
            } else if (event.type === 'error') {
              streamError = event.message ?? 'Stream error';
            }
          },
          { signal: controller.signal },
        );

        const hasVisible = buffer.trim().length > 0 || collectedProposals.length > 0;
        const final = hasVisible
          ? buffer.trim()
          : hiddenUserTurn
            ? ''
            : "That isn't covered in the rules or your character sheet context I can see.";

        setHistory((prev) => [
          ...prev,
          {
            role: 'assistant',
            content: final,
            citations: citations.length > 0 ? citations : undefined,
            proposals: collectedProposals.length > 0 ? collectedProposals : undefined,
          },
        ]);
        setQueryCount((c) => c + 1);
        if (streamError) {
          setHistory((prev) => [...prev, { role: 'assistant', content: `_Error: ${streamError}_` }]);
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 429) {
          setRateLimited(true);
          setHistory((prev) => [...prev, { role: 'assistant', content: RATE_LIMIT_MESSAGE }]);
        } else if ((err as Error)?.name !== 'AbortError') {
          setHistory((prev) => [
            ...prev,
            {
              role: 'assistant',
              content: 'Something went wrong. Please try again.',
            },
          ]);
        }
      } finally {
        setIsStreaming(false);
        setStreamingContent('');
        setStreamingCitations([]);
        setStreamingProposals([]);
        abortRef.current = null;
        if (pendingToolResultsRef.current.length > 0) {
          void drainToolResults();
        }
      }
    },
    [campaignId, characterId, drainToolResults],
  );

  useEffect(() => {
    runAdvisorRef.current = runAdvisor;
  }, [runAdvisor]);

  function handleSubmit() {
    const trimmed = input.trim();
    if (!trimmed || isAtLimit || isPending) return;
    const nextHistory: ConversationMessage[] = [...history, { role: 'user' as const, content: trimmed }];
    setHistory(nextHistory);
    setInput('');
    void runAdvisor(trimmed, nextHistory, false);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  }

  const visibleHistory = history.filter((m) => !m.hidden);

  return (
    <div className={className ?? 'flex flex-col flex-1 min-h-0'}>
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3">
        {visibleHistory.length === 0 && !isStreaming && (
          <p className="text-sm text-muted-foreground text-center py-8">
            Try: <em>&ldquo;add two healing potions to my inventory&rdquo;</em> or{' '}
            <em>&ldquo;how does concentration work?&rdquo;</em>
          </p>
        )}
        {visibleHistory.map((msg, i) => (
          <div key={i} className="space-y-2">
            <MessageBubble message={msg} />
            {msg.proposals?.map((proposal) => (
              <ProposalCard
                key={proposal.id}
                proposal={proposal}
                onApply={() => handleApply(proposal)}
                onDismiss={() => handleDismiss(proposal)}
              />
            ))}
          </div>
        ))}
        {isStreaming && streamingContent && (
          <MessageBubble
            message={{
              role: 'assistant',
              content: streamingContent,
              citations: streamingCitations.length > 0 ? streamingCitations : undefined,
            }}
            streaming
          />
        )}
        {isStreaming &&
          streamingProposals.map((proposal) => (
            <ProposalCard
              key={proposal.id}
              proposal={proposal}
              onApply={() => handleApply(proposal)}
              onDismiss={() => handleDismiss(proposal)}
            />
          ))}
        {isStreaming && !streamingContent && streamingProposals.length === 0 && (
          <div className="bg-card border border-border rounded-2xl rounded-bl-sm mr-auto">
            <ThinkingDots />
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {isAtLimit && (
        <div className="shrink-0 px-4 pb-2">
          <p className="text-xs text-amber-400 bg-amber-950/30 border border-amber-800/50 rounded px-3 py-2 text-center">
            {RATE_LIMIT_MESSAGE}
          </p>
        </div>
      )}

      <div className="shrink-0 border-t border-border px-4 py-4 flex items-end gap-2">
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={isAtLimit ? 'Query limit reached' : `Ask ${characterName}'s assistant...`}
          disabled={isAtLimit || isPending}
          rows={2}
          className={[
            'flex-1 resize-none rounded-lg border border-border bg-muted/30',
            'px-3 py-2 text-sm text-foreground leading-relaxed',
            'placeholder:text-muted-foreground',
            'focus:outline-none focus:ring-2 focus:ring-ring',
            'min-h-[56px] max-h-[120px]',
            'disabled:opacity-50 disabled:cursor-not-allowed',
          ].join(' ')}
        />
        <Button
          type="button"
          size="icon"
          onClick={handleSubmit}
          disabled={isAtLimit || isPending || !input.trim()}
          className="h-10 w-10 shrink-0"
        >
          <Send className="h-4 w-4" />
          <span className="sr-only">Send</span>
        </Button>
      </div>
    </div>
  );
}
