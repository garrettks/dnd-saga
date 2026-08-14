'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { rules } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import {
  Command,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
} from '@/components/ui/command';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Plus } from 'lucide-react';

export interface EnemyData {
  name: string;
  hpMax: number;
  ac: number;
  initiativeModifier: number;
  speed?: string;
  creatureType?: string;
  cr?: string;
  damageResistances: string[];
  damageImmunities: string[];
  damageVulnerabilities: string[];
  legendaryResistance?: number;
  str?: number;
  dex?: number;
  con?: number;
  int?: number;
  wis?: number;
  cha?: number;
  profile?: Record<string, unknown>;
  perceptionDc?: number | null;
}

export interface SrdResult {
  name?: string;
  slug?: string;
  cr?: string;
  type?: string;
  hit_points?: number;
  armor_class?: number | { value: number }[];
  speed?: string;
  damage_resistances?: unknown;
  damage_immunities?: unknown;
  damage_vulnerabilities?: unknown;
  profile?: Record<string, unknown>;
  perception_dc?: number | null;
  [key: string]: unknown;
}

interface RulesSearchResponse {
  results?: unknown;
}

function parseAc(ac: SrdResult['armor_class']): number {
  if (typeof ac === 'number') return ac;
  if (Array.isArray(ac) && ac.length > 0) return ac[0].value ?? 0;
  return 10;
}

function extractResults(payload: RulesSearchResponse | undefined): SrdResult[] {
  const topLevel = payload?.results;
  if (Array.isArray(topLevel)) {
    return topLevel.filter((r): r is SrdResult => typeof r === 'object' && r !== null);
  }

  if (topLevel && typeof topLevel === 'object') {
    const nested = (topLevel as { results?: unknown }).results;
    if (Array.isArray(nested)) {
      return nested.filter((r): r is SrdResult => typeof r === 'object' && r !== null);
    }
  }

  return [];
}

// Map a raw SRD monster search result into the editable enemy shape. Preserves
// the rich `profile` (actions, traits, senses, …) so combat and NPC stat blocks
// keep full fidelity while remaining editable by the DM.
export function srdResultToEnemyData(result: SrdResult): EnemyData {
  return {
    name: result.name ?? 'Unknown',
    hpMax: typeof result.hit_points === 'number' ? result.hit_points : 10,
    ac: parseAc(result.armor_class),
    initiativeModifier: 0,
    speed: typeof result.speed === 'string' ? result.speed : undefined,
    creatureType: result.type ?? undefined,
    cr: result.cr ?? undefined,
    damageResistances: Array.isArray(result.damage_resistances)
      ? result.damage_resistances.filter((v): v is string => typeof v === 'string')
      : [],
    damageImmunities: Array.isArray(result.damage_immunities)
      ? result.damage_immunities.filter((v): v is string => typeof v === 'string')
      : [],
    damageVulnerabilities: Array.isArray(result.damage_vulnerabilities)
      ? result.damage_vulnerabilities.filter((v): v is string => typeof v === 'string')
      : [],
    str: srdAbility(result, 'strength'),
    dex: srdAbility(result, 'dexterity'),
    con: srdAbility(result, 'constitution'),
    int: srdAbility(result, 'intelligence'),
    wis: srdAbility(result, 'wisdom'),
    cha: srdAbility(result, 'charisma'),
    profile: result.profile && typeof result.profile === 'object' ? result.profile : {},
    perceptionDc: typeof result.perception_dc === 'number' ? result.perception_dc : null,
  };
}

function srdAbility(result: SrdResult, key: string): number {
  const v = result[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : 10;
}

interface EnemyRosterSearchProps {
  onAdd: (enemy: EnemyData) => void;
}

export function EnemyRosterSearch({ onAdd }: EnemyRosterSearchProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');

  // Debounce: update debouncedQuery 300ms after typing stops
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchQuery);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const { data, isLoading, isError } = useQuery<RulesSearchResponse>({
    queryKey: queryKeys.rules.monstersSearch(debouncedQuery),
    queryFn: () => rules.monstersSearch(debouncedQuery),
    enabled: debouncedQuery.trim().length >= 2,
    staleTime: 60_000,
  });

  const results = extractResults(data);

  function handleAdd(result: SrdResult) {
    onAdd(srdResultToEnemyData(result));
  }

  return (
    <div className="space-y-1">
      <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">
        Search SRD Library
      </p>
      <Command
        className="rounded-lg border border-zinc-700 bg-zinc-900"
        shouldFilter={false}
      >
        <CommandInput
          placeholder="Search monsters by name…"
          value={searchQuery}
          onValueChange={setSearchQuery}
        />
        <CommandList>
          {debouncedQuery.trim().length < 2 ? (
            <CommandEmpty className="py-4 text-xs text-muted-foreground">
              Type at least 2 characters to search
            </CommandEmpty>
          ) : isLoading ? (
            <div className="p-3 space-y-2">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-3/4" />
            </div>
          ) : isError ? (
            <CommandEmpty className="py-4 text-xs text-red-400">
              Search failed. Check connection.
            </CommandEmpty>
          ) : results.length === 0 ? (
            <CommandEmpty className="py-4 text-xs text-muted-foreground">
              No results for &ldquo;{debouncedQuery}&rdquo;
            </CommandEmpty>
          ) : (
            <CommandGroup heading="SRD Monsters">
              {results.slice(0, 20).map((result, idx) => (
                <CommandItem
                  key={`${result.slug ?? 'result'}-${result.name ?? 'unknown'}-${idx}`}
                  value={typeof result.name === 'string' ? result.name : String(idx)}
                  onSelect={() => handleAdd(result)}
                  className="flex items-center justify-between cursor-pointer"
                >
                  <div className="flex-1 min-w-0">
                    <span className="text-sm font-medium text-foreground">
                      {result.name ?? 'Unknown'}
                    </span>
                    <div className="flex gap-2 text-xs text-muted-foreground mt-0.5">
                      {result.cr && <span>CR {result.cr}</span>}
                      {result.type && <span>{result.type}</span>}
                    </div>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs shrink-0 ml-2"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleAdd(result);
                    }}
                  >
                    <Plus size={12} className="mr-1" />
                    Add
                  </Button>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
        </CommandList>
      </Command>
    </div>
  );
}
