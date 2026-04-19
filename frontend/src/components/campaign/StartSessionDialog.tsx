'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { sessions } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import type { Member } from '@/lib/api';

interface Props {
  campaignId: string;
  members: Member[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function StartSessionDialog({ campaignId, members, open, onOpenChange }: Props) {
  const [sessionName, setSessionName] = useState('');

  const mutation = useMutation({
    mutationFn: () => sessions.create(campaignId, sessionName.trim() || undefined),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sessions.list(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.campaigns.detail(campaignId) });
      setSessionName('');
      onOpenChange(false);
    },
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    mutation.mutate();
  }

  const players = members.filter((m) => m.role === 'player');
  const unlinkedPlayers = players.filter((m) => !m.characterId);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-display text-lg tracking-wide">
            Start New Session
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4 py-2">
          <div className="rounded-md border border-border bg-muted/40 p-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Readiness Check</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {unlinkedPlayers.length === 0
                ? 'All players have linked characters.'
                : `${unlinkedPlayers.length} player${unlinkedPlayers.length > 1 ? 's' : ''} still need a linked character.`}
            </p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="session-name" className="text-sm font-medium text-foreground">
              Session Name{' '}
              <span className="text-muted-foreground font-normal">(optional)</span>
            </label>
            <input
              id="session-name"
              type="text"
              value={sessionName}
              onChange={(e) => setSessionName(e.target.value)}
              placeholder="e.g. The Mines of Madness"
              disabled={mutation.isPending}
              className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>

          {mutation.isError && (
            <p className="text-sm text-destructive">
              Failed to start session. Please try again.
            </p>
          )}

          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
              disabled={mutation.isPending}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={mutation.isPending}>
              {mutation.isPending ? 'Starting…' : 'Begin Session'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
