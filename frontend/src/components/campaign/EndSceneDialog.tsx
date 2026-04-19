'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { interactionScenes } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import {
  Dialog,
  DialogContent,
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
  const [summary, setSummary] = useState('');

  const endMut = useMutation({
    mutationFn: () => interactionScenes.end(campaignId, sceneId, summary.trim()),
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
        </DialogHeader>
        <textarea
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
          className="mt-2 w-full min-h-[100px] rounded-md border border-input bg-background px-3 py-2 text-sm"
          placeholder="Final summary for the timeline…"
        />
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={!summary.trim() || endMut.isPending}
            onClick={() => endMut.mutate()}
          >
            End scene
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
