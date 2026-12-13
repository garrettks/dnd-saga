'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, MapPin, User, Eye, X } from 'lucide-react';
import { dmAi, type WorldBuildProposal } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { MarkdownMessage } from '@/components/ui/MarkdownMessage';
import { WorldBuilderEntityCard } from './WorldBuilderEntityCard';
import { LocationPickerInline } from './LocationPickerInline';
import { cn } from '@/lib/utils';

interface BuildChatTurn {
  role: 'user' | 'assistant';
  content: string;
  proposal?: WorldBuildProposal;
  showLocationPicker?: boolean;
}

type EntityHint = 'location' | 'npc' | 'location_detail';

interface Props {
  campaignId: string;
}

const HINT_CONFIG: { hint: EntityHint; label: string; Icon: React.FC<{ className?: string }> }[] = [
  { hint: 'location', label: 'Location', Icon: ({ className }) => <MapPin className={className} /> },
  { hint: 'npc', label: 'NPC', Icon: ({ className }) => <User className={className} /> },
  { hint: 'location_detail', label: 'Location Detail', Icon: ({ className }) => <Eye className={className} /> },
];

function detectLocationPickerNeeded(text: string): boolean {
  const lower = text.toLowerCase();
  return lower.includes('which location') || lower.includes('what location') || lower.includes('which existing location');
}

