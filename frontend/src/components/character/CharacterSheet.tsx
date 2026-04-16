'use client';

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { Minus, Plus } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { characters } from '@/lib/api';
import type { CharacterDetail } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { SpellsPanel } from './SpellsPanel';
import { FeatureChargeCounter } from './FeatureChargeCounter';
import { DdbSyncButton } from './DdbSyncButton';
import { RulesLookupDrawer } from './RulesLookupDrawer';
import { PersonalInventory } from '@/components/inventory/PersonalInventory';
import { NotesEditor } from './NotesEditor';

// ---------- Local types ----------

interface Feature {
  name: string;
  slug?: string;
  description?: string;
  charges?: number;
  chargesMax?: number;
  source?: string;
}

interface DrawerState {
  open: boolean;
  slug?: string;
  type?: 'spell' | 'condition' | 'feat';
}

// ---------- Helper ----------

function mod(score: number): string {
  const m = Math.floor((score - 10) / 2);
  return m >= 0 ? `+${m}` : `${m}`;
}

// ---------- Stat box ----------

function StatBox({ label, score }: { label: string; score: number }) {
  return (
    <div className="flex flex-col items-center justify-center bg-muted rounded-lg p-3 gap-0.5">
      <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
        {label}
      </span>
      <span className="text-2xl font-bold text-foreground">{score}</span>
      <span className="text-sm text-accent font-medium">{mod(score)}</span>
    </div>
  );
}

// ---------- Quick stat chip ----------

function QuickStat({ label, value }: { label: string; value: string | number | null }) {
  return (
    <div className="flex flex-col items-center bg-muted rounded-lg py-2 px-3 min-w-[60px]">
      <span className="text-lg font-bold text-foreground">{value ?? '—'}</span>
      <span className="text-xs text-muted-foreground text-center">{label}</span>
    </div>
  );
}

// ---------- HP Section ----------

interface HpSectionProps {
  character: CharacterDetail;
  campaignId: string;
  characterId: string;
}

function HpSection({ character, campaignId, characterId }: HpSectionProps) {
  const queryClient = useQueryClient();

  const hpMutation = useMutation({
    mutationFn: (data: { hpCurrent?: number; hpTemp?: number; hpMax?: number }) =>
      characters.update(campaignId, characterId, data),
    onSuccess: (updated) => {
      queryClient.setQueryData<CharacterDetail>(
        queryKeys.characters.detail(campaignId, characterId),
        updated,
      );
    },
  });

  const hpCurrent = character.hpCurrent ?? 0;
  const hpMax = character.hpMax ?? 1;
  const hpTemp = character.hpTemp ?? 0;

  const hpPercent = Math.min(100, Math.max(0, (hpCurrent / hpMax) * 100));

  function adjustHp(delta: number) {
    const next = Math.max(0, Math.min(hpMax, hpCurrent + delta));
    if (next !== hpCurrent) {
      hpMutation.mutate({ hpCurrent: next });
    }
  }

  function adjustTemp(delta: number) {
    const next = Math.max(0, hpTemp + delta);
    if (next !== hpTemp) {
      hpMutation.mutate({ hpTemp: next });
    }
  }

  return (
    <div className="space-y-3">
      {/* HP Bar */}
      <div className="relative h-4 bg-muted rounded-full overflow-hidden">
        <motion.div
          className="absolute inset-y-0 left-0 bg-primary rounded-full"
          initial={false}
          animate={{ width: `${hpPercent}%` }}
          transition={{ type: 'spring', stiffness: 120, damping: 18 }}
        />
      </div>

      {/* HP Controls */}
      <div className="flex items-center gap-4">
        <div className="flex items-center gap-2 flex-1">
          <Button
            variant="outline"
            size="sm"
            onClick={() => adjustHp(-1)}
            disabled={hpMutation.isPending || hpCurrent <= 0}
            className="h-8 w-8 p-0"
            aria-label="Take 1 damage"
          >
            <Minus className="h-3.5 w-3.5" />
          </Button>

          <div className="flex-1 text-center">
            <span className="text-2xl font-bold text-foreground">{hpCurrent}</span>
            <span className="text-lg text-muted-foreground"> / {hpMax}</span>
            <p className="text-xs text-muted-foreground mt-0.5">Hit Points</p>
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={() => adjustHp(1)}
            disabled={hpMutation.isPending || hpCurrent >= hpMax}
            className="h-8 w-8 p-0"
            aria-label="Heal 1 HP"
          >
            <Plus className="h-3.5 w-3.5" />
          </Button>
        </div>

        {/* Temp HP */}
        <div className="flex flex-col items-center gap-1 border-l border-border pl-4">
          <div className="flex items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              onClick={() => adjustTemp(-1)}
              disabled={hpMutation.isPending || hpTemp <= 0}
              className="h-6 w-6 p-0"
              aria-label="Remove 1 temp HP"
            >
              <Minus className="h-2.5 w-2.5" />
            </Button>
            <span className="text-lg font-bold text-foreground w-8 text-center">{hpTemp}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => adjustTemp(1)}
              disabled={hpMutation.isPending}
              className="h-6 w-6 p-0"
              aria-label="Add 1 temp HP"
            >
              <Plus className="h-2.5 w-2.5" />
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">Temp HP</p>
        </div>
      </div>
    </div>
  );
}

