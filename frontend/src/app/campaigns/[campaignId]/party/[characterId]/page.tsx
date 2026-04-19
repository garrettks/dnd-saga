'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ShieldOff } from 'lucide-react';
import { campaigns } from '@/lib/api';
import type { CampaignDetail } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Skeleton } from '@/components/ui/skeleton';
import { CharacterSheet } from '@/components/character/CharacterSheet';

export default function PartyCharacterPage() {
  const params = useParams();
  const campaignId = params.campaignId as string;
  const characterId = params.characterId as string;

  const {
    data: campaign,
    isLoading,
    isError,
  } = useQuery<CampaignDetail>({
    queryKey: queryKeys.campaigns.detail(campaignId),
    queryFn: () => campaigns.get(campaignId),
    enabled: !!campaignId,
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

  if (campaign.role !== 'dm') {
    return (
      <main className="flex-1 p-4 pb-24 flex flex-col items-center justify-center gap-2 text-center">
        <ShieldOff size={36} className="text-muted-foreground opacity-40" />
        <p className="text-sm text-muted-foreground">This page is DM only.</p>
      </main>
    );
  }

  const member = campaign.members.find((m) => m.characterId === characterId);

  return (
    <main className="flex-1 flex flex-col pb-20">
      <div className="flex items-center justify-between gap-3 border-b border-border bg-card/50 px-4 py-2">
        <Link
          href={`/campaigns/${campaignId}/party`}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:text-primary/90"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
          Back to Party
        </Link>
        {member && (
          <span className="truncate text-xs text-muted-foreground">
            Played by {member.displayName}
          </span>
        )}
      </div>
      <CharacterSheet campaignId={campaignId} characterId={characterId} />
    </main>
  );
}
