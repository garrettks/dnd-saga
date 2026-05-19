'use client';

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { BookOpen, Loader2 } from 'lucide-react';
import { campaigns, playerAi, type NdjsonEvent } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Button } from '@/components/ui/button';
import { MarkdownMessage } from '@/components/ui/MarkdownMessage';
import { cn } from '@/lib/utils';

interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

interface TimelineEntry {
  role: 'timeline';
  summary: string;
  category: string;
  occurredAt: string;
}

type Turn = ChatTurn | TimelineEntry;

interface Props {
  campaignId: string;
  defaultCharacterId?: string | null;
  className?: string;
}

export function PlayerAiChatPanel({ campaignId, defaultCharacterId, className }: Props) {
  const { data: campaign } = useQuery({
    queryKey: queryKeys.campaigns.detail(campaignId),
    queryFn: () => campaigns.get(campaignId),
  });

  const characterOptions = (campaign?.members ?? [])
    .filter((m) => m.characterId && m.characterName)
    .map((m) => ({ characterId: m.characterId!, characterName: m.characterName! }));

  const [selectedCharacterId, setSelectedCharacterId] = useState<string>(
    defaultCharacterId ?? ''
  );

  // Once campaign loads, set a default if nothing is selected yet.
  useEffect(() => {
    if (selectedCharacterId) return;
    const first = defaultCharacterId ?? characterOptions[0]?.characterId ?? '';
    if (first) setSelectedCharacterId(first);
  }, [characterOptions, defaultCharacterId, selectedCharacterId]);

  const [history, setHistory] = useState<Turn[]>([]);
  const [stream, setStream] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [input, setInput] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Reset history when character changes so context is always consistent.
  const prevCharRef = useRef(selectedCharacterId);
  useEffect(() => {
    if (prevCharRef.current !== selectedCharacterId) {
      prevCharRef.current = selectedCharacterId;
      setHistory([]);
      setStream('');
      setStatusMsg('');
    }
  }, [selectedCharacterId]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [history, stream, statusMsg]);

  const chatMut = useMutation({
    mutationFn: async () => {
      const msg = input.trim();
      if (!msg) return;
      abortRef.current?.abort();
      abortRef.current = new AbortController();

      setStream('');
      setStatusMsg('');

      const priorTurns: ChatTurn[] = history.flatMap((t) =>
        t.role === 'timeline' ? [] : [t]
      );

      setHistory((h) => [...h, { role: 'user' as const, content: msg }]);
      setInput('');

      let acc = '';
      const pendingTimelineEvents: TimelineEntry[] = [];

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
          if (ev.type === 'timeline_event') {
            pendingTimelineEvents.push({
              role: 'timeline',
              summary: String(ev.summary ?? ''),
              category: String(ev.category ?? 'adventuring'),
              occurredAt: String(ev.occurredAt ?? ''),
            });
          }
        },
        { signal: abortRef.current.signal, characterId: selectedCharacterId || null }
      );

      setStream('');
      setStatusMsg('');
      setHistory((h) => [
        ...h,
        { role: 'assistant' as const, content: acc },
        ...pendingTimelineEvents,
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

  const selectedName =
    characterOptions.find((c) => c.characterId === selectedCharacterId)?.characterName ?? null;

  return (
    <div className={cn('flex flex-col h-full', className)}>
      {/* Character picker */}
      {characterOptions.length > 1 && (
        <div className="shrink-0 border-b border-border px-3 py-2">
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground shrink-0">Narrating for</span>
            <select
              value={selectedCharacterId}
              onChange={(e) => setSelectedCharacterId(e.target.value)}
              disabled={busy}
              className="flex-1 min-w-0 rounded-md border border-input bg-background px-2 py-1 text-sm"
            >
              {characterOptions.map((c) => (
                <option key={c.characterId} value={c.characterId}>
                  {c.characterName}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {/* Scrollable chat */}
      <div
        ref={scrollRef}
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain space-y-3 p-3 text-sm"
      >
        {history.length === 0 && !busy && (
          <p className="text-xs text-muted-foreground italic text-center pt-6 px-4">
            {selectedName
              ? `Describe what ${selectedName} does — I'll narrate it and log meaningful actions to the shared timeline.`
              : 'Select a character above, then describe what they do.'}
          </p>
        )}

        {history.map((turn, i) => {
          if (turn.role === 'timeline') {
            return (
              <div
                key={i}
                className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2"
              >
                <BookOpen className="h-3.5 w-3.5 shrink-0 text-emerald-400 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-emerald-400 mb-0.5">
                    Logged to timeline
                  </p>
                  <p className="text-xs text-foreground/90">{turn.summary}</p>
                </div>
              </div>
            );
          }

          return (
            <div
              key={i}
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
          );
        })}

        {busy && statusMsg && !stream ? (
          <p className="text-xs text-muted-foreground italic animate-pulse px-1">{statusMsg}</p>
        ) : null}

        {stream !== '' || busy ? (
          <div className="rounded-lg px-3 py-2 bg-background mr-4 border border-border">
            <MarkdownMessage content={stream} streaming={busy} />
          </div>
        ) : null}

        {chatMut.isError && (
          <p className="text-xs text-destructive px-1">
            {(chatMut.error as Error)?.message ?? 'Something went wrong.'}
          </p>
        )}
      </div>

      {/* Input */}
      <div className="shrink-0 border-t border-border p-3 space-y-2">
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={
            selectedName ? `What does ${selectedName} do?` : 'What does the character do?'
          }
          className="w-full min-h-[72px] rounded-md border border-input bg-background px-3 py-2 text-base resize-none"
          disabled={busy}
        />
        <Button
          type="button"
          className="w-full"
          disabled={busy || !input.trim() || !selectedCharacterId}
          onClick={() => chatMut.mutate()}
        >
          {busy ? (
            <>
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              Streaming…
            </>
          ) : (
            'Send'
          )}
        </Button>
      </div>
    </div>
  );
}
