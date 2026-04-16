'use client';

import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { campaigns } from '@/lib/api';
import type { CampaignDetail } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { BottomNav } from '@/components/campaign/BottomNav';
import { MemberManagement } from '@/components/settings/MemberManagement';
import { InviteCodePanel } from '@/components/settings/InviteCodePanel';
import { SavedEnemyRoster } from '@/components/settings/SavedEnemyRoster';
import { ShieldOff, Flag } from 'lucide-react';

export default function SettingsPage() {
  const params = useParams();
  const campaignId = params.campaignId as string;

  // Local invite code state — seeded from query, can be updated optimistically
  const [localInviteCode, setLocalInviteCode] = useState<string | null | undefined>(
    undefined
  );

  const { data: campaign, isLoading, isError } = useQuery<CampaignDetail>({
    queryKey: queryKeys.campaigns.detail(campaignId),
    queryFn: () => campaigns.get(campaignId),
    // Seed local state on first successful load
    select: (data) => {
      if (localInviteCode === undefined) {
        setLocalInviteCode(data.inviteCode);
      }
      return data;
    },
  });

  if (isLoading) {
    return (
      <main className="flex-1 p-4 pb-24">
        <Skeleton className="h-8 w-40 mb-6" />
        <Skeleton className="h-5 w-24 mb-2" />
        <Skeleton className="h-14 w-full rounded-xl mb-2" />
        <Skeleton className="h-14 w-full rounded-xl mb-6" />
        <Skeleton className="h-5 w-24 mb-2" />
        <Skeleton className="h-20 w-full rounded-xl" />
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

  // Resolved invite code: prefer local override over server value
  const resolvedInviteCode =
    localInviteCode !== undefined ? localInviteCode : campaign.inviteCode;

  return (
    <main className="flex-1 p-4 pb-24 overflow-y-auto">
      <h1 className="text-lg font-bold text-foreground mb-6">Settings</h1>

      {/* Section: Members */}
      <section className="mb-8">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">
          Members
        </p>
        <MemberManagement campaignId={campaignId} />
      </section>

      {/* Section: Invite Code */}
      <section className="mb-8">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">
          Invite Code
        </p>
        <InviteCodePanel
          campaignId={campaignId}
          inviteCode={resolvedInviteCode}
          onCodeChange={setLocalInviteCode}
        />
      </section>

      {/* Section: Saved Enemy Roster */}
      <section className="mb-8">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">
          Enemy Roster
        </p>
        <SavedEnemyRoster />
      </section>

      {/* Section: Danger Zone */}
      <section className="mb-8">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">
          Danger Zone
        </p>
        <div className="rounded-xl border border-red-800 p-4 flex flex-col gap-3">
          <div className="flex items-start gap-2">
            <Flag size={14} className="text-red-400 mt-0.5 shrink-0" />
            <div className="flex-1">
              <p className="text-sm font-medium text-foreground">Mark Campaign Complete</p>
              <p className="text-xs text-muted-foreground mt-0.5">
                Campaign completion toggle — coming in a future update.
              </p>
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="border-red-800 text-red-400 hover:bg-red-950 hover:text-red-300 w-full"
            disabled
            title="Campaign completion toggle — coming in a future update"
          >
            Mark Campaign Complete
          </Button>
        </div>
      </section>

      <BottomNav campaignId={campaignId} role="dm" />
    </main>
  );
}
