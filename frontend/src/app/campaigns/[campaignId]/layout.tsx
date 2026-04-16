'use client';

import { useEffect, useRef } from 'react';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { campaigns } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { appsync } from '@/lib/appsync';
import { useDndStore } from '@/store';
import { Skeleton } from '@/components/ui/skeleton';
import { WsStatusBar } from '@/components/WsStatusBar';
import { flushPendingNotes } from '@/lib/offlineQueue';
import type { CampaignDetail } from '@/lib/api';

export default function CampaignLayout({ children }: { children: React.ReactNode }) {
  const params = useParams();
  const campaignId = params.campaignId as string;

  const setCampaignContext = useDndStore((s) => s.setCampaignContext);
  const wsStatus = useDndStore((s) => s.wsStatus);
  const prevWsStatus = useRef(wsStatus);

  const { data: campaign, isLoading, isError } = useQuery<CampaignDetail>({
    queryKey: queryKeys.campaigns.detail(campaignId),
    queryFn: () => campaigns.get(campaignId),
    enabled: !!campaignId,
  });

  // Sync campaign state into store and subscribe to AppSync
  useEffect(() => {
    if (!campaign) return;
    setCampaignContext({
      campaignId: campaign.campaignId,
      mode: campaign.currentMode,
      encounterId: campaign.activeEncounterId,
      sessionId: campaign.activeSessionId,
    });
    appsync.connect(campaign.campaignId);
    return () => {
      appsync.disconnect();
    };
  }, [campaign, setCampaignContext]);

  // Flush queued notes whenever we transition from disconnected → connected
  useEffect(() => {
    if (prevWsStatus.current !== 'connected' && wsStatus === 'connected') {
      flushPendingNotes();
    }
    prevWsStatus.current = wsStatus;
  }, [wsStatus]);

  // Also flush on browser online event (covers page-load-while-online case)
  useEffect(() => {
    window.addEventListener('online', flushPendingNotes);
    return () => window.removeEventListener('online', flushPendingNotes);
  }, []);

  if (isLoading) {
    return (
      <div className="min-h-screen bg-background p-6 space-y-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-4 w-64" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  if (isError || !campaign) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <p className="text-destructive">Failed to load campaign.</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background flex flex-col">
      <WsStatusBar />
      {children}
    </div>
  );
}
