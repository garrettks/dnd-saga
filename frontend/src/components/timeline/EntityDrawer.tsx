'use client';

import { useQuery } from '@tanstack/react-query';
import { npcs, locations, quests, factions } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { CheckCircle2, Circle } from 'lucide-react';

interface Props {
  campaignId: string;
  entityType: 'npc' | 'location' | 'quest' | 'faction';
  entityId: string;
  open: boolean;
  onClose: () => void;
  isDM: boolean;
}

// ---- NPC detail ----
function NpcDetail({
  campaignId,
  npcId,
  isDM,
}: {
  campaignId: string;
  npcId: string;
  isDM: boolean;
}) {
  const { data, isLoading, isError } = useQuery({
    queryKey: queryKeys.npcs.detail(campaignId, npcId),
    queryFn: () => npcs.get(campaignId, npcId),
  });

  const { data: locationList } = useQuery({
    queryKey: queryKeys.locations.list(campaignId),
    queryFn: () => locations.list(campaignId),
  });

  if (isLoading) return <DrawerSkeleton />;
  if (isError || !data) return <p className="text-destructive text-sm">Failed to load NPC.</p>;

  const locationName = data.locationId
    ? locationList?.find((l) => l.locationId === data.locationId)?.name ?? data.locationId
    : null;

  const statusVariant =
    data.status === 'deceased'
      ? 'destructive'
      : data.status === 'unknown'
      ? 'outline'
      : 'secondary';

  return (
    <div className="space-y-4 mt-4">
      <div className="flex items-center gap-2">
        <Badge variant={statusVariant}>{data.status}</Badge>
      </div>
      {locationName && (
        <div>
          <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Last Known Location</p>
          <p className="text-sm">{locationName}</p>
        </div>
      )}
      {data.description && (
        <div>
          <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Description</p>
          <p className="text-sm text-foreground/90">{data.description}</p>
        </div>
      )}
      {data.notes && (
        <div>
          <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Notes</p>
          <p className="text-sm text-foreground/90">{data.notes}</p>
        </div>
      )}
      {isDM && data.dmNotes && (
        <div className="border-t border-border pt-4">
          <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">DM Notes</p>
          <p className="text-sm text-foreground/90">{data.dmNotes}</p>
        </div>
      )}
      {isDM && (
        <div className="border-t border-border pt-4">
          <Button variant="outline" size="sm" onClick={() => {}}>
            Edit
          </Button>
        </div>
      )}
    </div>
  );
}

// ---- Location detail ----
function LocationDetail({
  campaignId,
  locationId,
  isDM,
}: {
  campaignId: string;
  locationId: string;
  isDM: boolean;
}) {
  const { data, isLoading, isError } = useQuery({
    queryKey: queryKeys.locations.detail(campaignId, locationId),
    queryFn: () => locations.get(campaignId, locationId),
  });

  const { data: locationList } = useQuery({
    queryKey: queryKeys.locations.list(campaignId),
    queryFn: () => locations.list(campaignId),
  });

  if (isLoading) return <DrawerSkeleton />;
  if (isError || !data) return <p className="text-destructive text-sm">Failed to load location.</p>;

  const parentName = data.parentLocationId
    ? locationList?.find((l) => l.locationId === data.parentLocationId)?.name ?? data.parentLocationId
    : null;

  return (
    <div className="space-y-4 mt-4">
      {data.isCurrentPartyLocation && (
        <Badge variant="default">Party is here</Badge>
      )}
      {parentName && (
        <div>
          <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Part of</p>
          <p className="text-sm">{parentName}</p>
        </div>
      )}
      {data.description && (
        <div>
          <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Description</p>
          <p className="text-sm text-foreground/90">{data.description}</p>
        </div>
      )}
      {data.notes && (
        <div>
          <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Notes</p>
          <p className="text-sm text-foreground/90">{data.notes}</p>
        </div>
      )}
      {isDM && data.dmNotes && (
        <div className="border-t border-border pt-4">
          <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">DM Notes</p>
          <p className="text-sm text-foreground/90">{data.dmNotes}</p>
        </div>
      )}
      {isDM && (
        <div className="border-t border-border pt-4">
          <Button variant="outline" size="sm" onClick={() => {}}>
            Edit
          </Button>
        </div>
      )}
    </div>
  );
}

// ---- Quest detail ----
interface Objective {
  objectiveId?: string;
  text?: string;
  description?: string;
  completed?: boolean;
}

