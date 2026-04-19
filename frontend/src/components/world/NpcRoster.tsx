'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { npcs, locations } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { EntityDrawer } from '@/components/timeline/EntityDrawer';
import { NpcEditor } from '@/components/world/NpcEditor';
import { Plus, Swords } from 'lucide-react';

interface Props {
  campaignId: string;
  isDM: boolean;
}

function statusVariant(status: string): 'secondary' | 'outline' | 'destructive' {
  if (status === 'deceased') return 'destructive';
  if (status === 'unknown') return 'outline';
  return 'secondary';
}

export function NpcRoster({ campaignId, isDM }: Props) {
  const [drawerNpcId, setDrawerNpcId] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);

  const { data: npcList, isLoading, isError } = useQuery({
    queryKey: queryKeys.npcs.list(campaignId),
    queryFn: () => npcs.list(campaignId),
  });

  const { data: locationList } = useQuery({
    queryKey: queryKeys.locations.list(campaignId),
    queryFn: () => locations.list(campaignId),
  });

  if (isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
      </div>
    );
  }

  if (isError) {
    return <p className="text-destructive text-sm">Failed to load NPCs.</p>;
  }

  const sorted = [...(npcList ?? [])].sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium text-muted-foreground">{sorted.length} NPCs</p>
        {isDM && (
          <Button size="sm" variant="outline" onClick={() => setEditorOpen(true)}>
            <Plus className="h-4 w-4 mr-1" />
            Add NPC
          </Button>
        )}
      </div>

      {sorted.length === 0 && (
        <p className="text-sm text-muted-foreground">No NPCs yet.</p>
      )}

      <div className="divide-y divide-border rounded-lg border border-border overflow-hidden">
        {sorted.map((npc) => {
          const locationName = npc.locationId
            ? locationList?.find((l) => l.locationId === npc.locationId)?.name ?? npc.locationId
            : null;

          return (
            <button
              key={npc.npcId}
              onClick={() => setDrawerNpcId(npc.npcId)}
              className="w-full flex items-center gap-3 p-3 bg-card hover:bg-card/80 transition-colors text-left"
            >
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium truncate">{npc.name}</p>
                {locationName && (
                  <p className="text-xs text-muted-foreground truncate mt-0.5">{locationName}</p>
                )}
              </div>
              {npc.hasStatBlock && (
                <Swords size={14} className="text-destructive/80 shrink-0" aria-label="Has stat block" />
              )}
              <Badge variant={statusVariant(npc.status)} className="shrink-0 text-xs">
                {npc.status}
              </Badge>
            </button>
          );
        })}
      </div>

      {drawerNpcId && (
        <EntityDrawer
          campaignId={campaignId}
          root={
            drawerNpcId
              ? { entityType: 'npc', entityId: drawerNpcId, label: null }
              : null
          }
          open={!!drawerNpcId}
          onClose={() => setDrawerNpcId(null)}
          isDM={isDM}
        />
      )}

      {isDM && (
        <NpcEditor
          campaignId={campaignId}
          open={editorOpen}
          onOpenChange={setEditorOpen}
        />
      )}
    </div>
  );
}
