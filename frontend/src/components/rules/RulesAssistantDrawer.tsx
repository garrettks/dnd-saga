'use client';

import { useState, useRef, useEffect, KeyboardEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Send } from 'lucide-react';
import { motion } from 'framer-motion';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { rules, ApiError } from '@/lib/api';
import { useDndStore } from '@/store';

// ---- Types ------------------------------------------------------------------

interface RulesMessage {
  role: 'user' | 'assistant';
  content: string;
  citations?: object[];
}

export interface RulesAssistantDrawerProps {
  open: boolean;
  onClose: () => void;
  characterId?: string;
}

// ---- Thinking indicator ------------------------------------------------------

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

// ---- Message bubble ---------------------------------------------------------

function MessageBubble({ message }: { message: RulesMessage }) {
  const isUser = message.role === 'user';

  return (
    <div className={['flex flex-col gap-1.5', isUser ? 'items-end' : 'items-start'].join(' ')}>
      <div
        className={[
          'px-4 py-3 text-sm leading-relaxed',
          isUser
            ? 'bg-muted rounded-2xl rounded-br-sm ml-auto max-w-[80%] text-foreground'
            : 'bg-card border border-border rounded-2xl rounded-bl-sm mr-auto max-w-[80%] text-foreground',
        ].join(' ')}
      >
        {message.content}
      </div>
      {!isUser && message.citations && message.citations.length > 0 && (
        <div className="flex flex-wrap gap-1 mr-auto max-w-[80%] px-1">
          {message.citations.map((citation, i) => (
            <Badge
              key={i}
              variant="outline"
              className="text-[10px] text-muted-foreground border-border cursor-default"
            >
              {typeof citation === 'object' && citation !== null && 'name' in citation
                ? String((citation as Record<string, unknown>).name)
                : `Source ${i + 1}`}
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- Main component ---------------------------------------------------------

const RATE_LIMIT = 20;
const RATE_LIMIT_MESSAGE = "You've reached the rules lookup limit for this session";

export function RulesAssistantDrawer({ open, onClose, characterId }: RulesAssistantDrawerProps) {
  const activeCampaignId = useDndStore((s) => s.activeCampaignId);
  const [messages, setMessages] = useState<RulesMessage[]>([]);
  const [input, setInput] = useState('');
  const [queryCount, setQueryCount] = useState(0);
  const [rateLimited, setRateLimited] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const isAtLimit = rateLimited || queryCount >= RATE_LIMIT;

  const mutation = useMutation({
    mutationFn: (question: string) =>
      rules.assistant(question, characterId, activeCampaignId ?? undefined),
    onSuccess: (data) => {
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', content: data.answer, citations: data.citations },
      ]);
      setQueryCount((c) => c + 1);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 429) {
        setRateLimited(true);
        setMessages((prev) => [
          ...prev,
          { role: 'assistant', content: RATE_LIMIT_MESSAGE },
        ]);
      } else {
        setMessages((prev) => [
          ...prev,
          { role: 'assistant', content: 'Something went wrong. Please try again.' },
        ]);
      }
    },
  });

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, mutation.isPending]);

  function handleSubmit() {
    const trimmed = input.trim();
    if (!trimmed || isAtLimit || mutation.isPending) return;
    setMessages((prev) => [...prev, { role: 'user', content: trimmed }]);
    setInput('');
    mutation.mutate(trimmed);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  }

  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()}>
      <SheetContent side="right" className="flex flex-col p-0 w-[420px] sm:max-w-[420px]">
        <SheetHeader className="shrink-0 px-6 pt-6 pb-4 border-b border-border">
          <SheetTitle>Rules Assistant</SheetTitle>
          <SheetDescription>
            Ask any D&amp;D 5e rules question. Answers are AI-generated.
          </SheetDescription>
        </SheetHeader>

        {/* Message list */}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3">
          {messages.length === 0 && (
            <p className="text-sm text-muted-foreground text-center py-8">
              Ask a rules question to get started.
            </p>
          )}
          {messages.map((msg, i) => (
            <MessageBubble key={i} message={msg} />
          ))}
          {mutation.isPending && (
            <div className="bg-card border border-border rounded-2xl rounded-bl-sm mr-auto">
              <ThinkingDots />
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        {/* Rate limit banner */}
        {isAtLimit && (
          <div className="shrink-0 px-4 pb-2">
            <p className="text-xs text-amber-400 bg-amber-950/30 border border-amber-800/50 rounded px-3 py-2 text-center">
              {RATE_LIMIT_MESSAGE}
            </p>
          </div>
        )}

        {/* Input area */}
        <div className="shrink-0 border-t border-border px-4 py-4 flex items-end gap-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={isAtLimit ? 'Query limit reached' : 'Ask a rules question…'}
            disabled={isAtLimit || mutation.isPending}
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
            disabled={isAtLimit || mutation.isPending || !input.trim()}
            className="h-10 w-10 shrink-0"
          >
            <Send className="h-4 w-4" />
            <span className="sr-only">Send</span>
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
