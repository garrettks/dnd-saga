'use client';

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { npcs, locations } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { EntityDrawer } from '@/components/timeline/EntityDrawer';
import { Plus } from 'lucide-react';

interface Props {
  campaignId: string;
  isDM: boolean;
}

function statusVariant(status: string): 'secondary' | 'outline' | 'destructive' {
  if (status === 'deceased') return 'destructive';
  if (status === 'unknown') return 'outline';
  return 'secondary';
}

interface AddNpcForm {
  name: string;
  status: string;
}

export function NpcRoster({ campaignId, isDM }: Props) {
  const queryClient = useQueryClient();
  const [drawerNpcId, setDrawerNpcId] = useState<string | null>(null);
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [form, setForm] = useState<AddNpcForm>({ name: '', status: 'alive' });
  const [submitting, setSubmitting] = useState(false);

  const { data: npcList, isLoading, isError } = useQuery({
    queryKey: queryKeys.npcs.list(campaignId),
    queryFn: () => npcs.list(campaignId),
  });

  const { data: locationList } = useQuery({
    queryKey: queryKeys.locations.list(campaignId),
    queryFn: () => locations.list(campaignId),
  });

  async function handleAddNpc() {
    if (!form.name.trim()) return;
    setSubmitting(true);
    try {
      await npcs.create(campaignId, { name: form.name.trim(), status: form.status });
      await queryClient.invalidateQueries({ queryKey: queryKeys.npcs.list(campaignId) });
      setShowAddDialog(false);
      setForm({ name: '', status: 'alive' });
    } finally {
      setSubmitting(false);
    }
  }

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
          <Button size="sm" variant="outline" onClick={() => setShowAddDialog(true)}>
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
          entityType="npc"
          entityId={drawerNpcId}
          open={true}
          onClose={() => setDrawerNpcId(null)}
          isDM={isDM}
        />
      )}

      <Dialog open={showAddDialog} onOpenChange={setShowAddDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add NPC</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <label className="text-sm font-medium mb-1 block">Name</label>
              <Input
                placeholder="NPC name"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              />
            </div>
            <div>
              <label className="text-sm font-medium mb-1 block">Status</label>
              <select
                value={form.status}
                onChange={(e) => setForm((f) => ({ ...f, status: e.target.value }))}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                <option value="alive">Alive</option>
                <option value="unknown">Unknown</option>
                <option value="deceased">Deceased</option>
              </select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAddDialog(false)}>
              Cancel
            </Button>
            <Button onClick={handleAddNpc} disabled={submitting || !form.name.trim()}>
              {submitting ? 'Adding…' : 'Add NPC'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
