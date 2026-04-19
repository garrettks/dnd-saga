'use client';

import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { campaigns } from '@/lib/api';
import type { CampaignDetail } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { Skeleton } from '@/components/ui/skeleton';
import { CharacterSheet } from '@/components/character/CharacterSheet';
import { PlayerCharacterLinkCard } from '@/components/settings/PlayerCharacterLinkCard';

export default function CharacterPage() {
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
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-64 w-full" />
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
          {isDm ? 'Dungeon Masters do not have a character sheet.' : 'No character linked.'}
        </p>
        <p className="text-sm text-muted-foreground">
          {isDm
            ? 'You can manage the campaign and NPCs from the main campaign view.'
            : 'Ask your DM to link a character to your account.'}
        </p>
        {!isDm && <PlayerCharacterLinkCard campaignId={campaignId} />}
      </main>
    );
  }

  return (
    <main className="flex-1 flex flex-col pb-20">
      <CharacterSheet campaignId={campaignId} characterId={characterId} />
    </main>
  );
}