// ---------- Loading skeleton ----------

function CharacterSheetSkeleton() {
  return (
    <div className="space-y-6 p-4">
      <div className="flex items-start justify-between">
        <div className="space-y-2">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-4 w-40" />
        </div>
        <Skeleton className="h-9 w-36" />
      </div>
      <Skeleton className="h-4 w-full rounded-full" />
      <div className="grid grid-cols-3 gap-2">
        {[0, 1, 2, 3, 4, 5].map((n) => (
          <Skeleton key={n} className="h-20" />
        ))}
      </div>
      <div className="flex gap-2">
        {[0, 1, 2, 3].map((n) => (
          <Skeleton key={n} className="h-14 w-16" />
        ))}
      </div>
    </div>
  );
}

// ---------- Overview tab ----------

interface OverviewTabProps {
  character: CharacterDetail;
  campaignId: string;
  characterId: string;
  onOpenDrawer: (slug: string, type: 'spell' | 'condition' | 'feat') => void;
}

function OverviewTab({ character, campaignId, characterId }: OverviewTabProps) {
  return (
    <div className="space-y-6 p-4">
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-[family-name:var(--font-display)] text-foreground leading-tight truncate">
            {character.name}
          </h1>
          <div className="flex items-center gap-2 mt-1 flex-wrap">
            <Badge variant="secondary" className="text-xs">
              {character.class} {character.level}
            </Badge>
            {character.subclass && (
              <Badge variant="outline" className="text-xs">
                {character.subclass}
              </Badge>
            )}
          </div>
          <p className="text-sm text-muted-foreground mt-1">
            {[character.race, character.background].filter(Boolean).join(' · ')}
          </p>
        </div>

        <DdbSyncButton
          campaignId={campaignId}
          characterId={characterId}
          lastSyncedAt={character.lastSyncedAt}
          ddbCharacterId={character.ddbCharacterId}
        />
      </div>

      {/* HP */}
      <HpSection character={character} campaignId={campaignId} characterId={characterId} />

      {/* Ability scores */}
      <div>
        <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
          Ability Scores
        </h2>
        <div className="grid grid-cols-3 gap-2">
          <StatBox label="STR" score={character.str} />
          <StatBox label="DEX" score={character.dex} />
          <StatBox label="CON" score={character.con} />
          <StatBox label="INT" score={character.int} />
          <StatBox label="WIS" score={character.wis} />
          <StatBox label="CHA" score={character.cha} />
        </div>
      </div>

      {/* Quick stats */}
      <div>
        <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
          Combat Stats
        </h2>
        <div className="flex gap-2 flex-wrap">
          <QuickStat label="AC" value={character.ac} />
          <QuickStat
            label="Speed"
            value={character.speed != null ? `${character.speed} ft` : null}
          />
          <QuickStat
            label="Initiative"
            value={
              character.initiativeModifier != null
                ? character.initiativeModifier >= 0
                  ? `+${character.initiativeModifier}`
                  : `${character.initiativeModifier}`
                : null
            }
          />
          <QuickStat
            label="Prof. Bonus"
            value={
              character.proficiencyBonus != null ? `+${character.proficiencyBonus}` : null
            }
          />
        </div>
      </div>

      {/* Currency */}
      {character.currency && (
        <div>
          <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
            Currency
          </h2>
          <div className="flex gap-3 flex-wrap text-sm">
            {(
              [
                ['pp', 'Platinum'],
                ['gp', 'Gold'],
                ['ep', 'Electrum'],
                ['sp', 'Silver'],
                ['cp', 'Copper'],
              ] as const
            ).map(([key, label]) => (
              <div key={key} className="flex flex-col items-center bg-muted rounded-lg px-3 py-2">
                <span className="font-bold text-foreground">
                  {character.currency![key]}
                </span>
                <span className="text-xs text-muted-foreground">{label}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- Features tab ----------

interface FeaturesTabProps {
  character: CharacterDetail;
  campaignId: string;
  characterId: string;
  onOpenDrawer: (slug: string, type: 'spell' | 'condition' | 'feat') => void;
}

function FeaturesTab({ character, campaignId, characterId, onOpenDrawer }: FeaturesTabProps) {
  const queryClient = useQueryClient();

  const featuresMutation = useMutation({
    mutationFn: (updatedFeatures: Feature[]) =>
      characters.updateResources(campaignId, characterId, {
        features: updatedFeatures,
      }),
    onMutate: async (updatedFeatures) => {
      await queryClient.cancelQueries({
        queryKey: queryKeys.characters.detail(campaignId, characterId),
      });
      const previous = queryClient.getQueryData<CharacterDetail>(
        queryKeys.characters.detail(campaignId, characterId),
      );
      if (previous) {
        queryClient.setQueryData<CharacterDetail>(
          queryKeys.characters.detail(campaignId, characterId),
          { ...previous, features: updatedFeatures },
        );
      }
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(
          queryKeys.characters.detail(campaignId, characterId),
          context.previous,
        );
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.characters.detail(campaignId, characterId),
      });
    },
  });

  const features = (character.features ?? []) as Feature[];

  function updateFeatureCharge(index: number, delta: number) {
    const updated = features.map((f, i) => {
      if (i !== index) return f;
      const current = f.charges ?? 0;
      const max = f.chargesMax ?? 0;
      const next = Math.max(0, Math.min(max, current + delta));
      return { ...f, charges: next };
    });
    featuresMutation.mutate(updated);
  }

  if (features.length === 0) {
    return (
      <div className="p-8 text-center">
        <p className="text-sm text-muted-foreground">No class features recorded.</p>
      </div>
    );
  }

  const withCharges = features.filter(
    (f) => f.chargesMax != null && f.chargesMax > 0,
  );
  const withoutCharges = features.filter(
    (f) => !(f.chargesMax != null && f.chargesMax > 0),
  );

  return (
    <div className="p-4 space-y-6">
      {withCharges.length > 0 && (
        <section>
          <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
            Limited Use Features
          </h2>
          <div className="bg-card rounded-lg border border-border px-3">
            {withCharges.map((feature, idx) => (
              <FeatureChargeCounter
                key={feature.slug ?? `${feature.name}-${idx}`}
                name={feature.name}
                slug={feature.slug}
                description={feature.description}
                charges={feature.charges ?? 0}
                chargesMax={feature.chargesMax ?? 0}
                onDecrement={() => updateFeatureCharge(features.indexOf(feature), -1)}
                onIncrement={() => updateFeatureCharge(features.indexOf(feature), 1)}
                isUpdating={featuresMutation.isPending}
                onLookup={
                  feature.slug
                    ? () => onOpenDrawer(feature.slug!, 'feat')
                    : undefined
                }
              />
            ))}
          </div>
        </section>
      )}

      {withoutCharges.length > 0 && (
        <section>
          <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
            Passive Features
          </h2>
          <div className="bg-card rounded-lg border border-border divide-y divide-border">
            {withoutCharges.map((feature, idx) => (
              <div
                key={feature.slug ?? `${feature.name}-${idx}`}
                className="px-3 py-2.5"
              >
                <button
                  onClick={
                    feature.slug
                      ? () => onOpenDrawer(feature.slug!, 'feat')
                      : undefined
                  }
                  disabled={!feature.slug}
                  className={[
                    'text-sm font-medium text-left',
                    feature.slug
                      ? 'text-accent hover:text-accent/80 transition-colors cursor-pointer'
                      : 'text-foreground cursor-default',
                  ].join(' ')}
                >
                  {feature.name}
                </button>
                {feature.description && (
                  <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">
                    {feature.description}
                  </p>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

// ---------- CharacterSheet ----------

interface CharacterSheetProps {
  campaignId: string;
  characterId: string;
}

export function CharacterSheet({ campaignId, characterId }: CharacterSheetProps) {
  const [drawer, setDrawer] = useState<DrawerState>({ open: false });

  const {
    data: character,
    isLoading,
    isError,
    refetch,
  } = useQuery<CharacterDetail>({
    queryKey: queryKeys.characters.detail(campaignId, characterId),
    queryFn: () => characters.get(campaignId, characterId),
    enabled: !!campaignId && !!characterId,
  });

  function openDrawer(slug: string, type: 'spell' | 'condition' | 'feat') {
    setDrawer({ open: true, slug, type });
  }

  if (isLoading) {
    return <CharacterSheetSkeleton />;
  }

  if (isError || !character) {
    return (
      <div className="flex flex-col items-center gap-4 p-8 text-center">
        <p className="text-destructive text-sm">Failed to load character sheet.</p>
        <Button variant="outline" size="sm" onClick={() => void refetch()}>
          Retry
        </Button>
      </div>
    );
  }

  return (
    <>
      <Tabs defaultValue="overview" className="flex flex-col flex-1">
        <TabsList className="w-full rounded-none border-b border-border bg-card shrink-0 h-auto p-0 justify-start overflow-x-auto">
          {['overview', 'features', 'spells', 'inventory', 'notes'].map((tab) => (
            <TabsTrigger
              key={tab}
              value={tab}
              className="capitalize shrink-0 rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-4 py-2.5 text-sm"
            >
              {tab}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="overview" className="mt-0 flex-1">
          <OverviewTab
            character={character}
            campaignId={campaignId}
            characterId={characterId}
            onOpenDrawer={openDrawer}
          />
        </TabsContent>

        <TabsContent value="features" className="mt-0 flex-1">
          <FeaturesTab
            character={character}
            campaignId={campaignId}
            characterId={characterId}
            onOpenDrawer={openDrawer}
          />
        </TabsContent>

        <TabsContent value="spells" className="mt-0 flex-1">
          <SpellsPanel campaignId={campaignId} characterId={characterId} />
        </TabsContent>

        <TabsContent value="inventory" className="mt-0 flex-1">
          <PersonalInventory campaignId={campaignId} characterId={characterId} />
        </TabsContent>

        <TabsContent value="notes" className="mt-0 flex-1">
          <NotesEditor campaignId={campaignId} characterId={characterId} initialNotes={character.notes ?? ''} />
        </TabsContent>
      </Tabs>

      <RulesLookupDrawer
        slug={drawer.slug}
        type={drawer.type}
        open={drawer.open}
        onClose={() => setDrawer({ open: false })}
      />
    </>
  );
}