function QuestDetail({
  campaignId,
  questId,
}: {
  campaignId: string;
  questId: string;
}) {
  const { data, isLoading, isError } = useQuery({
    queryKey: queryKeys.quests.detail(campaignId, questId),
    queryFn: () => quests.get(campaignId, questId),
  });

  if (isLoading) return <DrawerSkeleton />;
  if (isError || !data) return <p className="text-destructive text-sm">Failed to load quest.</p>;

  const statusVariant =
    data.status === 'completed'
      ? 'default'
      : data.status === 'failed'
      ? 'destructive'
      : 'secondary';

  const objectives = (data.objectives ?? []) as Objective[];

  return (
    <div className="space-y-4 mt-4">
      <Badge variant={statusVariant}>{data.status}</Badge>
      {data.description && (
        <div>
          <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Description</p>
          <p className="text-sm text-foreground/90">{data.description}</p>
        </div>
      )}
      {objectives.length > 0 && (
        <div>
          <p className="text-xs text-muted-foreground uppercase tracking-wide mb-2">Objectives</p>
          <ul className="space-y-2">
            {objectives.map((obj, i) => {
              const label = obj.text ?? obj.description ?? '';
              return (
                <li key={obj.objectiveId ?? i} className="flex items-start gap-2 text-sm">
                  {obj.completed ? (
                    <CheckCircle2 className="h-4 w-4 text-primary mt-0.5 shrink-0" />
                  ) : (
                    <Circle className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                  )}
                  <span className={obj.completed ? 'line-through text-muted-foreground' : ''}>
                    {label}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

// ---- Faction detail ----
function FactionDetail({
  campaignId,
  factionId,
}: {
  campaignId: string;
  factionId: string;
}) {
  const { data, isLoading, isError } = useQuery({
    queryKey: queryKeys.factions.detail(campaignId, factionId),
    queryFn: () => factions.get(campaignId, factionId),
  });

  if (isLoading) return <DrawerSkeleton />;
  if (isError || !data) return <p className="text-destructive text-sm">Failed to load faction.</p>;

  const barWidth = Math.min(100, Math.max(0, (data.standingValue + 100) / 2));
  const barColor =
    data.standingValue < -33
      ? 'bg-destructive'
      : data.standingValue > 33
      ? 'bg-primary'
      : 'bg-muted-foreground';

  return (
    <div className="space-y-4 mt-4">
      <div>
        <div className="flex items-center justify-between mb-1">
          <p className="text-xs text-muted-foreground uppercase tracking-wide">Standing</p>
          <span className="text-sm font-medium">{data.standingLabel}</span>
        </div>
        <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
          <div
            className={`h-full rounded-full ${barColor} transition-all`}
            style={{ width: `${barWidth}%` }}
          />
        </div>
      </div>
      {data.description && (
        <div>
          <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Description</p>
          <p className="text-sm text-foreground/90">{data.description}</p>
        </div>
      )}
    </div>
  );
}

// ---- Skeleton ----
function DrawerSkeleton() {
  return (
    <div className="space-y-3 mt-4">
      <Skeleton className="h-4 w-24" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-3/4" />
      <Skeleton className="h-4 w-full" />
    </div>
  );
}

// ---- Entity title map ----
function getTitle(entityType: Props['entityType']) {
  switch (entityType) {
    case 'npc': return 'NPC';
    case 'location': return 'Location';
    case 'quest': return 'Quest';
    case 'faction': return 'Faction';
  }
}

// ---- Main component ----
export function EntityDrawer({ campaignId, entityType, entityId, open, onClose, isDM }: Props) {
  return (
    <Sheet open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <SheetContent side="bottom" className="max-h-[80vh] overflow-y-auto rounded-t-xl">
        <SheetHeader>
          <SheetTitle>{getTitle(entityType)}</SheetTitle>
          <SheetDescription className="sr-only">
            Details for selected {entityType}
          </SheetDescription>
        </SheetHeader>
        {open && entityType === 'npc' && (
          <NpcDetail campaignId={campaignId} npcId={entityId} isDM={isDM} />
        )}
        {open && entityType === 'location' && (
          <LocationDetail campaignId={campaignId} locationId={entityId} isDM={isDM} />
        )}
        {open && entityType === 'quest' && (
          <QuestDetail campaignId={campaignId} questId={entityId} />
        )}
        {open && entityType === 'faction' && (
          <FactionDetail campaignId={campaignId} factionId={entityId} />
        )}
      </SheetContent>
    </Sheet>
  );
}
