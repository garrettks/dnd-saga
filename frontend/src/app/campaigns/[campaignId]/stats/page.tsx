'use client';

import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { campaigns } from '@/lib/api';
import type { CampaignDetail } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Skeleton } from '@/components/ui/skeleton';
import { BottomNav } from '@/components/campaign/BottomNav';
import { CombatStatsPanel } from '@/components/stats/CombatStatsPanel';
import { CampaignCharts } from '@/components/stats/CampaignCharts';
import { ShieldOff } from 'lucide-react';

export default function StatsPage() {
  const params = useParams();
  const campaignId = params.campaignId as string;

  const { data: campaign, isLoading, isError } = useQuery<CampaignDetail>({
    queryKey: queryKeys.campaigns.detail(campaignId),
    queryFn: () => campaigns.get(campaignId),
  });

  if (isLoading) {
    return (
      <main className="flex-1 p-4 pb-24">
        <Skeleton className="h-8 w-48 mb-4" />
        <Skeleton className="h-10 w-full mb-4" />
        <Skeleton className="h-16 w-full rounded-xl" />
        <Skeleton className="h-16 w-full rounded-xl mt-2" />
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
        <BottomNav campaignId={campaignId} role="player" />
      </main>
    );
  }

  return (
    <main className="flex-1 p-4 pb-24">
      <h1 className="text-lg font-bold text-foreground mb-4">Stats</h1>

      <Tabs defaultValue="history">
        <TabsList className="w-full mb-4">
          <TabsTrigger value="history" className="flex-1">
            Encounter History
          </TabsTrigger>
          <TabsTrigger value="charts" className="flex-1">
            Campaign Charts
          </TabsTrigger>
        </TabsList>

        <TabsContent value="history">
          <CombatStatsPanel campaignId={campaignId} />
        </TabsContent>

        <TabsContent value="charts">
          <CampaignCharts campaignId={campaignId} />
        </TabsContent>
      </Tabs>

      <BottomNav campaignId={campaignId} role="dm" />
    </main>
  );
}
