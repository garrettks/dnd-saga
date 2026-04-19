'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { members } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';

interface Props {
  campaignId: string;
  userId: string;
  displayName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ImportCharacterDialog({
  campaignId,
  userId,
  displayName,
  open,
  onOpenChange,
}: Props) {
  const [url, setUrl] = useState('');

  // The DM-side dialog does not surface the inventory import picker yet.
  // Imports require ownership of the source character, so the player who owns
  // the link is the natural place to choose the source. The API supports an
  // `importFromCharacterId` option here for a future DM-driven flow.
  const linkMutation = useMutation({
    mutationFn: (ddbUrl: string) => members.linkCharacter(campaignId, userId, ddbUrl),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.campaigns.members(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.campaigns.detail(campaignId) });
      onOpenChange(false);
      setUrl('');
    },
  });

  function handleClose(open: boolean) {
    if (!open) {
      setUrl('');
      linkMutation.reset();
    }
    onOpenChange(open);
  }

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Link D&D Beyond Character for {displayName}</DialogTitle>
          <DialogDescription>
            Paste the character&apos;s D&D Beyond URL. The character data will be fetched
            automatically and can be re-synced any time.
          </DialogDescription>
        </DialogHeader>

        <input
          type="url"
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
          placeholder="https://www.dndbeyond.com/characters/12345678"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          disabled={linkMutation.isPending}
        />

        {linkMutation.isError && (
          <p className="text-xs text-destructive">
            {linkMutation.error instanceof Error
              ? linkMutation.error.message
              : 'Failed to link character. Check the URL and try again.'}
          </p>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={() => handleClose(false)} disabled={linkMutation.isPending}>
            Cancel
          </Button>
          <Button
            onClick={() => linkMutation.mutate(url.trim())}
            disabled={!url.trim() || linkMutation.isPending}
          >
            {linkMutation.isPending ? 'Fetching…' : 'Link Character'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
