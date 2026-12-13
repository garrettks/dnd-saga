'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, MessageCircle, Sparkles, Wand2 } from 'lucide-react';
import { dmAi, type DmDraftProposalRow, type NdjsonEvent } from '@/lib/api';
import { ItemMatchDialog } from '@/components/assistant/ItemMatchDialog';
import { CharacterPickerDialog, type UnresolvedCharacterRef } from '@/components/assistant/CharacterPickerDialog';
import { queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { MarkdownMessage } from '@/components/ui/MarkdownMessage';
import { stripNarrationActionDisplay } from '@/lib/narrationDisplay';
import { ProposalCard } from '@/components/assistant/ProposalCard';
import { WorldBuilderTab } from '@/components/assistant/WorldBuilderTab';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

interface Props {
  campaignId: string;
  sessionId: string | null;
  sceneId: string | null;
  className?: string;
  /** Controlled tab when opening assistant (e.g. Table log from combat). */
  assistTab?: 'ask' | 'narrate' | 'build';
}

function hasUnresolvedRefs(p: DmDraftProposalRow): boolean {
  const u = p.unresolvedRefs;
  return Array.isArray(u) && u.length > 0;
}

export function DmAiPanel({
  campaignId,
  sessionId,
  sceneId,
  className,
  assistTab = 'ask',
}: Props) {
  const qc = useQueryClient();
  const setDmDraftId = useDndStore((s) => s.setDmDraftId);

  const [mode, setMode] = useState<'ask' | 'narrate' | 'build'>(assistTab);
  const [input, setInput] = useState('');
  const [askHistory, setAskHistory] = useState<ChatTurn[]>([]);
  const [askStream, setAskStream] = useState('');
  const [narrateHistory, setNarrateHistory] = useState<ChatTurn[]>([]);
  const [narrateStream, setNarrateStream] = useState('');
  const [editing, setEditing] = useState<DmDraftProposalRow | null>(null);
  const [editPayloadText, setEditPayloadText] = useState('');
  const [matchDialogProposal, setMatchDialogProposal] = useState<DmDraftProposalRow | null>(null);
  const [charPickerProposal, setCharPickerProposal] = useState<DmDraftProposalRow | null>(null);
  const [askStatusMsg, setAskStatusMsg] = useState('');
  const [narrateStatusMsg, setNarrateStatusMsg] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const promptedIdsRef = useRef<Set<string>>(new Set());
  const promptedCharIdsRef = useRef<Set<string>>(new Set());
  const askScrollRef = useRef<HTMLDivElement>(null);
  const narrateScrollRef = useRef<HTMLDivElement>(null);
  const askStickRef = useRef(true);
  const narrateStickRef = useRef(true);

  const { data: draftData, refetch: refetchDraft } = useQuery({
    queryKey: queryKeys.dmAi.draft(campaignId, null),
    queryFn: () => dmAi.listDrafts(campaignId),
  });

  const draft = draftData?.draft;
  const proposals = useMemo(
    () =>
      (draftData?.proposals ?? []).filter(
        (p) => p.status === 'pending' || p.status === 'edited'
      ),
    [draftData?.proposals]
  );

  useEffect(() => {
    if (draft?.id) setDmDraftId(draft.id);
  }, [draft?.id, setDmDraftId]);

  useEffect(() => {
    setMode(assistTab);
  }, [assistTab]);

  useEffect(() => {
    if (draft == null) {
      setNarrateHistory([]);
      return;
    }
    const raw = draft.chatHistory;
    if (!Array.isArray(raw) || raw.length === 0) {
      setNarrateHistory([]);
      return;
    }
    if (typeof raw[0] !== 'object') {
      setNarrateHistory([]);
      return;
    }
    setNarrateHistory(
      (raw as { role: string; content: string }[])
        .filter((t) => t.role === 'user' || t.role === 'assistant')
        .map((t) => ({ role: t.role as 'user' | 'assistant', content: t.content }))
    );
  }, [draft, draft?.id, draft?.chatHistory]);

  useEffect(() => {
    if (draft == null) {
      setAskHistory([]);
      return;
    }
    const raw = draft.askHistory;
    if (!Array.isArray(raw) || raw.length === 0 || typeof raw[0] !== 'object') {
      setAskHistory([]);
      return;
    }
    setAskHistory(
      (raw as { role: string; content: string }[])
        .filter((t) => t.role === 'user' || t.role === 'assistant')
        .map((t) => ({ role: t.role as 'user' | 'assistant', content: t.content }))
    );
  }, [draft, draft?.id, draft?.askHistory]);

  useEffect(() => {
    if (mode !== 'ask' || !askStickRef.current) return;
    const el = askScrollRef.current;
    if (!el) return;
    const id = requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(id);
  }, [askHistory, askStream, mode]);

  useEffect(() => {
    if (mode !== 'narrate' || !narrateStickRef.current) return;
    const el = narrateScrollRef.current;
    if (!el) return;
    const id = requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(id);
  }, [narrateHistory, narrateStream, mode]);

  const blockApply = proposals.some(hasUnresolvedRefs);

  const askMut = useMutation({
    mutationFn: async () => {
      const msg = input.trim();
      if (!msg) return;
      abortRef.current?.abort();
      abortRef.current = new AbortController();
      setAskStream('');
      setAskStatusMsg('');
      askStickRef.current = true;
      // Optimistically append the user turn so the UI feels instant.
      setAskHistory((h) => [...h, { role: 'user' as const, content: msg }]);
      setInput('');
      let acc = '';
      await dmAi.askStream(
        campaignId,
        msg,
        undefined,
        (ev: NdjsonEvent) => {
          if (ev.type === 'status' && typeof ev.message === 'string') {
            setAskStatusMsg(ev.message);
          }
          if (ev.type === 'chunk' && typeof ev.text === 'string') {
            setAskStatusMsg('');
            acc += ev.text;
            setAskStream(acc);
          }
        },
        { signal: abortRef.current.signal }
      );
      setAskStream('');
      setAskStatusMsg('');
      // Fire-and-forget — server reads history fresh from DB each request,
      // so the cache sync doesn't need to block the UI.
      refetchDraft();
    },
  });

  const narrateMut = useMutation({
    mutationFn: async () => {
      const msg = input.trim();
      if (!msg) return;
      abortRef.current?.abort();
      abortRef.current = new AbortController();
      setNarrateStream('');
      setNarrateStatusMsg('');
      narrateStickRef.current = true;
      const nextHist = [...narrateHistory, { role: 'user' as const, content: msg }];
      setNarrateHistory(nextHist);
      setInput('');
      let acc = '';
      let serverAssistant: string | undefined;
      await dmAi.narrateStream(
        campaignId,
        msg,
        narrateHistory,
        (ev: NdjsonEvent) => {
          if (ev.type === 'status' && typeof ev.message === 'string') {
            setNarrateStatusMsg(ev.message);
          }
          if (ev.type === 'chunk' && typeof ev.text === 'string') {
            setNarrateStatusMsg('');
            acc += ev.text;
            setNarrateStream(stripNarrationActionDisplay(acc, 'streaming'));
          }
          if (ev.type === 'proposal' && ev.proposal) {
            setNarrateStatusMsg('');
            qc.setQueryData(
              queryKeys.dmAi.draft(campaignId, null),
              (old: { draft: typeof draft; proposals: DmDraftProposalRow[] } | undefined) => ({
                draft: old?.draft ?? null,
                proposals: [...(old?.proposals ?? []), ev.proposal!],
              })
            );
          }
          if (ev.type === 'draft' && typeof ev.assistantText === 'string') {
            serverAssistant = ev.assistantText;
          }
        },
        { signal: abortRef.current.signal, sessionId: sessionId ?? undefined, sceneId }
      );
      const assistantDisplay =
        stripNarrationActionDisplay(serverAssistant ?? acc).trim() ||
        '_No narrative text (see Draft changes)._';
      setNarrateHistory((h) => [...h, { role: 'assistant', content: assistantDisplay }]);
      setNarrateStream('');
      refetchDraft();
    },
  });

  // Auto-open match dialog for the first unresolved award_item after streaming completes.
  useEffect(() => {
    if (narrateMut.isPending || matchDialogProposal) return;
    const next = proposals.find(
      (p) => p.kind === 'award_item' && hasUnresolvedRefs(p) && !promptedIdsRef.current.has(p.id)
    );
    if (next) {
      promptedIdsRef.current.add(next.id);
      setMatchDialogProposal(next);
    }
  }, [proposals, narrateMut.isPending, matchDialogProposal]);

  // Auto-open character picker for the first transfer proposal with unresolved character refs.
  useEffect(() => {
    if (narrateMut.isPending || charPickerProposal) return;
    const next = proposals.find(
      (p) =>
        (p.kind === 'transfer_currency' || p.kind === 'transfer_item') &&
        hasUnresolvedRefs(p) &&
        !promptedCharIdsRef.current.has(p.id)
    );
    if (next) {
      promptedCharIdsRef.current.add(next.id);
      setCharPickerProposal(next);
    }
  }, [proposals, narrateMut.isPending, charPickerProposal]);

  const applyMut = useMutation({
    mutationFn: () => {
      if (!draft?.id) throw new Error('No draft');
      return dmAi.applyDraft(campaignId, draft.id);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.dmAi.draft(campaignId, null) });
      qc.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
      refetchDraft();
    },
  });

  const discardMut = useMutation({
    mutationFn: () => {
      if (!draft?.id) throw new Error('No draft');
      return dmAi.discardDraft(campaignId, draft.id);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.dmAi.draft(campaignId, null) });
      setNarrateHistory([]);
    },
  });

  const clearTableLogMut = useMutation({
    mutationFn: () => {
      if (!draft?.id) throw new Error('No draft');
      return dmAi.clearTableLog(campaignId, draft.id);
    },
    onSuccess: () => {
      setNarrateHistory([]);
      qc.invalidateQueries({ queryKey: queryKeys.dmAi.draft(campaignId, null) });
      refetchDraft();
    },
  });

  const clearAskMut = useMutation({
    mutationFn: () => {
      if (!draft?.id) throw new Error('No draft');
      return dmAi.clearAsk(campaignId, draft.id);
    },
    onSuccess: () => {
      setAskHistory([]);
      qc.invalidateQueries({ queryKey: queryKeys.dmAi.draft(campaignId, null) });
      refetchDraft();
    },
    onError: (err) => {
      console.error('[clearAsk] failed:', err);
    },
  });

  const dismissMut = useMutation({
    mutationFn: (proposalId: string) => {
      if (!draft?.id) throw new Error('No draft');
      return dmAi.dismissProposal(campaignId, draft.id, proposalId);
    },
    onSuccess: () => refetchDraft(),
  });

  const patchMut = useMutation({
    mutationFn: () => {
      if (!draft?.id || !editing) throw new Error('No proposal');
      let payload: unknown;
      try {
        payload = JSON.parse(editPayloadText);
      } catch {
        throw new Error('Invalid JSON payload');
      }
      return dmAi.patchProposal(campaignId, draft.id, editing.id, { payload });
    },
    onSuccess: () => {
      setEditing(null);
      refetchDraft();
    },
  });

  const busy = askMut.isPending || narrateMut.isPending;

  return (
    <div className={cn('flex flex-col min-h-0 rounded-lg border border-border bg-card', className)}>

      {/* ── Header ── */}
      <div className="shrink-0 border-b border-border px-3 py-2 flex items-center gap-2">
        <Sparkles className="h-4 w-4 text-primary shrink-0" />
        <p className="text-sm font-semibold">DM AI</p>
      </div>

      {/* ── Tabs (fills all remaining space between header and input) ── */}
      <Tabs value={mode} onValueChange={(v) => setMode(v as 'ask' | 'narrate' | 'build')} className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <TabsList className="shrink-0 mx-3 mt-2 grid w-auto grid-cols-3">
          <TabsTrigger value="ask" className="text-xs gap-1">
            <MessageCircle className="h-3.5 w-3.5" />
            Ask
          </TabsTrigger>
          <TabsTrigger value="narrate" className="text-xs gap-1">
            <Sparkles className="h-3.5 w-3.5" />
            Table log
          </TabsTrigger>
          <TabsTrigger value="build" className="text-xs gap-1">
            <Wand2 className="h-3.5 w-3.5" />
            Build
          </TabsTrigger>
        </TabsList>

        {/* Ask tab — chat scrolls, nothing else */}
        <TabsContent value="ask" className="flex flex-1 flex-col min-h-0 overflow-hidden mt-0 px-3 pb-3">
          <div
            ref={askScrollRef}
            onScroll={(e) => {
              const el = e.currentTarget;
              askStickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 64;
            }}
            className="flex-1 min-h-0 overflow-y-auto overscroll-contain touch-scroll space-y-3 py-3 text-sm"
          >
            {askHistory.map((t, i) => (
              <div
                key={i}
                className={cn(
                  'rounded-lg px-3 py-2',
                  t.role === 'user' ? 'bg-muted/60 ml-4' : 'bg-background mr-4 border border-border'
                )}
              >
                {t.role === 'assistant' ? (
                  <MarkdownMessage content={t.content} />
                ) : (
                  <p className="whitespace-pre-wrap">{t.content}</p>
                )}
              </div>
            ))}
            {askStream ? (
              <div className="rounded-lg px-3 py-2 bg-background mr-4 border border-border">
                <MarkdownMessage content={askStream} />
              </div>
            ) : null}
            {askMut.isPending && askStatusMsg && !askStream ? (
              <p className="text-xs text-muted-foreground italic animate-pulse px-1">{askStatusMsg}</p>
            ) : null}
          </div>
          {askHistory.length > 0 && (
            <div className="shrink-0 border-t border-border pt-2 space-y-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={clearAskMut.isPending}
                onClick={() => {
                  if (!draft?.id) {
                    console.error('[clearAsk] no draft id', { draft });
                    return;
                  }
                  clearAskMut.mutate();
                }}
                title="Clears saved Ask chat history"
              >
                {clearAskMut.isPending ? 'Clearing…' : 'Clear Ask history'}
              </Button>
              {clearAskMut.isError && (
                <p className="text-xs text-red-400">
                  Failed: {(clearAskMut.error as Error)?.message ?? 'unknown error'}
                </p>
              )}
            </div>
          )}
        </TabsContent>

        {/* Narrate tab — chat scrolls; draft section is pinned below it */}
        <TabsContent value="narrate" className="flex flex-1 flex-col min-h-0 overflow-hidden mt-0 px-3 pb-3">
          {/* Scrollable chat history */}
          <div
            ref={narrateScrollRef}
            onScroll={(e) => {
              const el = e.currentTarget;
              narrateStickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 64;
            }}
            className="flex-1 min-h-0 overflow-y-auto overscroll-contain touch-scroll space-y-3 py-3 text-sm"
          >
            {narrateHistory.map((t, i) => (
              <div
                key={i}
                className={cn(
                  'rounded-lg px-3 py-2',
                  t.role === 'user' ? 'bg-muted/60 ml-4' : 'bg-background mr-4 border border-border'
                )}
              >
                {t.role === 'assistant' ? (
                  <MarkdownMessage content={stripNarrationActionDisplay(t.content)} />
                ) : (
                  <p className="whitespace-pre-wrap">{t.content}</p>
                )}
              </div>
            ))}
            {narrateMut.isPending && narrateStatusMsg && !narrateStream ? (
              <p className="text-xs text-muted-foreground italic animate-pulse px-1">{narrateStatusMsg}</p>
            ) : null}
            {narrateStream !== '' || narrateMut.isPending ? (
              <div className="rounded-lg px-3 py-2 bg-background mr-4 border border-border">
                <MarkdownMessage
                  content={stripNarrationActionDisplay(narrateStream, 'streaming')}
                  streaming={narrateMut.isPending}
                />
              </div>
            ) : null}
          </div>

          {/* Draft section — pinned, never scrolls as a whole */}
          <div className="shrink-0 border-t border-border pt-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-muted-foreground">Draft changes</p>
              {blockApply ? (
                <Badge variant="destructive" className="text-[10px]">
                  Unresolved refs — edit proposals
                </Badge>
              ) : null}
            </div>
            {/* Proposals list scrolls independently */}
            <ul className="space-y-1 max-h-48 overflow-y-auto overscroll-contain touch-scroll">
              {proposals.map((p) => (
                <ProposalCard
                  key={p.id}
                  proposal={p}
                  onEdit={(proposal) => {
                    if (proposal.kind === 'award_item' && hasUnresolvedRefs(proposal)) {
                      setMatchDialogProposal(proposal);
                    } else {
                      setEditing(proposal);
                      setEditPayloadText(JSON.stringify(proposal.payload, null, 2));
                    }
                  }}
                  onDismiss={(id) => dismissMut.mutate(id)}
                />
              ))}
              {proposals.length === 0 ? (
                <p className="text-xs text-muted-foreground italic">No pending proposals.</p>
              ) : null}
            </ul>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!draft?.id || clearTableLogMut.isPending}
                onClick={() => clearTableLogMut.mutate()}
                title="Clears saved Table log messages and pending proposals without closing the draft"
              >
                Clear table log
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!draft?.id || discardMut.isPending}
                onClick={() => discardMut.mutate()}
              >
                Discard draft
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!draft?.id || blockApply || applyMut.isPending || proposals.length === 0}
                onClick={() => applyMut.mutate()}
              >
                {applyMut.isPending ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
                    Applying…
                  </>
                ) : (
                  'Apply all'
                )}
              </Button>
            </div>
          </div>
        </TabsContent>

        {/* Build tab — self-contained, has its own input */}
        <TabsContent value="build" className="flex flex-1 flex-col min-h-0 overflow-hidden mt-0">
          <WorldBuilderTab campaignId={campaignId} />
        </TabsContent>
      </Tabs>

      {/* ── Bottom area — always pinned, never pushed off-screen ── */}
      {/* Build tab has its own self-contained input */}
      {mode !== 'build' && (editing ? (
        <div className="shrink-0 border-t border-border p-3 space-y-2 bg-muted/30">
          <p className="text-xs font-medium">Edit proposal payload</p>
          <textarea
            value={editPayloadText}
            onChange={(e) => setEditPayloadText(e.target.value)}
            className="w-full min-h-[120px] font-mono text-xs rounded-md border border-input bg-background px-2 py-1"
          />
          <div className="flex gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button type="button" size="sm" onClick={() => patchMut.mutate()}>
              Save payload
            </Button>
          </div>
        </div>
      ) : (
        <div className="shrink-0 border-t border-border p-3 space-y-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={
              mode === 'ask'
                ? 'Ask about the campaign…'
                : 'What happened at the table? Short summary — AI turns it into drafts (inventory, coin, dispositions, etc.). No story generation.'
            }
            className="w-full min-h-[72px] rounded-md border border-input bg-background px-3 py-2 text-base"
            disabled={busy}
          />
          <Button
            type="button"
            className="w-full"
            disabled={busy || !input.trim()}
            onClick={() => {
              if (mode === 'ask') askMut.mutate();
              else narrateMut.mutate();
            }}
          >
            {busy ? (
              <>
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                Streaming…
              </>
            ) : mode === 'ask' ? (
              'Send'
            ) : (
              'Extract drafts'
            )}
          </Button>
        </div>
      ))}

      {matchDialogProposal && draft?.id ? (
        <ItemMatchDialog
          open={!!matchDialogProposal}
          onOpenChange={(v) => { if (!v) setMatchDialogProposal(null); }}
          proposal={matchDialogProposal}
          campaignId={campaignId}
          draftId={draft.id}
          onResolved={async () => {
            setMatchDialogProposal(null);
            await refetchDraft();
          }}
        />
      ) : null}

      {charPickerProposal && draft?.id ? (() => {
        const refs = Array.isArray(charPickerProposal.unresolvedRefs)
          ? charPickerProposal.unresolvedRefs as UnresolvedCharacterRef[]
          : [];
        const firstRef = refs[0];
        if (!firstRef) return null;
        return (
          <CharacterPickerDialog
            open
            onOpenChange={(v) => { if (!v) setCharPickerProposal(null); }}
            proposal={charPickerProposal}
            campaignId={campaignId}
            draftId={draft.id}
            unresolvedRef={firstRef}
            onResolved={async () => {
              setCharPickerProposal(null);
              await refetchDraft();
            }}
          />
        );
      })() : null}
    </div>
  );
}
