'use client';

import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import { campaigns } from '@/lib/api';
import type { CampaignDetail } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { MemberManagement } from '@/components/settings/MemberManagement';
import { InviteCodePanel } from '@/components/settings/InviteCodePanel';
import { NpcRoster } from '@/components/world/NpcRoster';
import { LocationsList } from '@/components/world/LocationsList';
import { SavedEnemyRoster } from '@/components/settings/SavedEnemyRoster';
import { ProfileDdbSettings } from '@/components/settings/ProfileDdbSettings';
import { ImportInventoryDialog } from '@/components/inventory/ImportInventoryDialog';
import { ShieldOff, Flag, LogOut, ArrowRightLeft } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useDndStore } from '@/store';

export default function SettingsPage() {
  const params = useParams();
  const campaignId = params.campaignId as string;
  const { signOut, isLoading: isSigningOut } = useAuth();
  const currentUser = useDndStore((s) => s.currentUser);

  // Local invite code state — seeded from query, can be updated optimistically
  const [localInviteCode, setLocalInviteCode] = useState<string | null | undefined>(
    undefined
  );
  const [importInventoryOpen, setImportInventoryOpen] = useState(false);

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

  const completeMutation = useMutation({
    mutationFn: async (action: 'complete' | 'reopen') => {
      if (action === 'reopen') {
        await campaigns.reopen(campaignId);
        return;
      }
      await campaigns.complete(campaignId);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.campaigns.detail(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.campaigns.list() });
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

  const isDm = campaign.role === 'dm';

  // Resolved invite code: prefer local override over server value
  const resolvedInviteCode =
    localInviteCode !== undefined ? localInviteCode : campaign.inviteCode;
  const isComplete = campaign.status === 'complete';

  return (
    <main className="flex-1 p-4 pb-24 overflow-y-auto">
      <h1 className="text-lg font-bold text-foreground mb-6">Settings</h1>

      <section className="mb-8">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">
          Account
        </p>
        <div className="rounded-xl border border-border p-4 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground truncate">
              {currentUser?.displayName ?? 'Signed in'}
            </p>
            {currentUser?.email && (
              <p className="text-xs text-muted-foreground truncate">{currentUser.email}</p>
            )}
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => { void signOut(); }}
            disabled={isSigningOut}
            className="shrink-0"
          >
            <LogOut size={14} className="mr-1.5" />
            {isSigningOut ? 'Signing out…' : 'Sign out'}
          </Button>
        </div>
      </section>

      {!isDm && (
        <section className="mb-8">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">
            Character
          </p>
          <ProfileDdbSettings
            campaignId={campaignId}
            syncToCampaign
            hasLinkedCharacter={Boolean(
              campaign.members.find((m) => m.userId === currentUser?.userId)?.characterId
            )}
          />
        </section>
      )}

      {isDm && (
        <section className="mb-8">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">
            Profile
          </p>
          <ProfileDdbSettings />
        </section>
      )}

      {!isDm && (
        <section className="mb-8 rounded-xl border border-border p-4 text-sm text-muted-foreground">
          <div className="flex items-center gap-2">
            <ShieldOff size={14} className="opacity-60" />
            DM-only campaign administration is hidden for players.
          </div>
        </section>
      )}

      {/* Section: Members */}
      {isDm && <section className="mb-8">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">
          Members
        </p>
        <MemberManagement campaignId={campaignId} />
      </section>}

      {/* Section: Invite Code */}
      {isDm && <section className="mb-8">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">
          Invite Code
        </p>
        <InviteCodePanel
          campaignId={campaignId}
          inviteCode={resolvedInviteCode}
          onCodeChange={setLocalInviteCode}
        />
      </section>}

      {/* Section: World — NPCs & locations (full DM library + visibility) */}
      {isDm && (
        <section className="mb-8 space-y-6">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">
            World
          </p>
          <p className="text-sm text-muted-foreground -mt-2 mb-2">
            NPCs and locations start hidden from players until you show them in World &amp; Timeline or mark
            an NPC as traveling with the party. Add combat stats on an NPC to reuse them when building
            encounters, or keep a dedicated bestiary in the Saved Enemy Roster below.
          </p>
          <div className="rounded-xl border border-border p-4 space-y-4">
            <NpcRoster campaignId={campaignId} isDM />
          </div>
          <div className="rounded-xl border border-border p-4 space-y-4">
            <LocationsList campaignId={campaignId} isDM />
          </div>
          <SavedEnemyRoster campaignId={campaignId} />
        </section>
      )}

      {/* Section: Party Inventory */}
      {isDm && (
        <section className="mb-8">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">
            Party Inventory
          </p>
          <div className="rounded-xl border border-border p-4 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">Import from another campaign</p>
              <p className="text-xs text-muted-foreground mt-0.5">
                Move all party inventory (and optionally currency) from one of your other campaigns into this one.
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              className="shrink-0"
              onClick={() => setImportInventoryOpen(true)}
            >
              <ArrowRightLeft size={14} className="mr-1.5" />
              Import
            </Button>
          </div>
          <ImportInventoryDialog
            campaignId={campaignId}
            open={importInventoryOpen}
            onOpenChange={setImportInventoryOpen}
          />
        </section>
      )}

      {/* Section: Danger Zone */}
      {isDm && <section className="mb-8">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">
          Danger Zone
        </p>
        <div className="rounded-xl border border-red-800 p-4 flex flex-col gap-3">
          <div className="flex items-start gap-2">
            <Flag size={14} className="text-red-400 mt-0.5 shrink-0" />
            <div className="flex-1">
              <p className="text-sm font-medium text-foreground">Mark Campaign Complete</p>
              <p className="text-xs text-muted-foreground mt-0.5">
                {isComplete
                  ? 'This campaign is currently complete. Reopen to resume play.'
                  : 'Complete the campaign when the adventure has concluded.'}
              </p>
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="border-red-800 text-red-400 hover:bg-red-950 hover:text-red-300 w-full"
            disabled={completeMutation.isPending}
            onClick={() => completeMutation.mutate(isComplete ? 'reopen' : 'complete')}
          >
            {completeMutation.isPending
              ? 'Updating…'
              : isComplete
                ? 'Reopen Campaign'
                : 'Mark Campaign Complete'}
          </Button>
        </div>
      </section>}
    </main>
  );
}