export function WorldBuilderTab({ campaignId }: Props) {
  const [history, setHistory] = useState<BuildChatTurn[]>([]);
  const [stream, setStream] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState('');
  const [entityHint, setEntityHint] = useState<EntityHint | undefined>(undefined);

  const pendingProposalRef = useRef<WorldBuildProposal | null>(null);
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
  }, [history, stream]);

  const sendMessage = useCallback(async (message: string, hint?: EntityHint) => {
    if (!message.trim() || busy) return;

    stickRef.current = true;
    const userTurn: BuildChatTurn = { role: 'user', content: message.trim() };
    setHistory((prev) => [...prev, userTurn]);
    setInput('');
    setBusy(true);
    setStream('');
    setStatusMsg('');
    pendingProposalRef.current = null;

    const controller = new AbortController();
    abortRef.current = controller;

    // conversationHistory = prior turns (not including the current message)
    const conversationHistory = history.map(({ role, content }) => ({ role, content }));

    let accumulatedText = '';

    try {
      await dmAi.worldBuildStream(
        campaignId,
        message.trim(),
        conversationHistory,
        hint ?? entityHint,
        (event) => {
          if (event.type === 'status' && event.message) {
            setStatusMsg(event.message);
          } else if (event.type === 'chunk' && event.text) {
            accumulatedText = event.text;
            setStream(event.text);
          } else if (event.type === 'proposal') {
            const p = event.proposal as WorldBuildProposal;
            if (p && p.kind && p.payload) {
              pendingProposalRef.current = p;
            }
          }
        },
        { signal: controller.signal }
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        accumulatedText = 'Sorry, something went wrong. Please try again.';
        setStream('');
      }
    }

    const proposal = pendingProposalRef.current;
    const showPicker = !proposal && detectLocationPickerNeeded(accumulatedText);

    setHistory((prev) => [
      ...prev,
      {
        role: 'assistant',
        content: accumulatedText,
        proposal: proposal ?? undefined,
        showLocationPicker: showPicker,
      },
    ]);
    setStream('');
    setStatusMsg('');
    setBusy(false);
    pendingProposalRef.current = null;
    abortRef.current = null;
  }, [busy, campaignId, entityHint, history]);

  function handleHintClick(hint: EntityHint) {
    setEntityHint(hint);
    const hintLabels: Record<EntityHint, string> = {
      location: 'location',
      npc: 'NPC',
      location_detail: 'location detail',
    };
    sendMessage(`I want to create a new ${hintLabels[hint]}.`, hint);
  }

  function handleLocationSelect(locationId: string, locationName: string) {
    sendMessage(`Attach it to ${locationName} — location ID: ${locationId}`);
  }

  function handleKeepGoing(proposal: WorldBuildProposal) {
    const name = typeof proposal.payload.name === 'string' ? proposal.payload.name : 'this entity';
    sendMessage(`Let's keep going and add more detail to ${name}.`);
  }

  function handleClear() {
    abortRef.current?.abort();
    setHistory([]);
    setStream('');
    setStatusMsg('');
    setBusy(false);
    setEntityHint(undefined);
    setInput('');
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage(input);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      {/* Chat scroll area */}
      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 64;
        }}
        className="min-h-0 flex-1 touch-scroll space-y-3 overflow-y-auto overscroll-contain px-3 py-3"
      >
        {history.length === 0 && !busy && (
          <div className="flex flex-col items-center justify-center h-full gap-4 text-center py-8">
            <p className="text-sm text-muted-foreground">
              Describe what you want to build, or pick a type to get started.
            </p>
            <div className="flex gap-2 flex-wrap justify-center">
              {HINT_CONFIG.map(({ hint, label, Icon }) => (
                <button
                  key={hint}
                  onClick={() => handleHintClick(hint)}
                  className="inline-flex items-center gap-1.5 rounded-md border bg-muted/50 px-3 py-1.5 text-xs font-medium hover:bg-muted transition-colors"
                >
                  <Icon className="h-3.5 w-3.5" />
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}

        {history.map((turn, i) => (
          <div key={i}>
            {turn.role === 'user' ? (
              <div className="flex justify-end">
                <div className="max-w-[85%] rounded-lg bg-muted px-3 py-2 text-sm">
                  {turn.content}
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-1">
                <div className="max-w-[95%] rounded-lg border px-3 py-2 text-sm">
                  <MarkdownMessage content={turn.content} streaming={false} />
                </div>
                {turn.showLocationPicker && (
                  <LocationPickerInline
                    campaignId={campaignId}
                    onSelect={handleLocationSelect}
                  />
                )}
                {turn.proposal && (
                  <WorldBuilderEntityCard
                    proposal={turn.proposal}
                    campaignId={campaignId}
                    onCreated={() => {}}
                    onKeepGoing={() => handleKeepGoing(turn.proposal!)}
                    disabled={busy}
                  />
                )}
              </div>
            )}
          </div>
        ))}

        {/* Streaming response */}
        {busy && (
          <div className="flex flex-col gap-1">
            {statusMsg && (
              <p className="text-xs text-muted-foreground px-1">{statusMsg}</p>
            )}
            {stream ? (
              <div className="max-w-[95%] rounded-lg border px-3 py-2 text-sm">
                <MarkdownMessage content={stream} streaming />
              </div>
            ) : (
              <div className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
                <Loader2 className="h-3 w-3 animate-spin" />
                {statusMsg || 'Thinking…'}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Entity hint chips (shown after first message) */}
      {history.length > 0 && (
        <div className="px-3 pb-1 flex gap-1.5 flex-wrap">
          {HINT_CONFIG.map(({ hint, label, Icon }) => (
            <button
              key={hint}
              onClick={() => handleHintClick(hint)}
              disabled={busy}
              className={cn(
                'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs hover:bg-muted transition-colors disabled:opacity-40',
                entityHint === hint ? 'bg-muted border-foreground/30' : 'bg-background'
              )}
            >
              <Icon className="h-3 w-3" />
              {label}
            </button>
          ))}
          <button
            onClick={handleClear}
            disabled={busy}
            className="ml-auto inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-40"
          >
            <X className="h-3 w-3" />
            Clear
          </button>
        </div>
      )}

      {/* Input area */}
      <div className="border-t px-3 py-2">
        <div className="flex gap-2 items-end">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={busy}
            placeholder={
              entityHint === 'location' ? 'Describe a location…'
              : entityHint === 'npc' ? 'Describe an NPC…'
              : entityHint === 'location_detail' ? 'Describe a detail to discover…'
              : 'What do you want to build?'
            }
            rows={2}
            className="flex-1 resize-none rounded-md border bg-transparent px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring disabled:opacity-50"
          />
          <Button
            size="sm"
            onClick={() => sendMessage(input)}
            disabled={busy || !input.trim()}
            className="shrink-0"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Send'}
          </Button>
        </div>
      </div>
    </div>
  );
}
