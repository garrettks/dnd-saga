'use client';

import { useEffect, useRef } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { campaigns } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { appsync } from '@/lib/appsync';
import { useDndStore } from '@/store';
import { useAuth } from '@/hooks/useAuth';
import { Skeleton } from '@/components/ui/skeleton';
import { BottomNav } from '@/components/campaign/BottomNav';
import { TopModeBanner } from '@/components/campaign/TopModeBanner';
import { CombatTurnBanner } from '@/components/combat/CombatTurnBanner';
import { FloatingAssistantBubble } from '@/components/assistant/FloatingAssistantBubble';
import { DicePromptSheet } from '@/components/combat/DicePromptSheet';
import { OpportunityOfferModal } from '@/components/combat/OpportunityOfferModal';
import { flushPendingNotes } from '@/lib/offlineQueue';
import type { CampaignDetail } from '@/lib/api';

export default function CampaignLayout({ children }: { children: React.ReactNode }) {
  const params = useParams();
  const router = useRouter();
  const campaignId = params.campaignId as string;

  const { isRestoring } = useAuth();
  const currentUser = useDndStore((s) => s.currentUser);
  const setCampaignContext = useDndStore((s) => s.setCampaignContext);
  const wsStatus = useDndStore((s) => s.wsStatus);
  const prevWsStatus = useRef(wsStatus);

  useEffect(() => {
    if (!isRestoring && !currentUser) {
      router.replace('/auth');
    }
  }, [isRestoring, currentUser, router]);

  const { data: campaign, isLoading, isError } = useQuery<CampaignDetail>({
    queryKey: queryKeys.campaigns.detail(campaignId),
    queryFn: () => campaigns.get(campaignId),
    enabled: !!campaignId && !!currentUser,
  });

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

  useEffect(() => {
    if (prevWsStatus.current !== 'connected' && wsStatus === 'connected') {
      flushPendingNotes();
    }
    prevWsStatus.current = wsStatus;
  }, [wsStatus]);

  useEffect(() => {
    window.addEventListener('online', flushPendingNotes);
    return () => window.removeEventListener('online', flushPendingNotes);
  }, []);

  if (isRestoring || isLoading) {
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

  const currentMember = campaign.members.find((m) => m.userId === currentUser?.userId);

  return (
    <div className="min-h-screen bg-background flex flex-col">
      <TopModeBanner campaign={campaign} />
      <CombatTurnBanner campaignId={campaignId} />
      <div className="flex-1 overflow-y-auto pb-20">{children}</div>
      <BottomNav
        campaignId={campaignId}
        role={campaign.role}
        characterId={currentMember?.characterId ?? null}
      />
      <FloatingAssistantBubble
        campaignId={campaign.campaignId}
        role={campaign.role}
        characterId={currentMember?.characterId ?? null}
        characterName={currentMember?.characterName ?? null}
      />
      <DicePromptSheet campaignId={campaign.campaignId} />
      <OpportunityOfferModal />
    </div>
  );
}
