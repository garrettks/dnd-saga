'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search, X } from 'lucide-react';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { rules, type CharacterSpell } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';

type RuleType = 'spell' | 'condition' | 'feat';

interface RulesLookupDrawerProps {
  slug?: string;
  type?: RuleType;
  open: boolean;
  onClose: () => void;
  characterSpells?: CharacterSpell[];
}

// ---------- Typed shapes for rule results ----------

interface SpellDetail {
  name?: string;
  desc?: string | string[];
  higher_level?: string | string[];
  range?: string;
  components?: string[];
  material?: string;
  ritual?: boolean;
  duration?: string;
  concentration?: boolean;
  casting_time?: string;
  level?: number;
  school?: { name?: string };
  damage?: { damage_type?: { name?: string }; damage_at_slot_level?: Record<string, string> };
}

interface GenericRule {
  name?: string;
  desc?: string | string[];
  [key: string]: unknown;
}

function descToString(desc: string | string[] | undefined): string {
  if (!desc) return '';
  if (Array.isArray(desc)) return desc.join('\n\n');
  return desc;
}

// ---------- Search mode sub-component ----------

interface SearchResult {
  slug?: string;
  name?: string;
  document__title?: string;
}

interface SearchResultsData {
  results?: SearchResult[];
}

function SearchMode({ onSelect }: { onSelect: (slug: string, type: RuleType) => void }) {
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');

  // Simple debounce via onChange
  function handleChange(value: string) {
    setQuery(value);
    clearTimeout((handleChange as { _t?: ReturnType<typeof setTimeout> })._t);
    (handleChange as { _t?: ReturnType<typeof setTimeout> })._t = setTimeout(
      () => setDebouncedQuery(value),
      350,
    );
  }

  const { data, isLoading } = useQuery<SearchResultsData>({
    queryKey: queryKeys.rules.search(debouncedQuery),
    queryFn: () => rules.search(debouncedQuery) as Promise<SearchResultsData>,
    enabled: debouncedQuery.trim().length > 1,
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <input
          type="text"
          placeholder="Search spells, conditions, feats…"
          value={query}
          onChange={(e) => handleChange(e.target.value)}
          className="w-full bg-muted border border-border rounded-md pl-9 pr-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary"
        />
      </div>

      {isLoading && (
        <div className="space-y-2">
          {[1, 2, 3].map((n) => (
            <Skeleton key={n} className="h-10 w-full" />
          ))}
        </div>
      )}

      {data?.results && data.results.length > 0 && (
        <ul className="space-y-1">
          {data.results.map((result, idx) => (
            <li key={result.slug ?? idx}>
              <button
                onClick={() => result.slug && onSelect(result.slug, 'spell')}
                className="w-full text-left px-3 py-2 rounded-md hover:bg-muted transition-colors text-sm text-foreground"
              >
                <span className="font-medium">{result.name ?? result.slug}</span>
                {result.document__title && (
                  <span className="text-xs text-muted-foreground ml-2">
                    {result.document__title}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}

      {data?.results && data.results.length === 0 && debouncedQuery.length > 1 && (
        <p className="text-sm text-muted-foreground text-center py-4">No results found.</p>
      )}
    </div>
  );
}

// ---------- Detail view ----------

function SpellDetailView({ slug, characterSpells }: { slug: string; characterSpells?: CharacterSpell[] }) {
  const { data: rulesData, isLoading, isError } = useQuery<SpellDetail>({
    queryKey: queryKeys.rules.spell(slug),
    queryFn: () => rules.spell(slug) as Promise<SpellDetail>,
    enabled: !!slug,
  });

  if (isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  // Fall back to DDB-stored character spell data for non-SRD spells
  const fallback = (isError || !rulesData)
    ? characterSpells?.find((s) => s.slug === slug)
    : undefined;

  const data: SpellDetail | undefined = rulesData ?? (fallback ? {
    name: fallback.name,
    desc: fallback.description || undefined,
    higher_level: fallback.higherLevelDescription || undefined,
    range: fallback.range ?? undefined,
    components: fallback.components,
    material: fallback.material ?? undefined,
    ritual: fallback.ritual,
    duration: fallback.duration ?? undefined,
    concentration: fallback.concentration,
    casting_time: fallback.castingTime ?? undefined,
    level: fallback.level,
    school: fallback.school ? { name: fallback.school } : undefined,
  } : undefined);

  if (!data) {
    return (
      <p className="text-sm text-muted-foreground">Spell details not available for this entry.</p>
    );
  }

  const levelLabel = data.level === 0 ? 'Cantrip' : `Level ${data.level}`;
  const school = data.school?.name ?? '';

  return (
    <div className="space-y-4 overflow-y-auto max-h-[70vh] pr-1">
      <div>
        <h2 className="text-xl font-[family-name:var(--font-display)] text-foreground">
          {data.name ?? slug}
        </h2>
        <p className="text-sm text-muted-foreground">
          {levelLabel}
          {school ? ` · ${school}` : ''}
        </p>
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        {data.casting_time && (
          <>
            <dt className="text-muted-foreground">Casting Time</dt>
            <dd className="text-foreground">{data.casting_time}</dd>
          </>
        )}
        {data.range && (
          <>
            <dt className="text-muted-foreground">Range</dt>
            <dd className="text-foreground">{data.range}</dd>
          </>
        )}
        {data.duration && (
          <>
            <dt className="text-muted-foreground">Duration</dt>
            <dd className="text-foreground">
              {data.concentration ? 'Concentration, ' : ''}
              {data.duration}
            </dd>
          </>
        )}
        {data.components && data.components.length > 0 && (
          <>
            <dt className="text-muted-foreground">Components</dt>
            <dd className="text-foreground">
              {data.components.join(', ')}
              {data.material ? ` (${data.material})` : ''}
            </dd>
          </>
        )}
        {data.damage?.damage_type?.name && (
          <>
            <dt className="text-muted-foreground">Damage Type</dt>
            <dd className="text-foreground">{data.damage.damage_type.name}</dd>
          </>
        )}
      </dl>

      {data.desc && (
        <div className="text-sm text-foreground space-y-2">
          {descToString(data.desc)
            .split('\n\n')
            .map((para, i) => (
              <p key={i}>{para}</p>
            ))}
        </div>
      )}

      {data.higher_level && descToString(data.higher_level) && (
        <div className="text-sm space-y-1">
          <p className="font-semibold text-muted-foreground">At Higher Levels</p>
          <p className="text-foreground">{descToString(data.higher_level)}</p>
        </div>
      )}
    </div>
  );
}

function ConditionDetailView({ slug }: { slug: string }) {
  const { data, isLoading, isError } = useQuery<GenericRule>({
    queryKey: queryKeys.rules.condition(slug),
    queryFn: () => rules.condition(slug) as Promise<GenericRule>,
    enabled: !!slug,
  });

  if (isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (isError || !data) {
    return (
      <p className="text-sm text-destructive">Failed to load condition details. Please try again.</p>
    );
  }

  return (
    <div className="space-y-4 overflow-y-auto max-h-[70vh] pr-1">
      <h2 className="text-xl font-[family-name:var(--font-display)] text-foreground">
        {data.name ?? slug}
      </h2>
      {data.desc && (
        <div className="text-sm text-foreground space-y-2">
          {descToString(data.desc as string | string[])
            .split('\n\n')
            .map((para, i) => (
              <p key={i}>{para}</p>
            ))}
        </div>
      )}
    </div>
  );
}

function FeatDetailView({ slug }: { slug: string }) {
  const { data, isLoading, isError } = useQuery<GenericRule>({
    queryKey: ['rules', 'feats', slug] as const,
    queryFn: () => rules.feat(slug) as Promise<GenericRule>,
    enabled: !!slug,
  });

  if (isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (isError || !data) {
    return (
      <p className="text-sm text-destructive">Failed to load feat details. Please try again.</p>
    );
  }

  return (
    <div className="space-y-4 overflow-y-auto max-h-[70vh] pr-1">
      <h2 className="text-xl font-[family-name:var(--font-display)] text-foreground">
        {data.name ?? slug}
      </h2>
      {data.desc && (
        <div className="text-sm text-foreground space-y-2">
          {descToString(data.desc as string | string[])
            .split('\n\n')
            .map((para, i) => (
              <p key={i}>{para}</p>
            ))}
        </div>
      )}
    </div>
  );
}

// ---------- Main drawer ----------

export function RulesLookupDrawer({ slug, type = 'spell', open, onClose, characterSpells }: RulesLookupDrawerProps) {
  const [selectedSlug, setSelectedSlug] = useState<string | undefined>(slug);
  const [selectedType, setSelectedType] = useState<RuleType>(type);

  // Sync external slug changes
  if (slug !== selectedSlug && slug !== undefined) {
    setSelectedSlug(slug);
    setSelectedType(type);
  }
  if (!open && selectedSlug !== slug) {
    // Reset when drawer closes
  }

  function handleSelect(newSlug: string, newType: RuleType) {
    setSelectedSlug(newSlug);
    setSelectedType(newType);
  }

  function handleOpenChange(isOpen: boolean) {
    if (!isOpen) {
      onClose();
    }
  }

  const showSearch = !selectedSlug;

  return (
    <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetContent side="bottom" className="h-[80vh] flex flex-col gap-0 pb-safe">
        <SheetHeader className="pb-4 border-b border-border">
          <div className="flex items-center justify-between">
            <SheetTitle className="font-[family-name:var(--font-display)]">
              {showSearch ? 'Rules Lookup' : 'Rule Detail'}
            </SheetTitle>
            {selectedSlug && !slug && (
              <button
                onClick={() => setSelectedSlug(undefined)}
                className="text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1"
              >
                <X className="h-3 w-3" />
                Search
              </button>
            )}
          </div>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto pt-4">
          {showSearch ? (
            <SearchMode onSelect={handleSelect} />
          ) : (
            <>
              {selectedType === 'spell' && <SpellDetailView slug={selectedSlug} characterSpells={characterSpells} />}
              {selectedType === 'condition' && <ConditionDetailView slug={selectedSlug} />}
              {selectedType === 'feat' && <FeatDetailView slug={selectedSlug} />}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
