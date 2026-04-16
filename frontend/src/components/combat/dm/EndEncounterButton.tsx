'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from '@/components/ui/dialog';
import { Flag } from 'lucide-react';

interface EndEncounterButtonProps {
  campaignId: string;
  encounterId: string;
}

export function EndEncounterButton({ campaignId, encounterId }: EndEncounterButtonProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const setMode = useDndStore((s) => s.setMode);

  const endMutation = useMutation({
    mutationFn: () => encounters.end(campaignId, encounterId),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.all(campaignId),
      });
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
      setMode('exploration', null);
      setConfirmOpen(false);
    },
  });

  return (
    <>
      <Button
        variant="destructive"
        size="sm"
        className="w-full"
        onClick={() => setConfirmOpen(true)}
      >
        <Flag size={14} className="mr-1.5" />
        End Encounter
      </Button>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>End Encounter?</DialogTitle>
            <DialogDescription>
              This will end the combat encounter for all players. This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setConfirmOpen(false)}
              disabled={endMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => endMutation.mutate()}
              disabled={endMutation.isPending}
            >
              {endMutation.isPending ? 'Ending…' : 'End Encounter'}
            </Button>
          </DialogFooter>
          {endMutation.isError && (
            <p className="text-xs text-red-400 text-center mt-1">
              Failed to end encounter. Try again.
            </p>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
