'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  npcs,
  locations,
  quests,
  factions,
  characters,
  timeline,
  locationDetails,
  encounters,
  partyInventory,
  rules,
  interactionScenes,
  enemies,
} from '@/lib/api';
import { LocationDetailsSection } from '@/components/campaign/LocationDetailsSection';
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
import { CheckCircle2, Circle, ChevronLeft } from 'lucide-react';
import type { EntityOpenTarget } from './EntityChip';
import { npcStatProfileToEnemyData } from '@/lib/npcStatBlock';

interface Props {
  campaignId: string;
  root: EntityOpenTarget | null;
  open: boolean;
  onClose: () => void;
  isDM: boolean;
}

function DrawerSkeleton() {
  return (
    <div className="space-y-3 mt-4">
      <Skeleton className="h-4 w-24" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-3/4" />
    </div>
  );
}

function RecentActivity({
  campaignId,
  entityType,
  entityId,
}: {
  campaignId: string;
  entityType: string;
  entityId: string;
}) {
  const { data, isLoading } = useQuery({
    queryKey: [...queryKeys.timeline.list(campaignId), 'entity', entityType, entityId],
    queryFn: () => timeline.list(campaignId, { entityType, entityId, limit: 40 }),
    enabled: !!entityId && !!entityType,
  });

  if (isLoading) return <Skeleton className="h-16 w-full mt-4" />;
  if (!data?.length) return null;

  return (
    <div className="border-t border-border pt-4 mt-4 space-y-2">
      <p className="text-xs text-muted-foreground uppercase tracking-wide">Recent activity</p>
      <ul className="space-y-2 max-h-48 overflow-y-auto">
        {data.slice(0, 20).map((ev) => (
          <li key={ev.eventId} className="text-sm text-foreground/85 leading-snug">
            {ev.summary}
          </li>
        ))}
      </ul>
      <p className="text-[11px] text-muted-foreground">
        Tap entity chips in the timeline to jump between linked records.
      </p>
    </div>
  );
}

