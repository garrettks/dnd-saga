'use client';

import { useQuery } from '@tanstack/react-query';
import { MapPin } from 'lucide-react';
import { locations, type Location } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';

interface Props {
  campaignId: string;
  onSelect: (locationId: string, locationName: string) => void;
}

export function LocationPickerInline({ campaignId, onSelect }: Props) {
  const { data, isLoading } = useQuery({
    queryKey: queryKeys.locations.list(campaignId),
    queryFn: () => locations.list(campaignId),
  });

  if (isLoading) {
    return (
      <div className="mt-2 text-xs text-muted-foreground">Loading locations…</div>
    );
  }

  const locationList: Location[] = data ?? [];
  if (locationList.length === 0) {
    return (
      <div className="mt-2 text-xs text-muted-foreground italic">
        No locations exist yet. Create a location first.
      </div>
    );
  }

  return (
    <div className="mt-2 rounded-md border bg-muted/20 p-2">
      <p className="text-xs text-muted-foreground mb-1.5">Pick a location:</p>
      <div className="flex flex-wrap gap-1.5">
        {locationList.map((loc) => (
          <button
            key={loc.locationId}
            onClick={() => onSelect(loc.locationId, loc.name)}
            className="inline-flex items-center gap-1 rounded-md border bg-background px-2 py-1 text-xs hover:bg-muted transition-colors"
          >
            <MapPin className="h-3 w-3 text-muted-foreground" />
            {loc.name}
          </button>
        ))}
      </div>
    </div>
  );
}
