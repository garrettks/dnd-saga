'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ShieldOff } from 'lucide-react';
import { campaigns, characters } from '@/lib/api';
import type { CampaignDetail, CharacterDetail } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Skeleton } from '@/components/ui/skeleton';
import { CharacterSheet } from '@/components/character/CharacterSheet';
import { useDndStore } from '@/store';

export default function PartyCharacterPage() {
  const params = useParams();
  const campaignId = params.campaignId as string;
  const characterId = params.characterId as string;
  const currentUser = useDndStore((s) => s.currentUser);

  const {
    data: campaign,
    isLoading,
    isError,
  } = useQuery<CampaignDetail>({
    queryKey: queryKeys.campaigns.detail(campaignId),
    queryFn: () => campaigns.get(campaignId),
    enabled: !!campaignId,
  });
  const { data: character, isLoading: characterLoading } = useQuery<CharacterDetail>({
    queryKey: queryKeys.characters.detail(campaignId, characterId),
    queryFn: () => characters.get(campaignId, characterId),
    enabled: !!campaignId && !!characterId && !!campaign,
  });

  if (isLoading) {
    return (
      <main className="flex-1 p-4 pb-24 space-y-4">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-64 w-full" />
      </main>
    );
  }

  if (isError || !campaign) {
    return (
      <main className="flex-1 p-4 pb-24 flex flex-col items-center justify-center gap-2 text-center">
        <ShieldOff size={36} className="text-red-500 opacity-50" />
        <p className="text-sm text-muted-foreground">Failed to load campaign.</p>
      </main>
    );
  }

  if (campaign.role !== 'dm' && characterLoading) {
    return (
      <main className="flex-1 p-4 pb-24 space-y-4">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-64 w-full" />
      </main>
    );
  }

  const canOpenSheet =
    campaign.role === 'dm' ||
    (!!currentUser && character?.kind === 'companion' && character.assignedUserId === currentUser.userId);

  if (!canOpenSheet) {
    return (
      <main className="flex-1 p-4 pb-24 flex flex-col items-center justify-center gap-2 text-center">
        <ShieldOff size={36} className="text-muted-foreground opacity-40" />
        <p className="text-sm text-muted-foreground">You do not control this party member.</p>
      </main>
    );
  }

  const member = campaign.members.find((m) => m.characterId === characterId);
  const assignedMember =
    character?.assignedUserId
      ? campaign.members.find((m) => m.userId === character.assignedUserId)
      : undefined;

  return (
    <main className="flex-1 flex flex-col pb-20">
      <div className="flex items-center justify-between gap-3 border-b border-border bg-card/50 px-4 py-2">
        <Link
          href={
            campaign.role === 'dm'
              ? `/campaigns/${campaignId}/party`
              : `/campaigns/${campaignId}/character`
          }
          className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:text-primary/90"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
          {campaign.role === 'dm' ? 'Back to Party' : 'Back to Character'}
        </Link>
        {(member || character?.kind === 'companion') && (
          <span className="truncate text-xs text-muted-foreground">
            {member
              ? `Played by ${member.displayName}`
              : assignedMember
                ? `Companion assigned to ${assignedMember.displayName}`
                : 'Companion controlled by the DM'}
          </span>
        )}
      </div>
      <CharacterSheet
        campaignId={campaignId}
        characterId={characterId}
        isDm={campaign.role === 'dm'}
      />
    </main>
  );
}
