'use client';

import { useState, useCallback } from 'react';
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
}

interface SrdResult {
  name?: string;
  slug?: string;
  cr?: string;
  type?: string;
  hit_points?: number;
  armor_class?: number | { value: number }[];
  [key: string]: unknown;
}

function parseAc(ac: SrdResult['armor_class']): number {
  if (typeof ac === 'number') return ac;
  if (Array.isArray(ac) && ac.length > 0) return ac[0].value ?? 0;
  return 10;
}

interface EnemyRosterSearchProps {
  onAdd: (enemy: EnemyData) => void;
}

export function EnemyRosterSearch({ onAdd }: EnemyRosterSearchProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');

  // Debounce: update debouncedQuery 300ms after typing stops
  const handleInput = useCallback((value: string) => {
    setSearchQuery(value);
    const timer = setTimeout(() => setDebouncedQuery(value), 300);
    return () => clearTimeout(timer);
  }, []);

  const { data, isLoading, isError } = useQuery({
    queryKey: queryKeys.rules.search(debouncedQuery),
    queryFn: () => rules.search(debouncedQuery),
    enabled: debouncedQuery.trim().length >= 2,
    staleTime: 60_000,
  });

  const results = (data?.results ?? []) as SrdResult[];

  function handleAdd(result: SrdResult) {
    const enemy: EnemyData = {
      name: result.name ?? 'Unknown',
      hpMax: typeof result.hit_points === 'number' ? result.hit_points : 10,
      ac: parseAc(result.armor_class),
      initiativeModifier: 0,
      speed: undefined,
      creatureType: result.type ?? undefined,
      cr: result.cr ?? undefined,
      damageResistances: [],
      damageImmunities: [],
      damageVulnerabilities: [],
    };
    onAdd(enemy);
  }

  return (
    <div className="space-y-1">
      <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">
        Search SRD Library
      </p>
      <Command className="rounded-lg border border-zinc-700 bg-zinc-900">
        <CommandInput
          placeholder="Search monsters by name or CR…"
          value={searchQuery}
          onValueChange={handleInput}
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
                  key={result.slug ?? idx}
                  value={result.name ?? String(idx)}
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
