'use client';

import { useParams, useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { SessionHistoryList } from '@/components/campaign/SessionHistoryList';
import { EndSessionButton } from '@/components/sessions/EndSessionButton';
import { BottomNav } from '@/components/campaign/BottomNav';
import { Skeleton } from '@/components/ui/skeleton';
import { campaigns, sessions } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import type { CampaignDetail, Session } from '@/lib/api';

export default function SessionsPage() {
  const params = useParams();
  const router = useRouter();
  const campaignId = params.campaignId as string;

  const {
    data: campaign,
    isLoading: campaignLoading,
    isError: campaignError,
  } = useQuery<CampaignDetail>({
    queryKey: queryKeys.campaigns.detail(campaignId),
    queryFn: () => campaigns.get(campaignId),
    enabled: !!campaignId,
  });

  const {
    data: sessionList,
    isLoading: sessionsLoading,
    isError: sessionsError,
  } = useQuery<Session[]>({
    queryKey: queryKeys.sessions.list(campaignId),
    queryFn: () => sessions.list(campaignId),
    enabled: !!campaignId,
  });

  if (campaignLoading) {
    return (
      <main className="flex-1 flex flex-col pb-20">
        <div className="px-4 pt-6 space-y-3">
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-12 w-full rounded-lg" />
          <Skeleton className="h-16 w-full rounded-lg" />
          <Skeleton className="h-16 w-full rounded-lg" />
        </div>
      </main>
    );
  }

  if (campaignError || !campaign) {
    return (
      <main className="flex-1 flex flex-col items-center justify-center pb-20 px-4">
        <p className="text-destructive text-sm">
          Failed to load campaign. Please go back and try again.
        </p>
      </main>
    );
  }

  // Players get redirected to campaign home (this is a DM-focused page)
  if (campaign.role === 'player') {
    router.replace(`/campaigns/${campaignId}`);
    return null;
  }

  const isDm = campaign.role === 'dm';
  const hasActiveSession = campaign.activeSessionId !== null;

  // Find active session metadata for the End Session button label
  const activeSession =
    sessionList?.find((s) => s.sessionId === campaign.activeSessionId) ?? null;

  return (
    <main className="flex-1 flex flex-col pb-20">
      <div className="px-4 pt-6">
        <h1 className="text-xl font-semibold text-foreground mb-4">Sessions</h1>

        {/* End Session button — DM only, active session only */}
        {isDm && hasActiveSession && campaign.activeSessionId && (
          <div className="mb-4">
            <EndSessionButton
              campaignId={campaignId}
              sessionId={campaign.activeSessionId}
              sessionName={activeSession?.name ?? null}
            />
          </div>
        )}
      </div>

      {sessionsError && (
        <div className="px-4 pb-2">
          <p className="text-destructive text-sm">
            Failed to load sessions. Please refresh.
          </p>
        </div>
      )}

      <SessionHistoryList
        campaignId={campaignId}
        sessions={sessionList ?? []}
        isLoading={sessionsLoading}
      />

      <BottomNav campaignId={campaignId} role={campaign.role} />
    </main>
  );
}
