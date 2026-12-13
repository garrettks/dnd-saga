'use client';

import { useMemo, useState } from 'react';
import { useParams } from 'next/navigation';
import { useQueries, useQuery } from '@tanstack/react-query';
import { campaigns, characters } from '@/lib/api';
import type { CampaignDetail, Character } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { Skeleton } from '@/components/ui/skeleton';
import { SpellsPanel } from '@/components/character/SpellsPanel';
import { characterHasSpellcasting } from '@/lib/spellcasting';

export default function SpellsPage() {
  const params = useParams();
  const campaignId = params.campaignId as string;

  const currentUser = useDndStore((s) => s.currentUser);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const { data: campaign, isLoading, isError } = useQuery<CampaignDetail>({
    queryKey: queryKeys.campaigns.detail(campaignId),
    queryFn: () => campaigns.get(campaignId),
    enabled: !!campaignId,
  });

  const { data: party, isLoading: partyLoading } = useQuery<Character[]>({
    queryKey: queryKeys.characters.list(campaignId),
    queryFn: () => characters.list(campaignId),
    enabled: !!campaignId && !!currentUser,
  });

  const member = campaign?.members.find((m) => m.userId === currentUser?.userId);
  const ownCharacterId = member?.characterId ?? null;

  const controlled = useMemo(() => {
    if (!currentUser) return [];
    const entries: { id: string; name: string; kind: 'pc' | 'companion' }[] = [];
    if (ownCharacterId) {
      entries.push({
        id: ownCharacterId,
        name: member?.characterName ?? 'Your character',
        kind: 'pc',
      });
    }
    for (const companion of party ?? []) {
      if (companion.kind === 'companion' && companion.assignedUserId === currentUser.userId) {
        entries.push({
          id: companion.characterId,
          name: companion.name,
          kind: 'companion',
        });
      }
    }
    return entries;
  }, [currentUser, ownCharacterId, member?.characterName, party]);

  const detailQueries = useQueries({
    queries: controlled.map((entry) => ({
      queryKey: queryKeys.characters.detail(campaignId, entry.id),
      queryFn: () => characters.get(campaignId, entry.id),
      enabled: !!campaignId,
    })),
  });

  const casters = controlled.filter((_, index) =>
    characterHasSpellcasting(detailQueries[index]?.data),
  );
  const detailsPending = detailQueries.some((query) => query.isLoading);
  const activeId =
    selectedId && casters.some((caster) => caster.id === selectedId)
      ? selectedId
      : casters[0]?.id ?? null;
  const active = casters.find((caster) => caster.id === activeId) ?? null;

  if (!currentUser) {
    return (
      <main className="flex-1 p-6 pb-20 flex items-center justify-center">
        <p className="text-sm text-muted-foreground">Not signed in.</p>
      </main>
    );
  }

  if (isError || (!isLoading && !campaign)) {
    return (
      <main className="flex-1 p-6 pb-20 flex items-center justify-center">
        <p className="text-sm text-destructive">Failed to load campaign data.</p>
      </main>
    );
  }

  if (isLoading || !campaign || ((partyLoading || detailsPending) && !active)) {
    return (
      <main className="flex-1 p-4 pb-20 space-y-4">
        <Skeleton className="h-6 w-24" />
        <Skeleton className="h-4 w-32" />
        {[0, 1, 2].map((n) => (
          <Skeleton key={n} className="h-10 w-full" />
        ))}
      </main>
    );
  }

  if (controlled.length === 0) {
    const isDm = member?.role === 'dm';
    return (
      <main className="flex-1 p-6 pb-20 flex flex-col items-center justify-center gap-3 text-center">
        <p className="text-foreground font-medium">
          {isDm ? 'Spell list is not available for Dungeon Masters.' : 'No character linked.'}
        </p>
        <p className="text-sm text-muted-foreground">
          {isDm
            ? 'You can view spell rules in the rules lookup from the character sheet.'
            : 'Ask your DM to link a character to your account.'}
        </p>
      </main>
    );
  }

  if (!active) {
    return (
      <main className="flex-1 p-6 pb-20 flex flex-col items-center justify-center gap-3 text-center">
        <p className="text-foreground font-medium">No spell sheets yet.</p>
        <p className="text-sm text-muted-foreground">
          None of the characters you control have spells.
        </p>
      </main>
    );
  }

  return (
    <main className="flex-1 flex flex-col pb-20">
      <div className="px-4 pt-4 pb-2">
        <h1 className="text-xl font-[family-name:var(--font-display)] text-foreground">
          Spells
        </h1>
        <p className="text-sm text-muted-foreground">
          {active.kind === 'companion' ? `${active.name} · Companion` : active.name}
        </p>
      </div>
      {casters.length > 1 && (
        <div className="flex gap-2 overflow-x-auto px-4 pb-2">
          {casters.map((caster) => {
            const selected = caster.id === active.id;
            return (
              <button
                key={caster.id}
                type="button"
                onClick={() => setSelectedId(caster.id)}
                aria-pressed={selected}
                className={[
                  'shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                  selected
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-card text-muted-foreground hover:text-foreground',
                ].join(' ')}
              >
                {caster.name}
                {caster.kind === 'companion' ? ' · Companion' : ''}
              </button>
            );
          })}
        </div>
      )}
      <SpellsPanel campaignId={campaignId} characterId={active.id} />
    </main>
  );
}
