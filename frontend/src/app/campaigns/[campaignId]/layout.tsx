'use client';

import { useEffect, useRef } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { campaigns, skillCheckRequests, characters } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { appsync } from '@/lib/appsync';
import { useDndStore } from '@/store';
import type { DicePrompt } from '@/store';
import { useAuth } from '@/hooks/useAuth';
import { Skeleton } from '@/components/ui/skeleton';
import { BottomNav } from '@/components/campaign/BottomNav';
import { TopModeBanner } from '@/components/campaign/TopModeBanner';
import { CombatTurnBanner } from '@/components/combat/CombatTurnBanner';
import { FloatingAssistantBubble } from '@/components/assistant/FloatingAssistantBubble';
import { DicePromptSheet } from '@/components/combat/DicePromptSheet';
import { OpportunityOfferModal } from '@/components/combat/OpportunityOfferModal';
import { BattleSummaryDialog } from '@/components/combat/BattleSummaryDialog';
import { flushPendingNotes } from '@/lib/offlineQueue';
import type { CampaignDetail } from '@/lib/api';

export default function CampaignLayout({ children }: { children: React.ReactNode }) {
  const params = useParams();
  const router = useRouter();
  const campaignId = params.campaignId as string;

  const { isRestoring } = useAuth();
  const currentUser = useDndStore((s) => s.currentUser);
  const setCampaignContext = useDndStore((s) => s.setCampaignContext);
  const activeDicePrompt = useDndStore((s) => s.activeDicePrompt);
  const setDicePrompt = useDndStore((s) => s.setDicePrompt);
  const setDicePromptAwaitingDm = useDndStore((s) => s.setDicePromptAwaitingDm);
  const wsStatus = useDndStore((s) => s.wsStatus);
  const prevWsStatus = useRef(wsStatus);
  const qc = useQueryClient();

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

  const isPlayer = campaign?.role === 'player';
  const myCharacterId =
    campaign?.members.find((m) => m.userId === currentUser?.userId)?.characterId ?? null;

  // Pending generic dice prompts (persisted broadcasts the player may have missed)
  const { data: pendingDicePrompts = [] } = useQuery({
    queryKey: ['dice-prompts', 'pending', campaignId],
    queryFn: () => campaigns.getPendingDicePrompts(campaignId),
    enabled: !!campaignId && isPlayer && !!currentUser,
    staleTime: 0,
  });

  // Running skill check requests for this player
  const { data: myCheckRequests = [] } = useQuery({
    queryKey: queryKeys.skillCheckRequests.list(campaignId),
    queryFn: () => skillCheckRequests.list(campaignId),
    enabled: !!campaignId && isPlayer,
    staleTime: 0,
  });

  const runningCheck = myCheckRequests.find((r) => r.status === 'running') ?? null;

  // Character skills — only fetched when there's a running check to recover
  const { data: charDetail } = useQuery({
    queryKey: myCharacterId
      ? queryKeys.characters.detail(campaignId, myCharacterId)
      : ['characters', campaignId, 'none'],
    queryFn: () => characters.get(campaignId, myCharacterId!),
    enabled: !!myCharacterId && isPlayer && !!runningCheck,
  });

  // Auto-open the dice prompt when the player returns to any campaign page
  useEffect(() => {
    if (activeDicePrompt) return;

    if (pendingDicePrompts.length > 0) {
      const first = pendingDicePrompts[0];
      setDicePrompt(first as DicePrompt);
      // If the player already submitted before reloading, restore the awaiting state
      if (first.result != null) {
        setDicePromptAwaitingDm(true);
      }
      return;
    }

    if (runningCheck && charDetail) {
      const skillsMap = charDetail.skills as Record<string, { mod?: number }> | null;
      const skillMod = skillsMap?.[runningCheck.skill]?.mod ?? 0;
      const modLabel = skillMod >= 0 ? `+${skillMod}` : `${skillMod}`;
      setDicePrompt({
        type: 'check',
        label: `${runningCheck.skill} check — DC ${runningCheck.dc} (mod ${modLabel})`,
        dice: '1d20',
        advantage: 'none',
        meta: {
          requestId: runningCheck.requestId,
          characterId: myCharacterId,
          skill: runningCheck.skill,
          dc: runningCheck.dc,
          skillModifier: skillMod,
          inspirationAvailable: charDetail.inspiration === true,
        },
      });
    }
  }, [activeDicePrompt, pendingDicePrompts, runningCheck, charDetail, setDicePrompt, setDicePromptAwaitingDm, myCharacterId]);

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
      if (isPlayer) {
        qc.invalidateQueries({ queryKey: ['dice-prompts', 'pending', campaignId] });
        qc.invalidateQueries({ queryKey: queryKeys.skillCheckRequests.list(campaignId) });
      }
    }
    prevWsStatus.current = wsStatus;
  }, [wsStatus, isPlayer, campaignId, qc]);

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
      <BattleSummaryDialog />
    </div>
  );
}
