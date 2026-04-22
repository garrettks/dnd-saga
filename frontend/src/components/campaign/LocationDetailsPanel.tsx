'use client';

import { useQuery } from '@tanstack/react-query';
import { locations } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { cn } from '@/lib/utils';
import { LocationDetailsSection } from '@/components/campaign/LocationDetailsSection';

interface Props {
  campaignId: string;
  sessionId: string | null;
  className?: string;
}

export function LocationDetailsPanel({ campaignId, sessionId, className }: Props) {
  const { data: locList = [] } = useQuery({
    queryKey: queryKeys.locations.list(campaignId),
    queryFn: () => locations.list(campaignId),
  });
  const current = locList.find((l) => l.isCurrentPartyLocation) ?? null;

  if (!current) {
    return (
      <div className={cn('rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground', className)}>
        Set a current location to author details.
      </div>
    );
  }

  return (
    <div className={cn('rounded-lg border border-border bg-card p-4', className)}>
      <LocationDetailsSection
        campaignId={campaignId}
        locationId={current.locationId}
        sessionId={sessionId}
        isDM
      />
    </div>
  );
}
