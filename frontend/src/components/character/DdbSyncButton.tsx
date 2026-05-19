'use client';

import { Loader2, RefreshCw, Link } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { characters } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { useToast } from '@/hooks/use-toast';

interface DdbSyncButtonProps {
  campaignId: string;
  characterId: string;
  lastSyncedAt: string | null;
  ddbCharacterId: string | null;
}

function formatLastSynced(iso: string): string {
  const date = new Date(iso);
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export function DdbSyncButton({
  campaignId,
  characterId,
  lastSyncedAt,
  ddbCharacterId,
}: DdbSyncButtonProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const syncMutation = useMutation({
    mutationFn: () => characters.sync(campaignId, characterId),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.characters.detail(campaignId, characterId),
      });
      toast({ title: 'Character synced!' });
    },
    onError: () => {
      toast({
        title: 'Sync failed',
        description: 'Could not sync from D&D Beyond. Please try again.',
        variant: 'destructive',
      });
    },
  });

  if (!ddbCharacterId) {
    return (
      <div className="flex flex-col items-end gap-1">
        <Button
          variant="outline"
          size="sm"
          disabled
          className="text-muted-foreground border-muted-foreground/30 gap-1.5"
        >
          <Link className="h-3.5 w-3.5" />
          Link D&amp;D Beyond
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        variant="outline"
        size="sm"
        onClick={() => syncMutation.mutate()}
        disabled={syncMutation.isPending}
        className="gap-1.5"
      >
        {syncMutation.isPending ? (
          <>
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span className="hidden sm:inline">Syncing…</span>
          </>
        ) : (
          <>
            <RefreshCw className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Sync from D&amp;D Beyond</span>
          </>
        )}
      </Button>
      {lastSyncedAt && (
        <p className="hidden sm:block text-xs text-muted-foreground">
          Last synced: {formatLastSynced(lastSyncedAt)}
        </p>
      )}
    </div>
  );
}
