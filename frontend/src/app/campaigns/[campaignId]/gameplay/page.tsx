'use client';

import { useState } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Compass, Swords, Moon, Eye } from 'lucide-react';
import { campaigns, locations } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { CombatView } from '@/components/combat/CombatView';
import { DmCombatPanel } from '@/components/combat/dm/DmCombatPanel';
import { StartEncounterDialog } from '@/components/combat/dm/StartEncounterDialog';
import { RestView } from '@/components/rest/RestView';
import { DmPromptLauncher } from '@/components/campaign/DmPromptLauncher';
import { LocationCard } from '@/components/campaign/LocationCard';
import { LocationDetailsPanel } from '@/components/campaign/LocationDetailsPanel';
import { PendingCheckRequestsCard } from '@/components/campaign/PendingCheckRequestsCard';
import { ScenesPanel } from '@/components/campaign/ScenesPanel';
import { DmAdjustPanel } from '@/components/campaign/DmAdjustPanel';
import { DmAiPanel } from '@/components/assistant/DmAiPanel';
import { PlayerGameplayCard } from '@/components/campaign/PlayerGameplayCard';
import { RecentSessionLogCard } from '@/components/campaign/RecentSessionLogCard';
import type { CampaignDetail } from '@/lib/api';

export default function GameplayPage() {
  const params = useParams();
  const searchParams = useSearchParams();
  const campaignId = params.campaignId as string;
  const readOnly = searchParams.get('readOnly') === 'true';
  const historicalSessionId = searchParams.get('sessionId');
  const currentUser = useDndStore((s) => s.currentUser);
  const campaignMode = useDndStore((s) => s.campaignMode);
  const activeEncounterId = useDndStore((s) => s.activeEncounterId);
  const activeSceneId = useDndStore((s) => s.activeSceneId);
  const [encounterDialogOpen, setEncounterDialogOpen] = useState(false);

  const { data: campaign } = useQuery<CampaignDetail>({
    queryKey: queryKeys.campaigns.detail(campaignId),
    queryFn: () => campaigns.get(campaignId),
    enabled: !!campaignId,
  });

  const { data: locList = [] } = useQuery({
    queryKey: queryKeys.locations.list(campaignId),
    queryFn: () => locations.list(campaignId),
    enabled: !!campaignId && campaign?.role === 'dm',
  });

  if (!campaign) return null;

  const isDm = campaign.role === 'dm';
  const hasActiveSession = campaign.activeSessionId !== null;
  const mode = campaignMode ?? campaign.currentMode;
  const currentLocationId = locList.find((l) => l.isCurrentPartyLocation)?.locationId ?? null;
  const myCharacterId =
    campaign.members.find((m) => m.userId === currentUser?.userId)?.characterId ?? null;

  // Read-only view for a historical session
  if (readOnly && historicalSessionId) {
    return (
      <main className="flex-1 flex flex-col p-4 space-y-4 max-w-6xl mx-auto w-full">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-muted-foreground">
            <Eye size={16} />
            <h2 className="text-sm font-medium">Session Replay (Read Only)</h2>
          </div>
          <Link
            href={`/campaigns/${campaignId}/sessions`}
            className="text-xs font-medium text-primary hover:text-primary/90"
          >
            ← Back to Sessions
          </Link>
        </div>

        <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-4 py-2 text-xs text-amber-400">
          You are viewing a past session in read-only mode. No changes can be made.
        </div>

        {isDm ? (
          <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
            <div className="space-y-4 min-w-0">
              <RecentSessionLogCard campaignId={campaignId} sessionId={historicalSessionId} />
              <ScenesPanel
                campaignId={campaignId}
                sessionId={historicalSessionId}
                currentLocationId={null}
                readOnly
              />
            </div>
            <DmAiPanel
              className="min-h-[520px] lg:sticky lg:top-0"
              campaignId={campaignId}
              sessionId={historicalSessionId}
              sceneId={null}
            />
          </div>
        ) : (
          <PlayerGameplayCard
            campaignId={campaignId}
            sessionId={historicalSessionId}
            characterId={myCharacterId}
          />
        )}
      </main>
    );
  }

  if (mode === 'combat') {
    const encounterId = activeEncounterId ?? campaign.activeEncounterId;
    return (
      <main className="flex-1 flex flex-col overflow-hidden">
        {isDm && encounterId ? (
          <DmCombatPanel campaignId={campaignId} encounterId={encounterId} />
        ) : (
          <CombatView />
        )}
      </main>
    );
  }

  if (mode === 'rest') {
    return (
      <main className="flex-1 flex flex-col p-4 space-y-4">
        <div className="flex items-center gap-2 text-muted-foreground">
          <Moon size={16} />
          <h2 className="text-sm font-medium">Resting</h2>
        </div>
        <RestView isDm={isDm} />
      </main>
    );
  }

  return (
    <main className="flex-1 flex flex-col p-4 space-y-4 max-w-6xl mx-auto w-full">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-muted-foreground">
          <Compass size={16} />
          <h2 className="text-sm font-medium">Adventuring</h2>
        </div>
        <Link
          href={`/campaigns/${campaignId}/timeline`}
          className="text-xs font-medium text-primary hover:text-primary/90"
        >
          World &amp; Timeline
        </Link>
      </div>

      {!hasActiveSession && (
        <div className="rounded-lg border border-dashed border-border bg-card/30 p-5 text-center">
          <p className="text-sm text-muted-foreground mb-3">
            No active session. Head back to the campaign home to start one.
          </p>
          <Button asChild variant="outline">
            <Link href={`/campaigns/${campaignId}`}>Campaign Home</Link>
          </Button>
        </div>
      )}

      {hasActiveSession && (
        <>
          {isDm ? (
            <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
              <div className="space-y-4 min-w-0">
                <RecentSessionLogCard campaignId={campaignId} sessionId={campaign.activeSessionId} />
                <LocationCard campaignId={campaignId} />
                <LocationDetailsPanel
                  campaignId={campaignId}
                  sessionId={campaign.activeSessionId}
                />
                <PendingCheckRequestsCard
                  campaignId={campaignId}
                  sessionId={campaign.activeSessionId}
                  currentLocationId={currentLocationId}
                />
                <ScenesPanel
                  campaignId={campaignId}
                  sessionId={campaign.activeSessionId}
                  currentLocationId={currentLocationId}
                />
                <div className="rounded-lg border border-border bg-card p-4 space-y-3">
                  <div className="flex items-center gap-2">
                    <Swords size={16} className="text-destructive" />
                    <p className="text-sm font-semibold">Combat</p>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Add enemies, roll initiative, and track turns. For dialogue or exploration
                    beats, use Interaction scene above.
                  </p>
                  <Button
                    onClick={() => setEncounterDialogOpen(true)}
                    className="w-full"
                    size="sm"
                  >
                    Start combat
                  </Button>
                </div>
                <DmPromptLauncher campaignId={campaignId} members={campaign.members} />
                <DmAdjustPanel campaignId={campaignId} />
              </div>
              <DmAiPanel
                className="min-h-[520px] lg:sticky lg:top-0"
                campaignId={campaignId}
                sessionId={campaign.activeSessionId}
                sceneId={activeSceneId}
              />
            </div>
          ) : (
            <PlayerGameplayCard
              campaignId={campaignId}
              sessionId={campaign.activeSessionId}
              characterId={myCharacterId}
            />
          )}
        </>
      )}

      {isDm && (
        <StartEncounterDialog
          campaignId={campaignId}
          open={encounterDialogOpen}
          onOpenChange={setEncounterDialogOpen}
        />
      )}
    </main>
  );
}
