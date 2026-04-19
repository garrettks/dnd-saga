'use client';

import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Skeleton } from '@/components/ui/skeleton';
import { PersonalInventory } from '@/components/inventory/PersonalInventory';
import { CurrencyPanel } from '@/components/inventory/CurrencyPanel';
import { campaigns } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import type { CampaignDetail } from '@/lib/api';
import { PlayerCharacterLinkCard } from '@/components/settings/PlayerCharacterLinkCard';

export default function InventoryPage() {
  const params = useParams();
  const campaignId = params.campaignId as string;
  const currentUser = useDndStore((s) => s.currentUser);

  const {
    data: campaign,
    isLoading: campaignLoading,
    isError: campaignError,
  } = useQuery<CampaignDetail>({
    queryKey: queryKeys.campaigns.detail(campaignId),
    queryFn: () => campaigns.get(campaignId),
    enabled: !!campaignId,
  });

  if (campaignLoading) {
    return (
      <main className="flex-1 p-4 space-y-4 pb-20">
        <Skeleton className="h-7 w-40" />
        <div className="space-y-2">
          {[0, 1, 2].map((n) => (
            <Skeleton key={n} className="h-14 w-full" />
          ))}
        </div>
      </main>
    );
  }

  if (campaignError || !campaign) {
    return (
      <main className="flex-1 flex flex-col items-center justify-center gap-3 p-8 text-center pb-20">
        <p className="text-sm text-destructive">Failed to load campaign data.</p>
      </main>
    );
  }

  // Find the current user's character in this campaign
  const myMember = campaign.members.find((m) => m.userId === currentUser?.userId);
  const characterId = myMember?.characterId;

  if (!characterId) {
    const isDm = myMember?.role === 'dm';
    return (
      <main className="flex-1 flex flex-col items-center justify-center gap-3 p-8 text-center pb-20">
        <p className="text-sm text-muted-foreground">
          {isDm ? 'DM inventory is managed through campaign tools.' : 'No character linked to your account in this campaign.'}
        </p>
        {!isDm && <PlayerCharacterLinkCard campaignId={campaignId} />}
      </main>
    );
  }

  return (
    <main className="flex-1 flex flex-col pb-20 overflow-y-auto">
      <div className="px-4 pt-4 pb-2">
        <h1 className="text-xl font-semibold text-foreground">Inventory</h1>
      </div>

      <PersonalInventory campaignId={campaignId} characterId={characterId} />

      <div className="border-t border-border mt-2">
        <CurrencyPanel campaignId={campaignId} characterId={characterId} />
      </div>
    </main>
  );
}
