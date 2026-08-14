'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { interactionScenes, characters, npcs } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NpcEditor } from '@/components/world/NpcEditor';
import { UserPlus } from 'lucide-react';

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
  const setActiveSceneId = useDndStore((s) => s.setActiveSceneId);
  const setDmAssistTab = useDndStore((s) => s.setDmAssistTab);
  const setAssistantOpen = useDndStore((s) => s.setAssistantOpen);
  const [name, setName] = useState('');
  const [pcIds, setPcIds] = useState<string[]>([]);
  const [npcIds, setNpcIds] = useState<string[]>([]);
  const [npcEditorOpen, setNpcEditorOpen] = useState(false);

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
    onSuccess: (data) => {
      setActiveSceneId(data.sceneId);
      setDmAssistTab('narrate');
      setAssistantOpen(true);
      qc.invalidateQueries({ queryKey: queryKeys.interactionScenes.list(campaignId) });
      qc.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
      onOpenChange(false);
      setName('');
      setPcIds([]);
      setNpcIds([]);
    },
  });

  return (
    <>
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) setNpcEditorOpen(false);
      }}
    >
      <DialogContent className="sm:max-w-md max-h-[90dvh] overflow-y-auto">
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
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs font-medium text-muted-foreground">Party characters</p>
              {roster.length > 0 && (
                <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
                  <input
                    type="checkbox"
                    checked={roster.every((c) => pcIds.includes(c.characterId))}
                    onChange={() => {
                      const allSelected = roster.every((c) => pcIds.includes(c.characterId));
                      setPcIds(allSelected ? [] : roster.map((c) => c.characterId));
                    }}
                  />
                  All
                </label>
              )}
            </div>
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
            <div className="flex items-center justify-between gap-2 mb-1">
              <div className="flex items-center gap-2">
                <p className="text-xs font-medium text-muted-foreground">NPCs</p>
                {npcList.length > 0 && (
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={npcList.every((n) => npcIds.includes(n.npcId))}
                      onChange={() => {
                        const allSelected = npcList.every((n) => npcIds.includes(n.npcId));
                        setNpcIds(allSelected ? [] : npcList.map((n) => n.npcId));
                      }}
                    />
                    All
                  </label>
                )}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                onClick={() => setNpcEditorOpen(true)}
              >
                <UserPlus className="h-3.5 w-3.5 mr-1" />
                New NPC…
              </Button>
            </div>
            <ul className="space-y-1 max-h-32 overflow-y-auto">
              {npcList.length === 0 && (
                <li className="text-xs text-muted-foreground">No NPCs yet—create one above.</li>
              )}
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
    <NpcEditor
      campaignId={campaignId}
      open={npcEditorOpen}
      onOpenChange={setNpcEditorOpen}
      onSaved={(id) => {
        setNpcIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
        setNpcEditorOpen(false);
      }}
    />
    </>
  );
}
