'use client';

import { useState, useRef, useEffect, KeyboardEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Send } from 'lucide-react';
import { motion } from 'framer-motion';
import { Button } from '@/components/ui/button';
import { rules, ApiError } from '@/lib/api';

// ---- Types ------------------------------------------------------------------

interface QueryMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface DmQueryModeProps {
  campaignId: string;
}

// ---- Thinking indicator -----------------------------------------------------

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

function QueryBubble({ message }: { message: QueryMessage }) {
  const isUser = message.role === 'user';

  if (isUser) {
    return (
      <div className="flex flex-col items-end gap-0.5">
        <span className="text-[10px] text-amber-500/70 font-medium tracking-wide uppercase pr-1">
          You asked:
        </span>
        <div className="bg-amber-950/30 border border-amber-800/50 rounded-2xl rounded-br-sm px-4 py-3 ml-auto max-w-[80%] text-sm text-foreground leading-relaxed">
          {message.content}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-start gap-0.5">
      <span className="text-[10px] text-zinc-500 font-medium tracking-wide uppercase pl-1">
        Campaign records:
      </span>
      <div className="bg-zinc-800/60 rounded-2xl rounded-bl-sm px-4 py-3 mr-auto max-w-[80%] text-sm text-foreground leading-relaxed">
        {message.content}
      </div>
    </div>
  );
}

// ---- Main component ---------------------------------------------------------

const RATE_LIMIT = 20;
const RATE_LIMIT_MESSAGE = "You've reached the rules lookup limit for this session";

export function DmQueryMode({ campaignId }: DmQueryModeProps) {
  const [messages, setMessages] = useState<QueryMessage[]>([]);
  const [input, setInput] = useState('');
  const [queryCount, setQueryCount] = useState(0);
  const [rateLimited, setRateLimited] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const isAtLimit = rateLimited || queryCount >= RATE_LIMIT;

  const mutation = useMutation({
    mutationFn: (question: string) =>
      rules.assistant(question, undefined, campaignId),
    onSuccess: (data) => {
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', content: data.answer },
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
    <div className="flex flex-col h-full">
      {/* Mode header */}
      <div className="shrink-0 px-4 pt-3 pb-2 border-b border-border">
        <p className="text-xs text-muted-foreground leading-relaxed">
          <span className="font-semibold text-amber-400">Query Mode</span>
          {' '}— Ask questions about your campaign history. Responses are not recorded.
        </p>
      </div>

      {/* Message list */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {messages.length === 0 && (
          <p className="text-sm text-muted-foreground text-center py-6">
            Query your campaign records. Nothing you ask here is saved.
          </p>
        )}
        {messages.map((msg, i) => (
          <QueryBubble key={i} message={msg} />
        ))}
        {mutation.isPending && (
          <div className="flex flex-col items-start gap-0.5">
            <span className="text-[10px] text-zinc-500 font-medium tracking-wide uppercase pl-1">
              Campaign records:
            </span>
            <div className="bg-zinc-800/60 rounded-2xl rounded-bl-sm mr-auto">
              <ThinkingDots />
            </div>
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
          placeholder={
            isAtLimit
              ? 'Query limit reached'
              : 'Ask about campaign history, NPCs, locations…'
          }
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
          <span className="sr-only">Send query</span>
        </Button>
      </div>
    </div>
  );
}
