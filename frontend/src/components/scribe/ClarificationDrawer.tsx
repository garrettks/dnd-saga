'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { scribe } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { toast } from '@/hooks/use-toast';

interface ClarificationDrawerProps {
  open: boolean;
  onClose: () => void;
  campaignId: string;
  entryId: string;
  originalText: string;
  question: string;
}

export function ClarificationDrawer({
  open,
  onClose,
  campaignId,
  entryId,
  originalText,
  question,
}: ClarificationDrawerProps) {
  const queryClient = useQueryClient();
  const [response, setResponse] = useState('');

  function invalidateAndClose() {
    void queryClient.invalidateQueries({
      queryKey: queryKeys.scribe.mine(campaignId),
    });
    onClose();
  }

  const answerMutation = useMutation({
    mutationFn: () => scribe.resolve(campaignId, entryId, 'answer', response.trim()),
    onSuccess: () => {
      toast({ title: 'Response submitted.' });
      invalidateAndClose();
    },
    onError: () => {
      toast({ title: 'Failed to submit response', variant: 'destructive' });
    },
  });

  const skipMutation = useMutation({
    mutationFn: () => scribe.resolve(campaignId, entryId, 'skip'),
    onSuccess: () => {
      toast({ title: 'Entry skipped.' });
      invalidateAndClose();
    },
    onError: () => {
      toast({ title: 'Failed to skip entry', variant: 'destructive' });
    },
  });

  const isPending = answerMutation.isPending || skipMutation.isPending;

  return (
    <Sheet open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <SheetContent side="bottom" className="max-h-[85vh] overflow-y-auto rounded-t-2xl">
        <SheetHeader className="mb-4">
          <SheetTitle>Clarification Needed</SheetTitle>
          <SheetDescription>The scribe has a follow-up question about your entry.</SheetDescription>
        </SheetHeader>

        {/* Original text */}
        <div className="mb-4">
          <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">
            Original Entry
          </h3>
          <div className="rounded-lg border border-border bg-muted/30 px-3 py-2.5">
            <p className="text-sm text-foreground leading-relaxed">{originalText}</p>
          </div>
        </div>

        {/* Question */}
        <div className="mb-4">
          <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">
            Question
          </h3>
          <div className="rounded-lg border border-amber-800/50 bg-amber-950/30 px-3 py-2.5">
            <p className="text-sm text-amber-200 leading-relaxed">{question}</p>
          </div>
        </div>

        {/* Response input */}
        <div className="mb-4">
          <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block mb-1.5">
            Your Response
          </label>
          <textarea
            value={response}
            onChange={(e) => setResponse(e.target.value)}
            placeholder="Clarify your entry…"
            disabled={isPending}
            className={[
              'w-full resize-none rounded-lg border border-border bg-muted/30',
              'px-3 py-2.5 text-sm text-foreground leading-relaxed',
              'placeholder:text-muted-foreground',
              'focus:outline-none focus:ring-2 focus:ring-ring',
              'min-h-[120px]',
              isPending ? 'opacity-50' : '',
            ].join(' ')}
          />
        </div>

        {/* Actions */}
        <div className="flex gap-2">
          <Button
            className="flex-1"
            disabled={isPending || !response.trim()}
            onClick={() => answerMutation.mutate()}
          >
            {answerMutation.isPending ? 'Submitting…' : 'Submit'}
          </Button>
          <Button
            variant="outline"
            disabled={isPending}
            onClick={() => skipMutation.mutate()}
          >
            {skipMutation.isPending ? 'Skipping…' : 'Skip'}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
