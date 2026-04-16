'use client';

import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { motion, AnimatePresence } from 'framer-motion';
import { Button } from '@/components/ui/button';
import { CampaignHeader } from '@/components/campaign/CampaignHeader';
import { SessionHistoryList } from '@/components/campaign/SessionHistoryList';
import { StartSessionDialog } from '@/components/campaign/StartSessionDialog';
import { CampaignCompletePanel } from '@/components/campaign/CampaignCompletePanel';
import { BottomNav } from '@/components/campaign/BottomNav';
import { CombatView } from '@/components/combat/CombatView';
import { EndSessionButton } from '@/components/sessions/EndSessionButton';
import { campaigns, sessions } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import type { CampaignDetail, Session } from '@/lib/api';

export default function CampaignHomePage() {
  const params = useParams();
  const campaignId = params.campaignId as string;
  const [dialogOpen, setDialogOpen] = useState(false);
  const campaignMode = useDndStore((s) => s.campaignMode);

  const { data: campaign } = useQuery<CampaignDetail>({
    queryKey: queryKeys.campaigns.detail(campaignId),
    queryFn: () => campaigns.get(campaignId),
    enabled: !!campaignId,
  });

  const { data: sessionList, isLoading: sessionsLoading } = useQuery<Session[]>({
    queryKey: queryKeys.sessions.list(campaignId),
    queryFn: () => sessions.list(campaignId),
    enabled: !!campaignId,
  });

  if (!campaign) return null;

  const isDm = campaign.role === 'dm';
  const hasActiveSession = campaign.activeSessionId !== null;
  const campaignWithStatus = campaign as CampaignDetail & { status?: string };
  const isComplete = campaignWithStatus.status === 'complete';

  // Combat view takes over the main content area during combat
  if (campaignMode === 'combat') {
    return (
      <main className="flex-1 flex flex-col overflow-hidden">
        <CombatView />
        <BottomNav campaignId={campaignId} role={campaign.role} />
      </main>
    );
  }

  // Find the active session details for the End Session button
  const activeSession = sessionList?.find(
    (s) => s.sessionId === campaign.activeSessionId
  ) ?? null;

  return (
    <main className="flex-1 flex flex-col pb-20">
      <CampaignHeader campaign={campaign} />

      {/* Campaign complete panel */}
      {isComplete && <CampaignCompletePanel campaign={campaign} />}

      {/* Active session banner */}
      <AnimatePresence>
        {hasActiveSession && !isComplete && (
          <motion.div
            key="active-session-banner"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2 }}
            className="mx-4 mt-4 flex items-center gap-2.5 rounded-lg border border-green-800 bg-green-950/40 px-4 py-3"
          >
            <span className="relative flex h-2.5 w-2.5 shrink-0">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-green-500" />
            </span>
            <p className="text-sm text-green-300 font-medium">Session in progress</p>
          </motion.div>
        )}
      </AnimatePresence>

      {/* DM-only: End Session button (only when there is an active session) */}
      {isDm && hasActiveSession && !isComplete && campaign.activeSessionId && (
        <div className="px-4 mt-4">
          <EndSessionButton
            campaignId={campaignId}
            sessionId={campaign.activeSessionId}
            sessionName={activeSession?.name ?? null}
          />
        </div>
      )}

      {/* DM-only: Start Session button (only when no active session) */}
      {isDm && !hasActiveSession && !isComplete && (
        <div className="px-4 mt-6">
          <Button
            onClick={() => setDialogOpen(true)}
            className="w-full"
            size="lg"
          >
            Start Session
          </Button>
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
          open={dialogOpen}
          onOpenChange={setDialogOpen}
        />
      )}

      <BottomNav campaignId={campaignId} role={campaign.role} />
    </main>
  );
}