// ---- NPC (existing) ----
function NpcDetailBody({
  campaignId,
  npcId,
  isDM,
  onOpenEntity,
}: {
  campaignId: string;
  npcId: string;
  isDM: boolean;
  onOpenEntity: (t: EntityOpenTarget) => void;
}) {
  const queryClient = useQueryClient();
  const { data, isLoading, isError } = useQuery({
    queryKey: queryKeys.npcs.detail(campaignId, npcId),
    queryFn: () => npcs.get(campaignId, npcId),
  });
  const { data: locationList } = useQuery({
    queryKey: queryKeys.locations.list(campaignId),
    queryFn: () => locations.list(campaignId),
  });
  const { data: factionList } = useQuery({
    queryKey: queryKeys.factions.list(campaignId),
    queryFn: () => factions.list(campaignId),
  });
  const promoteMutation = useMutation({
    mutationFn: () => npcs.promoteToParty(campaignId, npcId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.npcs.detail(campaignId, npcId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.npcs.list(campaignId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.characters.list(campaignId) });
    },
  });

  if (isLoading) return <DrawerSkeleton />;
  if (isError || !data) return <p className="text-destructive text-sm">Failed to load NPC.</p>;

  const locationName = data.locationId
    ? locationList?.find((l) => l.locationId === data.locationId)?.name ?? data.locationId
    : null;
  const factionName = data.factionId
    ? factionList?.find((f) => f.factionId === data.factionId)?.name ?? null
    : null;

  const statusVariant =
    data.status === 'deceased' ? 'destructive' : data.status === 'unknown' ? 'outline' : 'secondary';

  function formatDispositionLabel(d: string): string {
    if (!d) return d;
    return d.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }

  const rawProfile =
    isDM && data.statBlockProfile && typeof data.statBlockProfile === 'object'
      ? (data.statBlockProfile as Record<string, unknown>)
      : null;
  const combat = rawProfile ? npcStatProfileToEnemyData(data.name, rawProfile) : null;
  const hpCurrent =
    rawProfile && typeof rawProfile.hp_current === 'number'
      ? rawProfile.hp_current
      : rawProfile && typeof rawProfile.hpCurrent === 'number'
        ? rawProfile.hpCurrent
        : null;
  const subProf =
    combat?.profile && typeof combat.profile === 'object' && combat.profile !== null
      ? (combat.profile as Record<string, unknown>)
      : {};
  const raceLine =
    subProf.race != null
      ? String(subProf.race)
      : subProf.Race != null
        ? String(subProf.Race)
        : '';
  const classLineRaw = subProf.class ?? subProf.classes ?? subProf.Class;
  const classLine = classLineRaw != null ? String(classLineRaw) : '';

  return (
    <div className="space-y-4 mt-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={statusVariant}>{data.status}</Badge>
        {isDM && data.linkedCharacterId ? (
          <Link
            href={`/campaigns/${campaignId}/party/${data.linkedCharacterId}`}
            className="rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground hover:bg-primary/90"
          >
            Open party sheet
          </Link>
        ) : null}
        {isDM && !data.linkedCharacterId && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 px-2 text-xs"
            onClick={() => promoteMutation.mutate()}
            disabled={promoteMutation.isPending}
          >
            {promoteMutation.isPending ? 'Promoting…' : 'Promote to party'}
          </Button>
        )}
        {data.factionId && (
          <Button
            variant="link"
            className="h-auto p-0 text-sm"
            onClick={() =>
              onOpenEntity({
                entityType: 'faction',
                entityId: data.factionId!,
                label: factionName ?? null,
              })
            }
          >
            {factionName ?? 'Faction'}
          </Button>
        )}
        {data.locationId && (
          <Button
            variant="link"
            className="h-auto p-0 text-sm"
            onClick={() =>
              onOpenEntity({
                entityType: 'location',
                entityId: data.locationId!,
                label: locationName ?? null,
              })
            }
          >
            {locationName ?? 'Location'}
          </Button>
        )}
      </div>
      <div className="rounded-lg border border-violet-500/25 bg-violet-500/5 p-3 space-y-1.5">
        <p className="text-xs font-semibold text-violet-700 dark:text-violet-300 uppercase tracking-wide">
          Disposition
        </p>
        {data.dispositions && data.dispositions.length > 0 ? (
          <ul className="space-y-1.5">
            {data.dispositions.map((row) => (
              <li key={row.characterId ?? 'party'} className="text-sm text-foreground/90">
                <span className="font-medium">{formatDispositionLabel(row.disposition)}</span>
                <span className="text-muted-foreground">
                  {row.characterId
                    ? row.characterName
                      ? ` · toward ${row.characterName}`
                      : ' · toward a PC'
                    : ' · toward the party'}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground leading-relaxed">
            {isDM
              ? 'None recorded. Apply a draft from Table log (set_npc_disposition) or set it in play; it will show here and in the roster.'
              : 'No attitude on record toward you or the party yet.'}
          </p>
        )}
      </div>
      {isDM && combat && (
        <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-2">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
            Combat &amp; stat block
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-sm">
            <div>
              <p className="text-[10px] text-muted-foreground uppercase">AC</p>
              <p className="font-medium">{combat.ac}</p>
            </div>
            <div>
              <p className="text-[10px] text-muted-foreground uppercase">HP</p>
              <p className="font-medium">
                {hpCurrent != null ? `${hpCurrent} / ${combat.hpMax}` : combat.hpMax}
              </p>
            </div>
            <div>
              <p className="text-[10px] text-muted-foreground uppercase">Init</p>
              <p className="font-medium">
                {combat.initiativeModifier >= 0 ? '+' : ''}
                {combat.initiativeModifier}
              </p>
            </div>
            {combat.speed ? (
              <div>
                <p className="text-[10px] text-muted-foreground uppercase">Speed</p>
                <p className="font-medium">{combat.speed}</p>
              </div>
            ) : null}
            {combat.creatureType ? (
              <div className="col-span-2 sm:col-span-2">
                <p className="text-[10px] text-muted-foreground uppercase">Type</p>
                <p className="font-medium">{combat.creatureType}</p>
              </div>
            ) : null}
            {combat.cr ? (
              <div>
                <p className="text-[10px] text-muted-foreground uppercase">CR</p>
                <p className="font-medium">{combat.cr}</p>
              </div>
            ) : null}
            {combat.perceptionDc != null ? (
              <div>
                <p className="text-[10px] text-muted-foreground uppercase">Passive Perception</p>
                <p className="font-medium">{combat.perceptionDc}</p>
              </div>
            ) : null}
          </div>
          {(raceLine || classLine) && (
            <p className="text-sm text-foreground/90">{[raceLine, classLine].filter(Boolean).join(' · ')}</p>
          )}
          {(data.statBlockSource || data.statBlockRef) && (
            <p className="text-[11px] text-muted-foreground">
              Source: {data.statBlockSource ?? '—'}
              {data.statBlockRef ? ` · ${data.statBlockRef}` : ''}
            </p>
          )}
        </div>
      )}
      {!isDM && data.hasStatBlock && (
        <p className="text-xs text-muted-foreground rounded-md border border-dashed border-border px-3 py-2">
          This NPC has DM combat stats; numbers are hidden in the journal. Ask your DM when it matters at the table.
        </p>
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
      <RecentActivity campaignId={campaignId} entityType="npc" entityId={npcId} />
    </div>
  );
}

function LocationDetailBody({
  campaignId,
  locationId,
  isDM,
  onOpenEntity,
}: {
  campaignId: string;
  locationId: string;
  isDM: boolean;
  onOpenEntity: (t: EntityOpenTarget) => void;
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
      {data.isCurrentPartyLocation && <Badge variant="default">Party is here</Badge>}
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
      <LocationDetailsSection
        campaignId={campaignId}
        locationId={locationId}
        sessionId={null}
        isDM={isDM}
      />
      <RecentActivity campaignId={campaignId} entityType="location" entityId={locationId} />
    </div>
  );
}

interface Objective {
  objectiveId?: string;
  text?: string;
  description?: string;
  completed?: boolean;
}

function QuestDetailBody({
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
    data.status === 'completed' ? 'default' : data.status === 'failed' ? 'destructive' : 'secondary';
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
                  <span className={obj.completed ? 'line-through text-muted-foreground' : ''}>{label}</span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <RecentActivity campaignId={campaignId} entityType="quest" entityId={questId} />
    </div>
  );
}

function FactionDetailBody({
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
    data.standingValue < -33 ? 'bg-destructive' : data.standingValue > 33 ? 'bg-primary' : 'bg-muted-foreground';

  return (
    <div className="space-y-4 mt-4">
      <div>
        <div className="flex items-center justify-between mb-1">
          <p className="text-xs text-muted-foreground uppercase tracking-wide">Standing</p>
          <span className="text-sm font-medium">{data.standingLabel}</span>
        </div>
        <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
          <div className={`h-full rounded-full ${barColor} transition-all`} style={{ width: `${barWidth}%` }} />
        </div>
      </div>
      {data.description && (
        <div>
          <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Description</p>
          <p className="text-sm text-foreground/90">{data.description}</p>
        </div>
      )}
      <RecentActivity campaignId={campaignId} entityType="faction" entityId={factionId} />
    </div>
  );
}

function CharacterDetailBody({
  campaignId,
  characterId,
}: {
  campaignId: string;
  characterId: string;
}) {
  const { data, isLoading, isError } = useQuery({
    queryKey: queryKeys.characters.detail(campaignId, characterId),
    queryFn: () => characters.get(campaignId, characterId),
  });

  if (isLoading) return <DrawerSkeleton />;
  if (isError || !data) return <p className="text-destructive text-sm">Failed to load character.</p>;

  return (
    <div className="space-y-4 mt-4">
      <div className="flex flex-wrap gap-2">
        <Badge variant="secondary">
          Lv {data.level} {data.class}
        </Badge>
        {data.race && <Badge variant="outline">{data.race}</Badge>}
      </div>
      <div className="grid grid-cols-2 gap-2 text-sm">
        <div>
          <p className="text-xs text-muted-foreground">HP</p>
          <p>
            {data.hpCurrent ?? '—'} / {data.hpMax ?? '—'}
          </p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">AC</p>
          <p>{data.ac ?? '—'}</p>
        </div>
      </div>
      {data.background && (
        <p className="text-sm text-muted-foreground">
          <span className="font-medium text-foreground">Background:</span> {data.background}
        </p>
      )}
      <RecentActivity campaignId={campaignId} entityType="character" entityId={characterId} />
    </div>
  );
}

function LocationDetailDetailBody({
  campaignId,
  detailId,
  locationIdHint,
  label,
  onOpenEntity,
}: {
  campaignId: string;
  detailId: string;
  locationIdHint?: string;
  label: string | null;
  onOpenEntity: (t: EntityOpenTarget) => void;
}) {
  const { data: locList } = useQuery({
    queryKey: queryKeys.locations.list(campaignId),
    queryFn: () => locations.list(campaignId),
  });

  const locationIdFromList = useQuery({
    queryKey: ['locationDetailLookup', campaignId, detailId],
    queryFn: async () => {
      const locs = await locations.list(campaignId);
      for (const loc of locs) {
        const details = await locationDetails.list(campaignId, loc.locationId);
        if (details.some((d) => d.detailId === detailId)) return loc.locationId;
      }
      return null;
    },
    enabled: !locationIdHint,
  });

  const resolvedLocationId = locationIdHint ?? locationIdFromList.data ?? null;

  const { data, isLoading, isError } = useQuery({
    queryKey: queryKeys.locationDetails.list(campaignId, resolvedLocationId ?? ''),
    queryFn: () => locationDetails.list(campaignId, resolvedLocationId!),
    enabled: !!resolvedLocationId,
  });

  const row = data?.find((d) => d.detailId === detailId);

  if (!locationIdHint && locationIdFromList.isLoading) return <DrawerSkeleton />;
  if (!resolvedLocationId) {
    return (
      <div className="mt-4 space-y-2">
        <p className="text-sm text-muted-foreground">
          Could not resolve which location this detail belongs to.{label ? ` (${label})` : ''}
        </p>
      </div>
    );
  }
  if (isLoading) return <DrawerSkeleton />;
  if (isError || !row) return <p className="text-destructive text-sm">Failed to load location detail.</p>;

  return (
    <div className="space-y-4 mt-4">
      <Button
        variant="link"
        className="h-auto p-0 text-sm"
        onClick={() =>
          onOpenEntity({
            entityType: 'location',
            entityId: resolvedLocationId,
            label: locList?.find((l) => l.locationId === resolvedLocationId)?.name ?? null,
          })
        }
      >
        Open location
      </Button>
      <div className="flex flex-wrap gap-2">
        {row.skill && (
          <Badge variant="outline" className="text-xs">
            {row.skill}
          </Badge>
        )}
        {row.dc != null && (
          <Badge variant="secondary" className="text-xs">
            DC {row.dc}
          </Badge>
        )}
        <Badge variant={row.revealed ? 'default' : 'outline'} className="text-xs">
          {row.revealed ? 'Revealed' : 'Hidden'}
        </Badge>
      </div>
      {row.visibleSummary && (
        <div>
          <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Visible summary</p>
          <p className="text-sm">{row.visibleSummary}</p>
        </div>
      )}
      {row.hiddenDescription && (
        <div>
          <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Hidden description</p>
          <p className="text-sm text-foreground/90">{row.hiddenDescription}</p>
        </div>
      )}
      <RecentActivity campaignId={campaignId} entityType="location_detail" entityId={detailId} />
    </div>
  );
}

function SpellDetailBody({ slug }: { slug: string }) {
  const { data, isLoading, isError } = useQuery({
    queryKey: queryKeys.rules.spell(slug),
    queryFn: () => rules.spell(slug),
  });

  if (isLoading) return <DrawerSkeleton />;
  if (isError || !data) return <p className="text-sm text-muted-foreground">No SRD spell data for this slug.</p>;

  const d = data as Record<string, unknown>;
  return (
    <div className="space-y-3 mt-4 text-sm">
      {typeof d.desc === 'string' && <p className="text-foreground/90 whitespace-pre-wrap">{d.desc}</p>}
      {typeof d.higher_level === 'string' && d.higher_level && (
        <div>
          <p className="text-xs text-muted-foreground uppercase mb-1">At higher levels</p>
          <p>{d.higher_level}</p>
        </div>
      )}
    </div>
  );
}

function ItemDetailBody({
  campaignId,
  itemId,
  label,
}: {
  campaignId: string;
  itemId: string;
  label: string | null;
}) {
  const { data, isLoading } = useQuery({
    queryKey: ['partyInventory', campaignId] as const,
    queryFn: () => partyInventory.list(campaignId),
  });

  if (isLoading) return <DrawerSkeleton />;
  const row = data?.find((i) => i.itemId === itemId);

  return (
    <div className="space-y-3 mt-4 text-sm">
      {row ? (
        <>
          <p className="font-medium">{row.name}</p>
          {row.description && <p className="text-foreground/85">{row.description}</p>}
          <p className="text-xs text-muted-foreground">Quantity: {row.quantity}</p>
        </>
      ) : (
        <p className="text-muted-foreground">
          {label ?? 'Item'} — not found in party inventory (may be a custom or consumed item).
        </p>
      )}
    </div>
  );
}

function EncounterDetailBody({
  campaignId,
  encounterId,
  onOpenEntity,
}: {
  campaignId: string;
  encounterId: string;
  onOpenEntity: (t: EntityOpenTarget) => void;
}) {
  const { data, isLoading, isError } = useQuery({
    queryKey: queryKeys.encounters.detail(campaignId, encounterId),
    queryFn: () => encounters.get(campaignId, encounterId),
  });

  if (isLoading) return <DrawerSkeleton />;
  if (isError || !data) return <p className="text-destructive text-sm">Failed to load encounter.</p>;

  const d = data as Record<string, unknown>;
  const combatants = (d.combatants ?? []) as Array<{ combatantId: string; name: string; type: string }>;

  return (
    <div className="space-y-4 mt-4">
      {typeof d.phase === 'string' && <Badge variant="outline">{d.phase}</Badge>}
      {combatants.length > 0 && (
        <div>
          <p className="text-xs text-muted-foreground uppercase tracking-wide mb-2">Combatants</p>
          <ul className="space-y-1">
            {combatants.map((c) => (
              <li key={c.combatantId}>
                <Button
                  variant="link"
                  className="h-auto p-0 text-sm"
                  onClick={() =>
                    onOpenEntity({
                      entityType: 'combatant',
                      entityId: c.combatantId,
                      label: c.name,
                      hints: { encounterId },
                    })
                  }
                >
                  {c.name}
                </Button>
                <span className="text-xs text-muted-foreground ml-2">{c.type}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <RecentActivity campaignId={campaignId} entityType="encounter" entityId={encounterId} />
    </div>
  );
}

function CombatantDetailBody({
  campaignId,
  combatantId,
  encounterIdHint,
  label,
  onOpenEntity,
}: {
  campaignId: string;
  combatantId: string;
  encounterIdHint?: string;
  label: string | null;
  onOpenEntity: (t: EntityOpenTarget) => void;
}) {
  const { data: enc, isLoading } = useQuery({
    queryKey: queryKeys.encounters.detail(campaignId, encounterIdHint ?? ''),
    queryFn: () => encounters.get(campaignId, encounterIdHint!),
    enabled: !!encounterIdHint,
  });

  const d = enc as Record<string, unknown> | undefined;
  const combatants = (d?.combatants ?? []) as Array<Record<string, unknown>>;
  const row = combatants.find((c) => c.combatantId === combatantId);

  if (encounterIdHint && isLoading) return <DrawerSkeleton />;
  if (encounterIdHint && !row) {
    return (
      <p className="text-sm text-muted-foreground mt-4">
        Combatant {label ?? combatantId} not found in this encounter snapshot.
      </p>
    );
  }
  if (!encounterIdHint) {
    return (
      <p className="text-sm text-muted-foreground mt-4">
        Open this combatant from a combat timeline event to load stats (encounter context required).
        {label ? ` — ${label}` : ''}
      </p>
    );
  }

  return (
    <div className="space-y-3 mt-4 text-sm">
      <div className="grid grid-cols-2 gap-2">
        <div>
          <p className="text-xs text-muted-foreground">HP</p>
          <p>
            {String(row?.hpCurrent ?? '—')} / {String(row?.hpMax ?? '—')}
          </p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">AC</p>
          <p>{row?.ac != null ? String(row.ac) : '—'}</p>
        </div>
      </div>
      {Array.isArray(row?.conditions) && (row!.conditions as string[]).length > 0 && (
        <div>
          <p className="text-xs text-muted-foreground uppercase mb-1">Conditions</p>
          <div className="flex flex-wrap gap-1">
            {(row!.conditions as string[]).map((c) => (
              <Badge key={c} variant="secondary" className="text-xs">
                {c}
              </Badge>
            ))}
          </div>
        </div>
      )}
      {typeof row?.characterId === 'string' && row.characterId && (
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            onOpenEntity({
              entityType: 'character',
              entityId: row.characterId as string,
              label: label,
            })
          }
        >
          Open character
        </Button>
      )}
      <RecentActivity campaignId={campaignId} entityType="combatant" entityId={combatantId} />
    </div>
  );
}

function SceneDetailBody({
  campaignId,
  sceneId,
  onOpenEntity,
}: {
  campaignId: string;
  sceneId: string;
  onOpenEntity: (t: EntityOpenTarget) => void;
}) {
  const { data, isLoading, isError } = useQuery({
    queryKey: queryKeys.interactionScenes.list(campaignId),
    queryFn: () => interactionScenes.list(campaignId),
  });

  if (isLoading) return <DrawerSkeleton />;
  const row = data?.find((s) => s.sceneId === sceneId);
  if (isError || !row) return <p className="text-destructive text-sm">Scene not found.</p>;

  return (
    <div className="space-y-4 mt-4 text-sm">
      <Badge variant={row.status === 'active' ? 'default' : 'secondary'}>{row.status}</Badge>
      {row.finalSummary && (
        <div>
          <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Final summary</p>
          <p>{row.finalSummary}</p>
        </div>
      )}
      <RecentActivity campaignId={campaignId} entityType="scene" entityId={sceneId} />
    </div>
  );
}

function EnemyDetailBody({
  campaignId,
  enemyId,
}: {
  campaignId: string;
  enemyId: string;
}) {
  const { data, isLoading, isError } = useQuery({
    queryKey: queryKeys.enemies.list(campaignId),
    queryFn: () => enemies.list(campaignId),
  });

  if (isLoading) return <DrawerSkeleton />;
  const row = data?.find((e) => e.enemyId === enemyId);
  if (isError || !row) return <p className="text-sm text-muted-foreground">Enemy template not found.</p>;

  return (
    <div className="space-y-3 mt-4 text-sm">
      <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
        <span>AC {row.ac}</span>
        <span>HP {row.hpMax}</span>
        {row.cr && <span>CR {row.cr}</span>}
      </div>
      <RecentActivity campaignId={campaignId} entityType="enemy" entityId={enemyId} />
    </div>
  );
}

function titleForTarget(t: EntityOpenTarget): string {
  if (t.label?.trim()) return t.label.trim();
  switch (t.entityType) {
    case 'npc':
      return 'NPC';
    case 'location':
      return 'Location';
    case 'quest':
      return 'Quest';
    case 'faction':
      return 'Faction';
    case 'character':
      return 'Character';
    case 'location_detail':
      return 'Location detail';
    case 'spell':
      return 'Spell';
    case 'item':
      return 'Item';
    case 'combatant':
      return 'Combatant';
    case 'encounter':
      return 'Encounter';
    case 'scene':
      return 'Interaction scene';
    case 'enemy':
      return 'Enemy';
    default:
      return t.entityType.replace(/_/g, ' ');
  }
}

function DrawerBody({
  campaignId,
  target,
  isDM,
  onPush,
}: {
  campaignId: string;
  target: EntityOpenTarget;
  isDM: boolean;
  onPush: (t: EntityOpenTarget) => void;
}) {
  const { entityType, entityId, label, hints } = target;

  if (!entityId && entityType !== 'spell') {
    return (
      <p className="text-sm text-muted-foreground mt-4">
        No linked record for this tag{label ? `: ${label}` : ''}.
      </p>
    );
  }

  switch (entityType) {
    case 'npc':
      return <NpcDetailBody campaignId={campaignId} npcId={entityId!} isDM={isDM} onOpenEntity={onPush} />;
    case 'location':
      return <LocationDetailBody campaignId={campaignId} locationId={entityId!} isDM={isDM} onOpenEntity={onPush} />;
    case 'quest':
      return <QuestDetailBody campaignId={campaignId} questId={entityId!} />;
    case 'faction':
      return <FactionDetailBody campaignId={campaignId} factionId={entityId!} />;
    case 'character':
      return <CharacterDetailBody campaignId={campaignId} characterId={entityId!} />;
    case 'location_detail':
      return (
        <LocationDetailDetailBody
          campaignId={campaignId}
          detailId={entityId!}
          locationIdHint={hints?.locationId}
          label={label}
          onOpenEntity={onPush}
        />
      );
    case 'spell':
      return <SpellDetailBody slug={entityId ?? (label ?? '').toLowerCase().replace(/\s+/g, '-')} />;
    case 'item':
      return <ItemDetailBody campaignId={campaignId} itemId={entityId!} label={label} />;
    case 'encounter':
      return <EncounterDetailBody campaignId={campaignId} encounterId={entityId!} onOpenEntity={onPush} />;
    case 'combatant':
      return (
        <CombatantDetailBody
          campaignId={campaignId}
          combatantId={entityId!}
          encounterIdHint={hints?.encounterId}
          label={label}
          onOpenEntity={onPush}
        />
      );
    case 'scene':
      return <SceneDetailBody campaignId={campaignId} sceneId={entityId!} onOpenEntity={onPush} />;
    case 'enemy':
      return <EnemyDetailBody campaignId={campaignId} enemyId={entityId!} />;
    default:
      return <p className="text-sm text-muted-foreground mt-4">Unsupported entity type: {entityType}</p>;
  }
}

export function EntityDrawer({ campaignId, root, open, onClose, isDM }: Props) {
  const [stack, setStack] = useState<EntityOpenTarget[]>([]);

  useEffect(() => {
    if (open && root) {
      setStack([root]);
    }
    if (!open) setStack([]);
  }, [open, root?.entityType, root?.entityId, root?.label]);

  const top = stack[stack.length - 1];

  function handlePush(t: EntityOpenTarget) {
    setStack((s) => [...s, t]);
  }

  function handleBack() {
    setStack((s) => (s.length <= 1 ? s : s.slice(0, -1)));
  }

  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()}>
      <SheetContent side="bottom" className="max-h-[85vh] overflow-y-auto rounded-t-xl z-[60]">
        <SheetHeader className="space-y-1">
          <div className="flex items-center gap-2">
            {stack.length > 1 && (
              <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={handleBack} aria-label="Back">
                <ChevronLeft className="h-4 w-4" />
              </Button>
            )}
            <SheetTitle className="text-left truncate">{top ? titleForTarget(top) : 'Entity'}</SheetTitle>
          </div>
          <SheetDescription className="sr-only">Details for selected entity</SheetDescription>
        </SheetHeader>
        {top && (
          <DrawerBody campaignId={campaignId} target={top} isDM={isDM} onPush={handlePush} />
        )}
      </SheetContent>
    </Sheet>
  );
}
