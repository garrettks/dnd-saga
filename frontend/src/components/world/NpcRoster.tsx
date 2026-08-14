'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { npcs, locations, factions } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { EntityDrawer } from '@/components/timeline/EntityDrawer';
import { NpcEditor } from '@/components/world/NpcEditor';
import { PromoteNpcDialog } from '@/components/world/PromoteNpcDialog';
import { Pencil, Plus, Swords, UserPlus } from 'lucide-react';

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
  const [editingNpcId, setEditingNpcId] = useState<string | null>(null);
  const [promoteNpcId, setPromoteNpcId] = useState<string | null>(null);
  const [promoteNpcName, setPromoteNpcName] = useState<string | null>(null);

  const { data: editingNpc } = useQuery({
    queryKey: queryKeys.npcs.detail(campaignId, editingNpcId!),
    queryFn: () => npcs.get(campaignId, editingNpcId!),
    enabled: editorOpen && !!editingNpcId,
  });

  const { data: npcList, isLoading, isError } = useQuery({
    queryKey: queryKeys.npcs.list(campaignId),
    queryFn: () => npcs.list(campaignId),
  });

  const { data: locationList } = useQuery({
    queryKey: queryKeys.locations.list(campaignId),
    queryFn: () => locations.list(campaignId),
  });

  const { data: factionList } = useQuery({
    queryKey: queryKeys.factions.list(campaignId),
    queryFn: () => factions.list(campaignId),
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

  const editorInitial =
    editingNpcId && editingNpc
      ? {
          npcId: editingNpc.npcId,
          name: editingNpc.name,
          status: editingNpc.status,
          description: (editingNpc as { description?: string | null }).description ?? '',
          notes: (editingNpc as { notes?: string | null }).notes ?? '',
          dmNotes: (editingNpc as { dmNotes?: string | null }).dmNotes ?? '',
          factionId: editingNpc.factionId,
          locationId: editingNpc.locationId,
          statBlockSource: editingNpc.statBlockSource ?? null,
          statBlockRef: editingNpc.statBlockRef ?? null,
          statBlockProfile:
            (editingNpc as { statBlockProfile?: Record<string, unknown> | null }).statBlockProfile ??
            null,
          showInWorldRoster: editingNpc.showInWorldRoster ?? false,
          travelsWithParty: editingNpc.travelsWithParty ?? false,
          linkedCharacterId: editingNpc.linkedCharacterId ?? null,
        }
      : undefined;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-muted-foreground">
          {sorted.length} {isDM ? 'NPCs (DM library)' : 'NPCs'}
        </p>
        {isDM && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setEditingNpcId(null);
              setEditorOpen(true);
            }}
          >
            <Plus className="h-4 w-4 mr-1" />
            Add NPC
          </Button>
        )}
      </div>

      {sorted.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {isDM ? 'No NPCs yet. Add one here, from Settings, or when starting an interaction scene.' : 'No NPCs in the journal yet.'}
        </p>
      )}

      <div className="divide-y divide-border rounded-lg border border-border overflow-hidden">
        {sorted.map((npc) => {
          const locationName = npc.locationId
            ? locationList?.find((l) => l.locationId === npc.locationId)?.name ?? npc.locationId
            : null;
          const factionName = npc.factionId
            ? factionList?.find((f) => f.factionId === npc.factionId)?.name ?? null
            : null;

          const hidden =
            isDM && !npc.showInWorldRoster && !npc.travelsWithParty;
          const party = !!npc.travelsWithParty;

          return (
            <div
              key={npc.npcId}
              className="flex items-center gap-2 p-3 bg-card hover:bg-card/80 transition-colors"
            >
              <button
                type="button"
                onClick={() => setDrawerNpcId(npc.npcId)}
                className="flex-1 min-w-0 text-left"
              >
                <p className="text-sm font-medium truncate">{npc.name}</p>
                <div className="text-xs text-muted-foreground mt-0.5 space-y-0.5">
                  {npc.dispositionSummary ? (
                    <p className="truncate text-violet-600 dark:text-violet-300" title={npc.dispositionSummary}>
                      <span className="text-muted-foreground font-normal">Disposition: </span>
                      {npc.dispositionSummary}
                    </p>
                  ) : null}
                  {[factionName, locationName].filter(Boolean).length > 0 && (
                    <p className="truncate">{[factionName, locationName].filter(Boolean).join(' · ')}</p>
                  )}
                  {isDM && npc.combatBrief && (
                    <p className="truncate text-foreground/80">{npc.combatBrief}</p>
                  )}
                </div>
              </button>
              {isDM && hidden && (
                <Badge variant="outline" className="shrink-0 text-[10px]">
                  DM only
                </Badge>
              )}
              {isDM && party && (
                <Badge variant="default" className="shrink-0 text-[10px]">
                  Party
                </Badge>
              )}
              {npc.hasStatBlock && (
                <Swords size={14} className="text-destructive/80 shrink-0" aria-label="Has stat block" />
              )}
              <Badge variant={statusVariant(npc.status)} className="shrink-0 text-xs">
                {npc.status}
              </Badge>
              {isDM && npc.linkedCharacterId ? (
                <Link
                  href={`/campaigns/${campaignId}/party/${npc.linkedCharacterId}`}
                  className="shrink-0 rounded-md px-2 py-1 text-xs font-medium text-primary hover:bg-primary/10"
                >
                  Open sheet
                </Link>
              ) : null}
              {isDM && !npc.linkedCharacterId && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="shrink-0 h-8 px-2"
                  onClick={() => {
                    setPromoteNpcId(npc.npcId);
                    setPromoteNpcName(npc.name);
                  }}
                  aria-label={`Promote ${npc.name} to party companion`}
                >
                  <UserPlus className="h-4 w-4" />
                </Button>
              )}
              {isDM && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="shrink-0 h-8 px-2"
                  onClick={() => {
                    setEditingNpcId(npc.npcId);
                    setEditorOpen(true);
                  }}
                  aria-label={`Edit ${npc.name}`}
                >
                  <Pencil className="h-4 w-4" />
                </Button>
              )}
            </div>
          );
        })}
      </div>

      <PromoteNpcDialog
        campaignId={campaignId}
        npcId={promoteNpcId}
        npcName={promoteNpcName}
        open={!!promoteNpcId}
        onOpenChange={(next) => {
          if (!next) {
            setPromoteNpcId(null);
            setPromoteNpcName(null);
          }
        }}
      />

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
          key={
            editingNpcId
              ? editingNpc
                ? `${editingNpcId}-ready`
                : `${editingNpcId}-loading`
              : 'create'
          }
          campaignId={campaignId}
          open={editorOpen}
          initial={editorInitial}
          onOpenChange={(v) => {
            setEditorOpen(v);
            if (!v) setEditingNpcId(null);
          }}
        />
      )}
    </div>
  );
}
