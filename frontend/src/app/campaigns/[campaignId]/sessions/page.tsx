'use client';

import { useParams } from 'next/navigation';
import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { SessionHistoryList } from '@/components/campaign/SessionHistoryList';
import { StartSessionDialog } from '@/components/campaign/StartSessionDialog';
import { EndSessionButton } from '@/components/sessions/EndSessionButton';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { campaigns, sessions } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import type { CampaignDetail, Session } from '@/lib/api';

export default function SessionsPage() {
  const [startOpen, setStartOpen] = useState(false);
  const params = useParams();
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

  const isDm = campaign.role === 'dm';
  const hasActiveSession = campaign.activeSessionId !== null;

  // Find active session metadata for the End Session button label
  const activeSession =
    sessionList?.find((s) => s.sessionId === campaign.activeSessionId) ?? null;

  return (
    <main className="flex-1 flex flex-col pb-20">
      <div className="px-4 pt-6">
        <h1 className="text-xl font-semibold text-foreground mb-4">Sessions</h1>

        {/* Player join card */}
        {!isDm && (
          <div className="mb-4 rounded-lg border border-border bg-card p-4">
            {hasActiveSession ? (
              <>
                <p className="text-sm text-foreground font-medium mb-1">A session is currently active.</p>
                <p className="text-xs text-muted-foreground mb-3">
                  Join now to participate in active play tools.
                </p>
                <Button asChild>
                  <Link href={`/campaigns/${campaignId}`}>Join Active Session</Link>
                </Button>
              </>
            ) : (
              <>
                <p className="text-sm text-foreground font-medium mb-1">No active session right now.</p>
                <p className="text-xs text-muted-foreground">
                  Wait for your DM to start a session, then come back here to join.
                </p>
              </>
            )}
          </div>
        )}

        {/* Start Session controls — DM only, hidden when a session is already active */}
        {isDm && !hasActiveSession && (
          <div className="mb-4 rounded-lg border border-border bg-card p-4">
            <p className="text-sm text-muted-foreground mb-3">
              No active session right now.
            </p>
            <Button onClick={() => setStartOpen(true)}>Start Session</Button>
          </div>
        )}

        {/* End Session button — DM only, active session only */}
        {isDm && hasActiveSession && campaign.activeSessionId && (
          <div className="mb-4">
            <EndSessionButton
              campaignId={campaignId}
              sessionId={campaign.activeSessionId}
              sessionName={activeSession?.name ?? null}
              isDm={isDm}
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

      {isDm && (
        <StartSessionDialog
          campaignId={campaignId}
          members={campaign.members}
          open={startOpen}
          onOpenChange={setStartOpen}
        />
      )}
    </main>
  );
}
