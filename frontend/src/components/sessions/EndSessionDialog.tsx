'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { AlertTriangle, Sparkles } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { sessions } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';

interface Props {
  campaignId: string;
  sessionId: string;
  sessionName: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isDm?: boolean;
}

export function EndSessionDialog({
  campaignId,
  sessionId,
  sessionName,
  open,
  onOpenChange,
  isDm = false,
}: Props) {
  const campaignMode = useDndStore((s) => s.campaignMode);
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState<'confirm' | 'recap'>('confirm');
  const [recapText, setRecapText] = useState('');
  const [generating, setGenerating] = useState(false);

  const displayName = sessionName ?? 'this session';

  const { mutate: endSession, isPending } = useMutation({
    mutationFn: () => sessions.end(campaignId, sessionId),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.sessions.list(campaignId),
      });
      queryClient.invalidateQueries({
        queryKey: queryKeys.campaigns.detail(campaignId),
      });
      if (isDm) {
        setPhase('recap');
      } else {
        onOpenChange(false);
        setPhase('confirm');
      }
    },
    onError: (err: Error) => {
      setError(err.message ?? 'Failed to end session. Please try again.');
    },
  });

  const { mutate: saveSummary, isPending: saving } = useMutation({
    mutationFn: () => sessions.patchSummary(campaignId, sessionId, recapText.trim()),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sessions.list(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.sessions.detail(campaignId, sessionId) });
      handleClose(false);
    },
    onError: (err: Error) => {
      setError(err.message ?? 'Failed to save summary.');
    },
  });

  function handleClose(value: boolean) {
    if (generating) return;
    if (!value) {
      setPhase('confirm');
      setRecapText('');
      setError(null);
    }
    onOpenChange(value);
  }

  function handleConfirm() {
    setError(null);
    endSession();
  }

  async function handleGenerateRecap() {
    setError(null);
    setGenerating(true);
    setRecapText('');
    try {
      await sessions.recapStream(
        campaignId,
        sessionId,
        (ev) => {
          if (ev.type === 'chunk' && typeof ev.text === 'string') {
            setRecapText((t) => t + ev.text);
          }
          if (ev.type === 'error') {
            setError(typeof ev.message === 'string' ? ev.message : 'Recap failed');
          }
        },
        { persist: false }
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Recap failed');
    } finally {
      setGenerating(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-md max-h-[90dvh] overflow-y-auto">
        {phase === 'confirm' ? (
          <>
            <DialogHeader>
              <DialogTitle>End {displayName}?</DialogTitle>
              <DialogDescription>
                Players will be notified
                {isDm ? ', then you can generate a session recap.' : '.'}
              </DialogDescription>
            </DialogHeader>

            {campaignMode === 'combat' && (
              <div className="flex items-start gap-3 rounded-lg border border-yellow-700 bg-yellow-950/40 px-4 py-3">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-yellow-400" />
                <p className="text-sm text-yellow-300">
                  An encounter is still active. End the encounter first, or end the
                  session anyway.
                </p>
              </div>
            )}

            {error && (
              <p className="text-sm text-destructive">{error}</p>
            )}

            <DialogFooter className="gap-2 sm:gap-0">
              <Button
                variant="outline"
                onClick={() => handleClose(false)}
                disabled={isPending}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                onClick={handleConfirm}
                disabled={isPending}
              >
                {isPending ? 'Ending…' : 'End Session'}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Session recap</DialogTitle>
              <DialogDescription>
                Generate an AI draft from this session&apos;s public timeline, then edit and save.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-3">
              <Button
                type="button"
                variant="secondary"
                className="w-full gap-2"
                onClick={() => void handleGenerateRecap()}
                disabled={generating}
              >
                <Sparkles className="h-4 w-4" />
                {generating ? 'Generating…' : 'Generate recap with AI'}
              </Button>
              <textarea
                value={recapText}
                onChange={(e) => setRecapText(e.target.value)}
                placeholder="Recap appears here — or write your own."
                rows={10}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm min-h-[160px]"
              />
            </div>

            {error && (
              <p className="text-sm text-destructive">{error}</p>
            )}

            <DialogFooter className="flex-col sm:flex-row gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => handleClose(false)}
                disabled={saving || generating}
              >
                Skip
              </Button>
              <Button
                type="button"
                onClick={() => saveSummary()}
                disabled={saving || !recapText.trim()}
              >
                {saving ? 'Saving…' : 'Save summary'}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
