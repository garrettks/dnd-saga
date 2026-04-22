'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { interactionScenes } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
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
  sceneId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function EndSceneDialog({ campaignId, sceneId, open, onOpenChange }: Props) {
  const qc = useQueryClient();
  const setDmAssistTab = useDndStore((s) => s.setDmAssistTab);
  const setAssistantOpen = useDndStore((s) => s.setAssistantOpen);
  const [summary, setSummary] = useState('');

  const endMut = useMutation({
    mutationFn: () =>
      interactionScenes.end(
        campaignId,
        sceneId,
        summary.trim() ? summary.trim() : undefined
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.interactionScenes.list(campaignId) });
      qc.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
      onOpenChange(false);
      setSummary('');
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>End scene</DialogTitle>
          <DialogDescription className="text-left text-xs leading-relaxed">
            Loot, currency, HP, conditions, and NPC disposition are updated through{' '}
            <strong className="font-medium text-foreground">DM AI → Table log</strong> (apply draft
            changes)—not through this box. Use the field below only for a short story recap on the
            timeline, or leave it blank for an automatic line.
          </DialogDescription>
        </DialogHeader>
        <textarea
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
          className="mt-2 w-full min-h-[100px] rounded-md border border-input bg-background px-3 py-2 text-sm"
          placeholder="Optional recap for the timeline (or leave blank)…"
        />
        <DialogFooter className="flex-col gap-2 sm:flex-row sm:justify-between">
          <Button
            type="button"
            variant="secondary"
            className="w-full sm:w-auto"
            onClick={() => {
              setDmAssistTab('narrate');
              setAssistantOpen(true);
              onOpenChange(false);
            }}
          >
            Open DM AI (Table log)
          </Button>
          <div className="flex w-full gap-2 justify-end sm:w-auto">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="button" disabled={endMut.isPending} onClick={() => endMut.mutate()}>
              {endMut.isPending ? 'Ending…' : 'End scene'}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
