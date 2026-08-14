'use client';

import { useEffect, useMemo, useState } from 'react';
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
import { NpcEditor } from '@/components/world/NpcEditor';
import { MessageCircle, UserPlus } from 'lucide-react';

interface Props {
  campaignId: string;
  sceneId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function participantKey(participantType: 'character' | 'npc', participantId: string): string {
  return `${participantType}:${participantId}`;
}

function keyToParticipant(key: string): { participantType: 'character' | 'npc'; participantId: string } {
  const sep = key.indexOf(':');
  return {
    participantType: key.slice(0, sep) as 'character' | 'npc',
    participantId: key.slice(sep + 1),
  };
}

export function ActiveSceneDialog({ campaignId, sceneId, open, onOpenChange }: Props) {
  const qc = useQueryClient();
  const setActiveSceneId = useDndStore((s) => s.setActiveSceneId);
  const setDmAssistTab = useDndStore((s) => s.setDmAssistTab);
  const setAssistantOpen = useDndStore((s) => s.setAssistantOpen);

  const [pcIds, setPcIds] = useState<string[]>([]);
  const [npcIds, setNpcIds] = useState<string[]>([]);
  const [npcEditorOpen, setNpcEditorOpen] = useState(false);

  const { data, isLoading } = useQuery({
    queryKey: ['interactionScene', campaignId, sceneId],
    queryFn: () => interactionScenes.get(campaignId, sceneId),
    enabled: open && !!sceneId,
  });

  useEffect(() => {
    if (!open || !data?.participants) return;
    const pcs: string[] = [];
    const npcs_: string[] = [];
    for (const p of data.participants) {
      if (p.participantType === 'character') pcs.push(p.participantId);
      else npcs_.push(p.participantId);
    }
    setPcIds(pcs);
    setNpcIds(npcs_);
  }, [open, data?.participants]);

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

  const initialKeys = useMemo(() => {
    if (!data?.participants) return new Set<string>();
    return new Set(
      data.participants.map((p) => participantKey(p.participantType, p.participantId))
    );
  }, [data?.participants]);

  const saveMut = useMutation({
    mutationFn: async () => {
      const next = new Set([
        ...pcIds.map((id) => participantKey('character', id)),
        ...npcIds.map((id) => participantKey('npc', id)),
      ]);
      const remove: Array<{ participantType: 'character' | 'npc'; participantId: string }> = [];
      const add: Array<{ participantType: 'character' | 'npc'; participantId: string }> = [];
      for (const key of initialKeys) {
        if (!next.has(key)) remove.push(keyToParticipant(key));
      }
      for (const key of next) {
        if (!initialKeys.has(key)) add.push(keyToParticipant(key));
      }
      if (add.length || remove.length) {
        await interactionScenes.updateParticipants(campaignId, sceneId, { add, remove });
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['interactionScene', campaignId, sceneId] });
      qc.invalidateQueries({ queryKey: queryKeys.interactionScenes.list(campaignId) });
    },
  });

  function openAssistant() {
    setActiveSceneId(sceneId);
    setDmAssistTab('narrate');
    setAssistantOpen(true);
    onOpenChange(false);
  }

  const scene = data?.scene;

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
          <DialogTitle>Interaction scene</DialogTitle>
        </DialogHeader>

        {isLoading || !scene ? (
          <p className="text-sm text-muted-foreground py-2">Loading…</p>
        ) : (
          <div className="space-y-3 pt-1">
            <div>
              <p className="text-sm font-medium">{scene.name}</p>
              <p className="text-[11px] text-muted-foreground">
                Started {new Date(scene.startedAt).toLocaleString()}
              </p>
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

            <Button
              type="button"
              variant="secondary"
              className="w-full h-9 text-xs gap-2"
              onClick={openAssistant}
            >
              <MessageCircle className="h-4 w-4 shrink-0" />
              Open DM assistant (Table log)
            </Button>
          </div>
        )}

        <DialogFooter className="gap-2 sm:gap-0">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button
            type="button"
            disabled={saveMut.isPending || !scene}
            onClick={() => saveMut.mutate()}
          >
            Save participants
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
