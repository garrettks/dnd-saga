'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { motion, AnimatePresence } from 'framer-motion';
import { Play } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CampaignHeader } from '@/components/campaign/CampaignHeader';
import { SessionHistoryList } from '@/components/campaign/SessionHistoryList';
import { StartSessionDialog } from '@/components/campaign/StartSessionDialog';
import { CampaignCompletePanel } from '@/components/campaign/CampaignCompletePanel';
import { EndSessionButton } from '@/components/sessions/EndSessionButton';
import { GuidedPromptCard } from '@/components/campaign/GuidedPromptCard';
import { campaigns, sessions } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import type { CampaignDetail, Session } from '@/lib/api';

export default function CampaignHomePage() {
  const params = useParams();
  const router = useRouter();
  const campaignId = params.campaignId as string;
  const [dialogOpen, setDialogOpen] = useState(false);
  const currentUser = useDndStore((s) => s.currentUser);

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
  const myMember = campaign.members.find((m) => m.userId === currentUser?.userId);
  const playerMissingCharacter = !isDm && !myMember?.characterId;
  const campaignWithStatus = campaign as CampaignDetail & { status?: string };
  const isComplete = campaignWithStatus.status === 'complete';

  const activeSession = sessionList?.find(
    (s) => s.sessionId === campaign.activeSessionId
  ) ?? null;

  const gameplayPath = `/campaigns/${campaignId}/gameplay`;

  return (
    <main className="flex-1 flex flex-col pb-20">
      <CampaignHeader campaign={campaign} />

      {isComplete && <CampaignCompletePanel campaign={campaign} />}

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

      {hasActiveSession && !isComplete && (
        <div className="px-4 mt-4">
          <Button
            onClick={() => router.push(gameplayPath)}
            className="w-full"
            size="lg"
          >
            <Play size={16} className="mr-2" />
            Open Gameplay
          </Button>
        </div>
      )}

      {isDm && hasActiveSession && !isComplete && campaign.activeSessionId && (
        <div className="px-4 mt-4">
          <EndSessionButton
            campaignId={campaignId}
            sessionId={campaign.activeSessionId}
            sessionName={activeSession?.name ?? null}
            isDm={isDm}
          />
        </div>
      )}

      {isDm && !hasActiveSession && !isComplete && (
        <div className="px-4 mt-6 space-y-3">
          <GuidedPromptCard
            title="Next step: start your session"
            description="When your table is ready, begin a session to activate adventuring, rest, and combat tools."
            ctaLabel="Start Session"
            onClick={() => setDialogOpen(true)}
          />
          <Button
            onClick={() => setDialogOpen(true)}
            className="w-full"
            size="lg"
          >
            Start Session
          </Button>
        </div>
      )}

      {playerMissingCharacter && (
        <div className="px-4 mt-6">
          <GuidedPromptCard
            title="Link your character"
            description="Open Character to sync your D&D Beyond sheet before the next session."
            ctaLabel="Go to Character"
            href={`/campaigns/${campaignId}/character`}
          />
        </div>
      )}

      <div className="px-4 mt-6">
        <Link
          href={`/campaigns/${campaignId}/timeline`}
          className="text-xs font-medium text-primary hover:text-primary/90"
        >
          Open Timeline
        </Link>
      </div>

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
    </main>
  );
}
