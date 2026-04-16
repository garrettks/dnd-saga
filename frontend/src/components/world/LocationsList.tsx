'use client';

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { locations } from '@/lib/api';
import type { Location } from '@/lib/api';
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
import { MapPin, Plus } from 'lucide-react';

interface Props {
  campaignId: string;
  isDM: boolean;
}

interface AddLocationForm {
  name: string;
  parentLocationId: string;
}

function LocationRow({
  location,
  indent,
  onSelect,
}: {
  location: Location;
  indent: number;
  onSelect: (id: string) => void;
}) {
  return (
    <button
      onClick={() => onSelect(location.locationId)}
      className="w-full flex items-center gap-2 p-3 bg-card hover:bg-card/80 transition-colors text-left"
      style={{ paddingLeft: `${12 + indent * 20}px` }}
    >
      <MapPin
        className={`h-4 w-4 shrink-0 ${
          location.isCurrentPartyLocation ? 'text-primary fill-primary' : 'text-muted-foreground'
        }`}
      />
      <span className="flex-1 text-sm truncate">{location.name}</span>
      {location.isCurrentPartyLocation && (
        <Badge variant="default" className="text-xs shrink-0">Here</Badge>
      )}
    </button>
  );
}

function buildTree(list: Location[]): { location: Location; depth: number }[] {
  const result: { location: Location; depth: number }[] = [];

  function addChildren(parentId: string | null, depth: number) {
    const children = list.filter((l) => l.parentLocationId === parentId);
    for (const child of children) {
      result.push({ location: child, depth });
      addChildren(child.locationId, depth + 1);
    }
  }

  addChildren(null, 0);

  // Append any nodes not reachable from root (orphaned parents)
  const seen = new Set(result.map((r) => r.location.locationId));
  for (const loc of list) {
    if (!seen.has(loc.locationId)) {
      result.push({ location: loc, depth: 0 });
    }
  }

  return result;
}

export function LocationsList({ campaignId, isDM }: Props) {
  const queryClient = useQueryClient();
  const [drawerLocId, setDrawerLocId] = useState<string | null>(null);
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [form, setForm] = useState<AddLocationForm>({ name: '', parentLocationId: '' });
  const [submitting, setSubmitting] = useState(false);

  const { data: locationList, isLoading, isError } = useQuery({
    queryKey: queryKeys.locations.list(campaignId),
    queryFn: () => locations.list(campaignId),
  });

  async function handleAddLocation() {
    if (!form.name.trim()) return;
    setSubmitting(true);
    try {
      await locations.create(campaignId, {
        name: form.name.trim(),
        parentLocationId: form.parentLocationId || null,
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.locations.list(campaignId) });
      setShowAddDialog(false);
      setForm({ name: '', parentLocationId: '' });
    } finally {
      setSubmitting(false);
    }
  }

  if (isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-3/4" />
      </div>
    );
  }

  if (isError) {
    return <p className="text-destructive text-sm">Failed to load locations.</p>;
  }

  const tree = buildTree(locationList ?? []);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium text-muted-foreground">
          {(locationList ?? []).length} locations
        </p>
        {isDM && (
          <Button size="sm" variant="outline" onClick={() => setShowAddDialog(true)}>
            <Plus className="h-4 w-4 mr-1" />
            Add Location
          </Button>
        )}
      </div>

      {tree.length === 0 && (
        <p className="text-sm text-muted-foreground">No locations yet.</p>
      )}

      {tree.length > 0 && (
        <div className="rounded-lg border border-border overflow-hidden divide-y divide-border">
          {tree.map(({ location, depth }) => (
            <LocationRow
              key={location.locationId}
              location={location}
              indent={depth}
              onSelect={setDrawerLocId}
            />
          ))}
        </div>
      )}

      {drawerLocId && (
        <EntityDrawer
          campaignId={campaignId}
          entityType="location"
          entityId={drawerLocId}
          open={true}
          onClose={() => setDrawerLocId(null)}
          isDM={isDM}
        />
      )}

      <Dialog open={showAddDialog} onOpenChange={setShowAddDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Location</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <label className="text-sm font-medium mb-1 block">Name</label>
              <Input
                placeholder="Location name"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              />
            </div>
            <div>
              <label className="text-sm font-medium mb-1 block">Parent Location (optional)</label>
              <select
                value={form.parentLocationId}
                onChange={(e) => setForm((f) => ({ ...f, parentLocationId: e.target.value }))}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                <option value="">None</option>
                {(locationList ?? []).map((loc) => (
                  <option key={loc.locationId} value={loc.locationId}>
                    {loc.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAddDialog(false)}>
              Cancel
            </Button>
            <Button onClick={handleAddLocation} disabled={submitting || !form.name.trim()}>
              {submitting ? 'Adding…' : 'Add Location'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
