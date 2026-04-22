'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { locations } from '@/lib/api';
import type { Location } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { EntityDrawer } from '@/components/timeline/EntityDrawer';
import { LocationEditor } from '@/components/world/LocationEditor';
import { MapPin, Pencil, Plus } from 'lucide-react';

interface Props {
  campaignId: string;
  isDM: boolean;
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

  const seen = new Set(result.map((r) => r.location.locationId));
  for (const loc of list) {
    if (!seen.has(loc.locationId)) {
      result.push({ location: loc, depth: 0 });
    }
  }

  return result;
}

export function LocationsList({ campaignId, isDM }: Props) {
  const [drawerLocId, setDrawerLocId] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingLocationId, setEditingLocationId] = useState<string | null>(null);

  const { data: editingLoc } = useQuery({
    queryKey: queryKeys.locations.detail(campaignId, editingLocationId!),
    queryFn: () => locations.get(campaignId, editingLocationId!),
    enabled: editorOpen && !!editingLocationId,
  });

  const { data: locationList, isLoading, isError } = useQuery({
    queryKey: queryKeys.locations.list(campaignId),
    queryFn: () => locations.list(campaignId),
  });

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

  const editorInitial =
    editingLocationId && editingLoc
      ? {
          locationId: editingLoc.locationId,
          name: editingLoc.name,
          description: editingLoc.description ?? '',
          notes: editingLoc.notes ?? '',
          dmNotes: editingLoc.dmNotes ?? '',
          parentLocationId: editingLoc.parentLocationId,
          showInWorldRoster: editingLoc.showInWorldRoster ?? false,
        }
      : undefined;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-muted-foreground">
          {(locationList ?? []).length} {isDM ? 'locations (DM library)' : 'locations'}
        </p>
        {isDM && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setEditingLocationId(null);
              setEditorOpen(true);
            }}
          >
            <Plus className="h-4 w-4 mr-1" />
            Add Location
          </Button>
        )}
      </div>

      {tree.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {isDM
            ? 'No locations yet. Add one here or from gameplay when the party moves.'
            : 'No locations in the journal yet.'}
        </p>
      )}

      {tree.length > 0 && (
        <div className="rounded-lg border border-border overflow-hidden divide-y divide-border">
          {tree.map(({ location, depth }) => {
            const hidden = isDM && location.showInWorldRoster === false;
            return (
              <div
                key={location.locationId}
                className="flex items-center gap-2 bg-card hover:bg-card/80 transition-colors"
                style={{ paddingLeft: `${12 + depth * 20}px` }}
              >
                <button
                  type="button"
                  onClick={() => setDrawerLocId(location.locationId)}
                  className="flex flex-1 min-w-0 items-center gap-2 p-3 text-left"
                >
                  <MapPin
                    className={`h-4 w-4 shrink-0 ${
                      location.isCurrentPartyLocation ? 'text-primary fill-primary' : 'text-muted-foreground'
                    }`}
                  />
                  <span className="flex-1 text-sm truncate">{location.name}</span>
                  {location.isCurrentPartyLocation && (
                    <Badge variant="default" className="text-xs shrink-0">
                      Here
                    </Badge>
                  )}
                </button>
                {isDM && hidden && (
                  <Badge variant="outline" className="shrink-0 text-[10px] mr-1">
                    DM only
                  </Badge>
                )}
                {isDM && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="shrink-0 h-8 px-2 mr-1"
                    onClick={() => {
                      setEditingLocationId(location.locationId);
                      setEditorOpen(true);
                    }}
                    aria-label={`Edit ${location.name}`}
                  >
                    <Pencil className="h-4 w-4" />
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {drawerLocId && (
        <EntityDrawer
          campaignId={campaignId}
          root={
            drawerLocId
              ? { entityType: 'location', entityId: drawerLocId, label: null }
              : null
          }
          open={!!drawerLocId}
          onClose={() => setDrawerLocId(null)}
          isDM={isDM}
        />
      )}

      {isDM && (
        <LocationEditor
          key={
            editingLocationId
              ? editingLoc
                ? `${editingLocationId}-ready`
                : `${editingLocationId}-loading`
              : 'create'
          }
          campaignId={campaignId}
          open={editorOpen}
          initial={editorInitial}
          onOpenChange={(v) => {
            setEditorOpen(v);
            if (!v) setEditingLocationId(null);
          }}
        />
      )}
    </div>
  );
}
