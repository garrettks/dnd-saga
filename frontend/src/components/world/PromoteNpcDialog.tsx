'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { campaigns, npcs } from '@/lib/api';
import type { Member } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';

interface Props {
  campaignId: string;
  npcId: string | null;
  npcName?: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPromoted?: (result: { characterId: string; assignedUserId: string | null }) => void;
}

export function PromoteNpcDialog({
  campaignId,
  npcId,
  npcName,
  open,
  onOpenChange,
  onPromoted,
}: Props) {
  const queryClient = useQueryClient();
  const [assignedUserId, setAssignedUserId] = useState('');

  const { data: campaign } = useQuery({
    queryKey: queryKeys.campaigns.detail(campaignId),
    queryFn: () => campaigns.get(campaignId),
    enabled: open && !!campaignId,
  });

  const players: Member[] =
    campaign?.members.filter((m) => m.role === 'player') ?? [];

  const promoteMutation = useMutation({
    mutationFn: () =>
      npcs.promoteToParty(
        campaignId,
        npcId!,
        assignedUserId ? assignedUserId : null
      ),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.npcs.list(campaignId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.npcs.detail(campaignId, npcId!) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.characters.list(campaignId) });
      onPromoted?.(result as { characterId: string; assignedUserId: string | null });
      setAssignedUserId('');
      onOpenChange(false);
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setAssignedUserId('');
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Promote to party</DialogTitle>
          <DialogDescription>
            {npcName
              ? `Add ${npcName} as a party companion with a full character sheet.`
              : 'Add this NPC as a party companion with a full character sheet.'}{' '}
            Optionally assign a player who can roll and act for them in combat.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2 py-2">
          <label
            className="text-xs font-medium text-muted-foreground"
            htmlFor="promote-assign-player"
          >
            Assigned player
          </label>
          <select
            id="promote-assign-player"
            value={assignedUserId}
            onChange={(e) => setAssignedUserId(e.target.value)}
            className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground"
          >
            <option value="">DM only</option>
            {players.map((player) => (
              <option key={player.userId} value={player.userId}>
                {player.displayName}
              </option>
            ))}
          </select>
        </div>

        {promoteMutation.isError && (
          <p className="text-xs text-destructive">Failed to promote NPC. Try again.</p>
        )}

        <DialogFooter className="gap-2 sm:gap-0">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={promoteMutation.isPending}
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={() => promoteMutation.mutate()}
            disabled={!npcId || promoteMutation.isPending}
          >
            {promoteMutation.isPending ? 'Promoting…' : 'Promote'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
