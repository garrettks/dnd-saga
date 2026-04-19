'use client';

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { factions } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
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

interface AddFactionForm {
  name: string;
}

function standingBarColor(value: number): string {
  if (value < -33) return 'bg-destructive';
  if (value > 33) return 'bg-primary';
  return 'bg-muted-foreground';
}

export function FactionStandings({ campaignId, isDM }: Props) {
  const queryClient = useQueryClient();
  const [drawerFactionId, setDrawerFactionId] = useState<string | null>(null);
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [form, setForm] = useState<AddFactionForm>({ name: '' });
  const [submitting, setSubmitting] = useState(false);

  const { data: factionList, isLoading, isError } = useQuery({
    queryKey: queryKeys.factions.list(campaignId),
    queryFn: () => factions.list(campaignId),
  });

  async function handleAddFaction() {
    if (!form.name.trim()) return;
    setSubmitting(true);
    try {
      await factions.create(campaignId, { name: form.name.trim() });
      await queryClient.invalidateQueries({ queryKey: queryKeys.factions.list(campaignId) });
      setShowAddDialog(false);
      setForm({ name: '' });
    } finally {
      setSubmitting(false);
    }
  }

  if (isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (isError) {
    return <p className="text-destructive text-sm">Failed to load factions.</p>;
  }

  const all = factionList ?? [];

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium text-muted-foreground">{all.length} factions</p>
        {isDM && (
          <Button size="sm" variant="outline" onClick={() => setShowAddDialog(true)}>
            <Plus className="h-4 w-4 mr-1" />
            Add Faction
          </Button>
        )}
      </div>

      {all.length === 0 && (
        <p className="text-sm text-muted-foreground">No factions yet.</p>
      )}

      <div className="space-y-2">
        {all.map((faction) => {
          const barWidth = Math.min(100, Math.max(0, (faction.standingValue + 100) / 2));
          const barColor = standingBarColor(faction.standingValue);

          return (
            <button
              key={faction.factionId}
              onClick={() => setDrawerFactionId(faction.factionId)}
              className="w-full rounded-lg border border-border bg-card hover:bg-card/80 transition-colors p-3 text-left"
            >
              <div className="flex items-center justify-between mb-2">
                <span className="text-sm font-medium">{faction.name}</span>
                <span className="text-xs text-muted-foreground">{faction.standingLabel}</span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                <div
                  className={`h-full rounded-full ${barColor} transition-all`}
                  style={{ width: `${barWidth}%` }}
                />
              </div>
            </button>
          );
        })}
      </div>

      {drawerFactionId && (
        <EntityDrawer
          campaignId={campaignId}
          root={
            drawerFactionId
              ? { entityType: 'faction', entityId: drawerFactionId, label: null }
              : null
          }
          open={!!drawerFactionId}
          onClose={() => setDrawerFactionId(null)}
          isDM={isDM}
        />
      )}

      <Dialog open={showAddDialog} onOpenChange={setShowAddDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Faction</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <label className="text-sm font-medium mb-1 block">Name</label>
              <Input
                placeholder="Faction name"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAddDialog(false)}>
              Cancel
            </Button>
            <Button onClick={handleAddFaction} disabled={submitting || !form.name.trim()}>
              {submitting ? 'Adding…' : 'Add Faction'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
