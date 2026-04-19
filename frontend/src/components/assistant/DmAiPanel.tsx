'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, Loader2, MessageCircle, Sparkles, Trash2 } from 'lucide-react';
import { dmAi } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { MarkdownMessage } from '@/components/ui/MarkdownMessage';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import type { DmDraftProposalRow, NdjsonEvent } from '@/lib/api';

interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

interface Props {
  campaignId: string;
  sessionId: string | null;
  sceneId: string | null;
  className?: string;
}

function hasUnresolvedRefs(p: DmDraftProposalRow): boolean {
  const u = p.unresolvedRefs;
  return Array.isArray(u) && u.length > 0;
}

export function DmAiPanel({ campaignId, sessionId, sceneId, className }: Props) {
  const qc = useQueryClient();
  const setDmDraftId = useDndStore((s) => s.setDmDraftId);

  const [mode, setMode] = useState<'ask' | 'narrate'>('ask');
  const [input, setInput] = useState('');
  const [askHistory, setAskHistory] = useState<ChatTurn[]>([]);
  const [askStream, setAskStream] = useState('');
  const [narrateHistory, setNarrateHistory] = useState<ChatTurn[]>([]);
  const [narrateStream, setNarrateStream] = useState('');
  const [editing, setEditing] = useState<DmDraftProposalRow | null>(null);
  const [editPayloadText, setEditPayloadText] = useState('');
  const abortRef = useRef<AbortController | null>(null);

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
    if (draft?.chatHistory && Array.isArray(draft.chatHistory)) {
      const h = draft.chatHistory as unknown;
      if (Array.isArray(h) && h.length && typeof h[0] === 'object') {
        setNarrateHistory(
          (h as { role: string; content: string }[])
            .filter((t) => t.role === 'user' || t.role === 'assistant')
            .map((t) => ({ role: t.role as 'user' | 'assistant', content: t.content }))
        );
      }
    }
  }, [draft?.id, draft?.chatHistory]);

  const blockApply = proposals.some(hasUnresolvedRefs);

  const askMut = useMutation({
    mutationFn: async () => {
      const msg = input.trim();
      if (!msg) return;
      abortRef.current?.abort();
      abortRef.current = new AbortController();
      setAskStream('');
      const nextHist = [...askHistory, { role: 'user' as const, content: msg }];
      setAskHistory(nextHist);
      setInput('');
      let acc = '';
      await dmAi.askStream(
        campaignId,
        msg,
        askHistory,
        (ev: NdjsonEvent) => {
          if (ev.type === 'chunk' && typeof ev.text === 'string') {
            acc += ev.text;
            setAskStream(acc);
          }
        },
        { signal: abortRef.current.signal }
      );
      setAskHistory((h) => [...h, { role: 'assistant', content: acc }]);
      setAskStream('');
    },
  });

  const narrateMut = useMutation({
    mutationFn: async () => {
      const msg = input.trim();
      if (!msg) return;
      abortRef.current?.abort();
      abortRef.current = new AbortController();
      setNarrateStream('');
      const nextHist = [...narrateHistory, { role: 'user' as const, content: msg }];
      setNarrateHistory(nextHist);
      setInput('');
      let acc = '';
      await dmAi.narrateStream(
        campaignId,
        msg,
        narrateHistory,
        (ev: NdjsonEvent) => {
          if (ev.type === 'chunk' && typeof ev.text === 'string') {
            acc += ev.text;
            setNarrateStream(acc);
          }
        },
        { signal: abortRef.current.signal, sessionId: sessionId ?? undefined, sceneId }
      );
      setNarrateHistory((h) => [...h, { role: 'assistant', content: acc }]);
      setNarrateStream('');
      await refetchDraft();
    },
  });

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

  const reorderMut = useMutation({
    mutationFn: async ({ index, delta }: { index: number; delta: -1 | 1 }) => {
      if (!draft?.id) return;
      const next = [...proposals];
      const j = index + delta;
      if (j < 0 || j >= next.length) return;
      [next[index], next[j]] = [next[j], next[index]];
      await dmAi.reorderProposals(campaignId, draft.id, next.map((p) => p.id));
    },
    onSuccess: () => refetchDraft(),
  });

  const busy = askMut.isPending || narrateMut.isPending;

  return (
    <div className={cn('flex flex-col min-h-0 rounded-lg border border-border bg-card', className)}>
      <div className="border-b border-border px-3 py-2 flex items-center gap-2">
        <Sparkles className="h-4 w-4 text-primary shrink-0" />
        <p className="text-sm font-semibold">DM AI</p>
      </div>

      <Tabs value={mode} onValueChange={(v) => setMode(v as 'ask' | 'narrate')} className="flex flex-col flex-1 min-h-0">
        <TabsList className="mx-3 mt-2 grid w-auto grid-cols-2">
          <TabsTrigger value="ask" className="text-xs gap-1">
            <MessageCircle className="h-3.5 w-3.5" />
            Ask
          </TabsTrigger>
          <TabsTrigger value="narrate" className="text-xs gap-1">
            <Sparkles className="h-3.5 w-3.5" />
            Narrate
          </TabsTrigger>
        </TabsList>

        <TabsContent value="ask" className="flex-1 flex flex-col min-h-0 mt-0 px-3 pb-3 data-[state=inactive]:hidden">
          <div className="flex-1 min-h-[200px] max-h-[40vh] overflow-y-auto space-y-3 py-3 text-sm">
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
          </div>
        </TabsContent>

        <TabsContent value="narrate" className="flex-1 flex flex-col min-h-0 mt-0 px-3 pb-3 data-[state=inactive]:hidden">
          <div className="flex-1 min-h-[160px] max-h-[32vh] overflow-y-auto space-y-3 py-3 text-sm">
            {narrateHistory.map((t, i) => (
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
            {narrateStream ? (
              <div className="rounded-lg px-3 py-2 bg-background mr-4 border border-border">
                <MarkdownMessage content={narrateStream} />
              </div>
            ) : null}
          </div>

          <div className="border-t border-border pt-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-muted-foreground">Draft changes</p>
              {blockApply ? (
                <Badge variant="destructive" className="text-[10px]">
                  Unresolved refs — edit proposals
                </Badge>
              ) : null}
            </div>
            <ul className="space-y-2 max-h-[28vh] overflow-y-auto pr-1">
              {proposals.map((p, idx) => (
                <li
                  key={p.id}
                  className="rounded-md border border-border bg-background/50 px-3 py-2 space-y-1.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <Badge variant="outline" className="text-[10px] mb-1">
                        {p.kind}
                      </Badge>
                      <p className="text-xs font-medium leading-snug">{p.summary}</p>
                    </div>
                    <div className="flex flex-col gap-0.5 shrink-0">
                      <button
                        type="button"
                        className="p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30"
                        disabled={idx === 0 || reorderMut.isPending}
                        onClick={() => reorderMut.mutate({ index: idx, delta: -1 })}
                        aria-label="Move up"
                      >
                        <ChevronUp className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        className="p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30"
                        disabled={idx >= proposals.length - 1 || reorderMut.isPending}
                        onClick={() => reorderMut.mutate({ index: idx, delta: 1 })}
                        aria-label="Move down"
                      >
                        <ChevronDown className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => {
                        setEditing(p);
                        setEditPayloadText(JSON.stringify(p.payload, null, 2));
                      }}
                    >
                      Edit JSON
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 text-xs text-destructive"
                      onClick={() => dismissMut.mutate(p.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </li>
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
      </Tabs>

      <div className="border-t border-border p-3 space-y-2">
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={mode === 'ask' ? 'Ask about the campaign…' : 'Describe what happens in the fiction…'}
          className="w-full min-h-[72px] rounded-md border border-input bg-background px-3 py-2 text-sm"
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
            'Narrate'
          )}
        </Button>
      </div>

      {editing ? (
        <div className="border-t border-border p-3 space-y-2 bg-muted/30">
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
      ) : null}
    </div>
  );
}
