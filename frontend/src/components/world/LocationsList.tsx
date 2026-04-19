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
import { MapPin, Plus } from 'lucide-react';

interface Props {
  campaignId: string;
  isDM: boolean;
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

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium text-muted-foreground">
          {(locationList ?? []).length} locations
        </p>
        {isDM && (
          <Button size="sm" variant="outline" onClick={() => setEditorOpen(true)}>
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
          campaignId={campaignId}
          open={editorOpen}
          onOpenChange={setEditorOpen}
        />
      )}
    </div>
  );
}
