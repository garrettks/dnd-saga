'use client';

import { useParams } from 'next/navigation';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { campaigns, characters } from '@/lib/api';
import type { CampaignDetail, Character } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { Skeleton } from '@/components/ui/skeleton';
import { CharacterSheet } from '@/components/character/CharacterSheet';
import { PlayerCharacterLinkCard } from '@/components/settings/PlayerCharacterLinkCard';
import { ChevronRight, Users } from 'lucide-react';

export default function CharacterPage() {
  const params = useParams();
  const campaignId = params.campaignId as string;

  const currentUser = useDndStore((s) => s.currentUser);

  const { data: campaign, isLoading, isError } = useQuery<CampaignDetail>({
    queryKey: queryKeys.campaigns.detail(campaignId),
    queryFn: () => campaigns.get(campaignId),
    enabled: !!campaignId,
  });

  const { data: partyCharacters } = useQuery<Character[]>({
    queryKey: queryKeys.characters.list(campaignId),
    queryFn: () => characters.list(campaignId),
    enabled: !!campaignId && !!currentUser,
  });

  if (!currentUser) {
    return (
      <main className="flex-1 p-6 pb-20 flex items-center justify-center">
        <p className="text-sm text-muted-foreground">Not signed in.</p>
      </main>
    );
  }

  if (isLoading) {
    return (
      <main className="flex-1 p-4 pb-20 space-y-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-64 w-full" />
      </main>
    );
  }

  if (isError || !campaign) {
    return (
      <main className="flex-1 p-6 pb-20 flex items-center justify-center">
        <p className="text-sm text-destructive">Failed to load campaign data.</p>
      </main>
    );
  }

  const member = campaign.members.find((m) => m.userId === currentUser.userId);
  const characterId = member?.characterId ?? null;
  const assignedCompanions = (partyCharacters ?? []).filter(
    (c) => c.kind === 'companion' && c.assignedUserId === currentUser.userId
  );

  if (!characterId) {
    const isDm = member?.role === 'dm';
    return (
      <main className="flex-1 p-6 pb-20 flex flex-col items-center justify-center gap-3 text-center">
        <p className="text-foreground font-medium">
          {isDm ? 'Dungeon Masters do not have a character sheet.' : 'No character linked.'}
        </p>
        <p className="text-sm text-muted-foreground">
          {isDm
            ? 'You can manage the campaign and NPCs from the main campaign view.'
            : 'Ask your DM to link a character to your account.'}
        </p>
        {!isDm && <PlayerCharacterLinkCard campaignId={campaignId} />}
        {!isDm && assignedCompanions.length > 0 && (
          <AssignedCompanionsList
            campaignId={campaignId}
            companions={assignedCompanions}
          />
        )}
      </main>
    );
  }

  return (
    <main className="flex-1 flex flex-col pb-20">
      {assignedCompanions.length > 0 && (
        <AssignedCompanionsList
          campaignId={campaignId}
          companions={assignedCompanions}
        />
      )}
      <CharacterSheet campaignId={campaignId} characterId={characterId} />
    </main>
  );
}

function AssignedCompanionsList({
  campaignId,
  companions,
}: {
  campaignId: string;
  companions: Character[];
}) {
  return (
    <section className="mx-4 mt-4 mb-2 rounded-lg border border-border bg-card/60 p-3">
      <div className="mb-2 flex items-center gap-2">
        <Users size={14} className="text-muted-foreground" />
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Also controlling
        </h2>
      </div>
      <ul className="space-y-1">
        {companions.map((companion) => (
          <li key={companion.characterId}>
            <Link
              href={`/campaigns/${campaignId}/party/${companion.characterId}`}
              className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-sm text-foreground hover:bg-muted/60"
            >
              <span className="truncate font-medium">{companion.name}</span>
              <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                Companion
                <ChevronRight size={14} />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
