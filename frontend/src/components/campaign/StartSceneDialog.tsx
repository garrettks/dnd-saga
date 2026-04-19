'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { interactionScenes, characters, npcs } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

interface Props {
  campaignId: string;
  sessionId: string | null;
  defaultLocationId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function StartSceneDialog({
  campaignId,
  sessionId,
  defaultLocationId,
  open,
  onOpenChange,
}: Props) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [pcIds, setPcIds] = useState<string[]>([]);
  const [npcIds, setNpcIds] = useState<string[]>([]);

  const { data: roster = [] } = useQuery({
    queryKey: queryKeys.characters.list(campaignId),
    queryFn: () => characters.list(campaignId),
    enabled: open,
  });

  const { data: npcList = [] } = useQuery({
    queryKey: queryKeys.npcs.list(campaignId),
    queryFn: () => npcs.list(campaignId),
    enabled: open,
  });

  const createMut = useMutation({
    mutationFn: () =>
      interactionScenes.create(campaignId, {
        sessionId: sessionId ?? undefined,
        locationId: defaultLocationId ?? undefined,
        name: name.trim(),
        participants: [
          ...pcIds.map((participantId) => ({
            participantType: 'character' as const,
            participantId,
          })),
          ...npcIds.map((participantId) => ({
            participantType: 'npc' as const,
            participantId,
          })),
        ],
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.interactionScenes.list(campaignId) });
      qc.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
      onOpenChange(false);
      setName('');
      setPcIds([]);
      setNpcIds([]);
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Start interaction scene</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 pt-1">
          <div>
            <label className="text-xs font-medium text-muted-foreground">Scene name</label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1"
              placeholder="Bargaining with the shop owner"
            />
          </div>
          <div>
            <p className="text-xs font-medium text-muted-foreground mb-2">Party characters</p>
            <ul className="space-y-1 max-h-32 overflow-y-auto">
              {roster.map((c) => (
                <li key={c.characterId} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={pcIds.includes(c.characterId)}
                    onChange={() =>
                      setPcIds((prev) =>
                        prev.includes(c.characterId)
                          ? prev.filter((id) => id !== c.characterId)
                          : [...prev, c.characterId]
                      )
                    }
                  />
                  {c.name}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <p className="text-xs font-medium text-muted-foreground mb-2">NPCs</p>
            <ul className="space-y-1 max-h-32 overflow-y-auto">
              {npcList.map((n) => (
                <li key={n.npcId} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={npcIds.includes(n.npcId)}
                    onChange={() =>
                      setNpcIds((prev) =>
                        prev.includes(n.npcId)
                          ? prev.filter((id) => id !== n.npcId)
                          : [...prev, n.npcId]
                      )
                    }
                  />
                  {n.name}
                </li>
              ))}
            </ul>
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={!name.trim() || createMut.isPending}
            onClick={() => createMut.mutate()}
          >
            Start scene
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
