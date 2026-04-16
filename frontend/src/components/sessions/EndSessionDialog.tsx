'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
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
import { queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';

interface Props {
  campaignId: string;
  sessionId: string;
  sessionName: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function EndSessionDialog({
  campaignId,
  sessionId,
  sessionName,
  open,
  onOpenChange,
}: Props) {
  const campaignMode = useDndStore((s) => s.campaignMode);
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);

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
      onOpenChange(false);
    },
    onError: (err: Error) => {
      setError(err.message ?? 'Failed to end session. Please try again.');
    },
  });

  function handleConfirm() {
    setError(null);
    endSession();
  }

  function handleOpenChange(value: boolean) {
    if (!isPending) {
      setError(null);
      onOpenChange(value);
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>End {displayName}?</DialogTitle>
          <DialogDescription>
            Players will be notified and a summary will begin generating.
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
            onClick={() => handleOpenChange(false)}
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
      </DialogContent>
    </Dialog>
  );
}
