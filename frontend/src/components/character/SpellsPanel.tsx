'use client';

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Skeleton } from '@/components/ui/skeleton';
import { characters } from '@/lib/api';
import type { CharacterDetail } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { SpellSlotPips } from './SpellSlotPips';
import { RulesLookupDrawer } from './RulesLookupDrawer';

// ---------- Types ----------

interface Spell {
  name: string;
  slug?: string;
  level: number; // 0 = cantrip
  school?: string | null;
  castingTime?: string | null;
  range?: string | null;
  components?: string[];
  duration?: string | null;
  description?: string;
}

interface SpellsPanelProps {
  campaignId: string;
  characterId: string;
}

interface DrawerState {
  open: boolean;
  slug?: string;
}

// ---------- Helpers ----------

function groupByLevel(spells: Spell[]): Map<number, Spell[]> {
  const map = new Map<number, Spell[]>();
  for (const spell of spells) {
    const existing = map.get(spell.level) ?? [];
    existing.push(spell);
    map.set(spell.level, existing);
  }
  return map;
}

function levelLabel(level: number): string {
  return level === 0 ? 'Cantrips' : `Level ${level}`;
}

// ---------- SpellsPanel ----------

export function SpellsPanel({ campaignId, characterId }: SpellsPanelProps) {
  const queryClient = useQueryClient();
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

  const slotMutation = useMutation({
    mutationFn: (newSlots: Record<string, number>) =>
      characters.updateResources(campaignId, characterId, { spellSlots: newSlots }),
    onMutate: async (newSlots) => {
      // Optimistic update
      await queryClient.cancelQueries({
        queryKey: queryKeys.characters.detail(campaignId, characterId),
      });
      const previous = queryClient.getQueryData<CharacterDetail>(
        queryKeys.characters.detail(campaignId, characterId),
      );
      if (previous) {
        queryClient.setQueryData<CharacterDetail>(
          queryKeys.characters.detail(campaignId, characterId),
          { ...previous, spellSlots: newSlots },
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

  function handleSlotToggle(level: number, newCurrent: number) {
    if (!character?.spellSlots) return;
    const updated = { ...character.spellSlots, [String(level)]: newCurrent };
    slotMutation.mutate(updated);
  }

  if (isLoading) {
    return (
      <div className="space-y-6 p-4">
        {[0, 1, 2, 3].map((n) => (
          <div key={n} className="space-y-2">
            <Skeleton className="h-5 w-24" />
            <Skeleton className="h-4 w-32" />
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-8 w-full" />
            ))}
          </div>
        ))}
      </div>
    );
  }

  if (isError || !character) {
    return (
      <div className="flex flex-col items-center gap-3 p-8 text-center">
        <p className="text-sm text-destructive">Failed to load spell list.</p>
        <button
          onClick={() => void refetch()}
          className="text-sm text-accent hover:underline"
        >
          Try again
        </button>
      </div>
    );
  }

  const spells = (character.spells ?? []) as Spell[];
  const spellSlots = character.spellSlots ?? {};
  const spellSlotsMax = character.spellSlotsMax ?? {};
  const spellcasting = character.spellcasting ?? [];
  const grouped = groupByLevel(spells);

  // Sort levels: 0 (cantrips) first, then 1..9
  const levels = Array.from(grouped.keys()).sort((a, b) => a - b);

  if (levels.length === 0) {
    return (
      <div className="p-8 text-center">
        <p className="text-sm text-muted-foreground">No spells found for this character.</p>
      </div>
    );
  }

  return (
    <>
      <div className="space-y-6 p-4">
        {spellcasting.length > 0 && (
          <section className="rounded-lg border border-border p-3">
            <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-2">
              Spellcasting
            </h3>
            <div className="space-y-2">
              {spellcasting.map((entry) => (
                <div
                  key={entry.className}
                  className="rounded-md border border-border px-3 py-2 text-sm"
                >
                  <p className="font-medium text-foreground">{entry.className}</p>
                  <p className="text-xs text-muted-foreground">
                    Ability: {entry.ability.toUpperCase()} · Spell Save DC {entry.saveDc} · Spell Attack +{entry.attackBonus}
                  </p>
                </div>
              ))}
            </div>
          </section>
        )}

        {levels.map((level) => {
          const levelSpells = grouped.get(level) ?? [];
          const current = spellSlots[String(level)] ?? 0;
          const max = spellSlotsMax[String(level)] ?? 0;
          const hasSlots = level > 0 && max > 0;

          return (
            <section key={level}>
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">
                  {levelLabel(level)}
                </h3>
                {hasSlots && (
                  <SpellSlotPips
                    level={level}
                    current={current}
                    max={max}
                    onToggle={(newCurrent) => handleSlotToggle(level, newCurrent)}
                    isUpdating={slotMutation.isPending}
                  />
                )}
              </div>

              <ul className="space-y-0.5">
                {levelSpells.map((spell, idx) => (
                  <li key={`${level}-${idx}-${spell.slug ?? spell.name}`}>
                    <button
                      onClick={() =>
                        spell.slug
                          ? setDrawer({ open: true, slug: spell.slug })
                          : undefined
                      }
                      disabled={!spell.slug}
                      className={[
                        'w-full text-left px-3 py-2 rounded-md text-sm transition-colors',
                        spell.slug
                          ? 'text-accent hover:bg-muted cursor-pointer'
                          : 'text-foreground cursor-default',
                      ].join(' ')}
                    >
                      {spell.name}
                      {spell.school && (
                        <span className="text-xs text-muted-foreground ml-2">({spell.school})</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>

      <RulesLookupDrawer
        slug={drawer.slug}
        type="spell"
        open={drawer.open}
        onClose={() => setDrawer({ open: false })}
        characterSpells={character.spells ?? undefined}
      />
    </>
  );
}
