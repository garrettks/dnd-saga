'use client';

import { useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Compass, Swords, Moon } from 'lucide-react';
import { campaigns } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { CombatView } from '@/components/combat/CombatView';
import { DmCombatPanel } from '@/components/combat/dm/DmCombatPanel';
import { StartEncounterDialog } from '@/components/combat/dm/StartEncounterDialog';
import { RestView } from '@/components/rest/RestView';
import { DmPromptLauncher } from '@/components/campaign/DmPromptLauncher';
import type { CampaignDetail } from '@/lib/api';

export default function GameplayPage() {
  const params = useParams();
  const campaignId = params.campaignId as string;
  const campaignMode = useDndStore((s) => s.campaignMode);
  const activeEncounterId = useDndStore((s) => s.activeEncounterId);
  const [encounterDialogOpen, setEncounterDialogOpen] = useState(false);

  const { data: campaign } = useQuery<CampaignDetail>({
    queryKey: queryKeys.campaigns.detail(campaignId),
    queryFn: () => campaigns.get(campaignId),
    enabled: !!campaignId,
  });

  if (!campaign) return null;

  const isDm = campaign.role === 'dm';
  const hasActiveSession = campaign.activeSessionId !== null;
  const mode = campaignMode ?? campaign.currentMode;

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
    <main className="flex-1 flex flex-col p-4 space-y-4">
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
          {isDm && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-border bg-card p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <Swords size={16} className="text-destructive" />
                  <p className="text-sm font-semibold">Start an encounter</p>
                </div>
                <p className="text-xs text-muted-foreground">
                  Roll initiative and enter combat with the party.
                </p>
                <Button
                  onClick={() => setEncounterDialogOpen(true)}
                  className="w-full"
                  size="sm"
                >
                  Start Encounter
                </Button>
              </div>
              <DmPromptLauncher campaignId={campaignId} members={campaign.members} />
            </div>
          )}

          <div className="rounded-lg border border-border bg-card overflow-hidden flex-1 min-h-[240px] flex flex-col items-center justify-center px-6 py-10 text-center text-sm text-muted-foreground">
            <p>Session storytelling tools are being rebuilt around the structured timeline.</p>
            <p className="text-xs mt-2">The new DM gameplay layout arrives in a following update.</p>
          </div>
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
