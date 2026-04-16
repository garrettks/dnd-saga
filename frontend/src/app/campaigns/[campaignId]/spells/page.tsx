'use client';

import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { campaigns } from '@/lib/api';
import type { CampaignDetail } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { Skeleton } from '@/components/ui/skeleton';
import { SpellsPanel } from '@/components/character/SpellsPanel';

export default function SpellsPage() {
  const params = useParams();
  const campaignId = params.campaignId as string;

  const currentUser = useDndStore((s) => s.currentUser);

  const { data: campaign, isLoading, isError } = useQuery<CampaignDetail>({
    queryKey: queryKeys.campaigns.detail(campaignId),
    queryFn: () => campaigns.get(campaignId),
    enabled: !!campaignId,
  });

  if (!currentUser) {
    return (
      <main className="flex-1 p-6 pb-20 flex items-center justify-center">
        <p className="text-sm text-muted-foreground">Not signed in.</p>
      </main>
    );
  }

  if (isLoading) {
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

  if (isError || !campaign) {
    return (
      <main className="flex-1 p-6 pb-20 flex items-center justify-center">
        <p className="text-sm text-destructive">Failed to load campaign data.</p>
      </main>
    );
  }

  const member = campaign.members.find((m) => m.userId === currentUser.userId);
  const characterId = member?.characterId ?? null;

  if (!characterId) {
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

  return (
    <main className="flex-1 flex flex-col pb-20">
      <div className="px-4 pt-4 pb-2">
        <h1 className="text-xl font-[family-name:var(--font-display)] text-foreground">
          Spells
        </h1>
        <p className="text-sm text-muted-foreground">{member?.characterName ?? 'Your character'}</p>
      </div>
      <SpellsPanel campaignId={campaignId} characterId={characterId} />
    </main>
  );
}

