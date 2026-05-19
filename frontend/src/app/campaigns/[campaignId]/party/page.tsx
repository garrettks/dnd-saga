'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, ShieldOff, Users } from 'lucide-react';
import { campaigns, characters, resolveBackendUrl } from '@/lib/api';
import type {
  CampaignDetail,
  CharacterDetail,
  Character,
  Member,
} from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';

function HpBar({
  current,
  max,
}: {
  current: number | null;
  max: number | null;
}) {
  if (current == null || max == null || max <= 0) {
    return <span className="text-xs text-muted-foreground">HP unknown</span>;
  }
  const pct = Math.min(100, Math.max(0, (current / max) * 100));
  const color =
    pct >= 60
      ? 'bg-primary'
      : pct >= 25
        ? 'bg-amber-500'
        : 'bg-destructive';
  return (
    <div className="flex items-center gap-2">
      <div className="relative h-2 w-24 overflow-hidden rounded-full bg-muted">
        <div
          className={`absolute inset-y-0 left-0 rounded-full ${color}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="text-xs font-medium text-foreground tabular-nums">
        {current} / {max}
      </span>
    </div>
  );
}

function PartyMemberCard({
  campaignId,
  member,
  assignedMember,
  players,
  characterId,
  summary,
  detail,
  detailLoading,
}: {
  campaignId: string;
  member?: Member;
  assignedMember?: Member;
  players: Member[];
  characterId: string;
  summary: Character | undefined;
  detail: CharacterDetail | undefined;
  detailLoading: boolean;
}) {
  const queryClient = useQueryClient();
  const avatarUrl = resolveBackendUrl(detail?.avatarUrl ?? detail?.avatar_url ?? null);
  const hpCurrent = detail?.hpCurrent ?? summary?.hpCurrent ?? null;
  const hpMax = detail?.hpMax ?? summary?.hpMax ?? null;
  const className = detail?.class ?? summary?.class ?? '—';
  const level = detail?.level ?? summary?.level ?? null;
  const subclass = detail?.subclass ?? null;
  const race = detail?.race ?? null;
  const ac = detail?.ac ?? null;
  const speed = detail?.speed ?? null;
  const initiative = detail?.initiativeModifier ?? null;

  const displayName =
    detail?.name ?? member?.characterName ?? summary?.name ?? 'Unknown';
  const kind = detail?.kind ?? summary?.kind ?? 'pc';
  const assignedUserId = detail?.assignedUserId ?? summary?.assignedUserId ?? null;
  const assignmentMutation = useMutation({
    mutationFn: (nextAssignedUserId: string | null) =>
      characters.assignCompanion(campaignId, characterId, nextAssignedUserId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.characters.list(campaignId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.characters.detail(campaignId, characterId) });
    },
  });

  return (
    <div className="rounded-lg border border-border bg-card p-3 transition-colors hover:border-primary/60 hover:bg-card/80">
      <Link href={`/campaigns/${campaignId}/party/${characterId}`} className="group block">
        <div className="flex items-start gap-3">
          <div className="h-14 w-14 shrink-0 overflow-hidden rounded-full border border-border bg-muted">
            {avatarUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={avatarUrl}
                alt={`${displayName} avatar`}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-base font-semibold text-muted-foreground">
                {displayName.slice(0, 1).toUpperCase()}
              </div>
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate font-[family-name:var(--font-display)] text-base text-foreground">
                  {displayName}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {kind === 'companion'
                    ? assignedMember
                      ? `Companion assigned to ${assignedMember.displayName}`
                      : 'Companion controlled by the DM'
                    : member
                      ? `Played by ${member.displayName}`
                      : 'Party character'}
                </p>
              </div>
              <ChevronRight
                className="mt-1 h-4 w-4 shrink-0 text-muted-foreground group-hover:text-foreground"
                aria-hidden
              />
            </div>

            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <Badge variant={kind === 'companion' ? 'default' : 'secondary'} className="text-[10px]">
                {kind === 'companion' ? 'Companion' : className}
                {kind !== 'companion' && level != null ? ` ${level}` : ''}
              </Badge>
              {kind === 'companion' && (
                <Badge variant="secondary" className="text-[10px]">
                  {className}
                  {level != null ? ` ${level}` : ''}
                </Badge>
              )}
              {subclass && (
                <Badge variant="outline" className="text-[10px]">
                  {subclass}
                </Badge>
              )}
              {race && (
                <span className="text-xs text-muted-foreground">{race}</span>
              )}
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5">
              <HpBar current={hpCurrent} max={hpMax} />
              <StatChip label="AC" value={ac ?? (detailLoading ? '…' : '—')} />
              <StatChip
                label="Speed"
                value={speed != null ? `${speed} ft` : detailLoading ? '…' : '—'}
              />
              <StatChip
                label="Init"
                value={
                  initiative != null
                    ? initiative >= 0
                      ? `+${initiative}`
                      : `${initiative}`
                    : detailLoading
                      ? '…'
                      : '—'
                }
              />
            </div>
          </div>
        </div>
      </Link>
      {kind === 'companion' && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <label className="text-xs font-medium text-muted-foreground" htmlFor={`assign-${characterId}`}>
            Assigned player
          </label>
          <select
            id={`assign-${characterId}`}
            value={assignedUserId ?? ''}
            disabled={assignmentMutation.isPending}
            onChange={(event) =>
              assignmentMutation.mutate(event.target.value ? event.target.value : null)
            }
            className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
          >
            <option value="">DM only</option>
            {players.map((player) => (
              <option key={player.userId} value={player.userId}>
                {player.displayName}
              </option>
            ))}
          </select>
          {assignmentMutation.isError && (
            <span className="text-xs text-destructive">Could not update assignment.</span>
          )}
        </div>
      )}
    </div>
  );
}

function StatChip({
  label,
  value,
}: {
  label: string;
  value: string | number;
}) {
  return (
    <div className="flex items-baseline gap-1 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-semibold tabular-nums text-foreground">{value}</span>
    </div>
  );
}

export default function PartyPage() {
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

  const { data: summaries } = useQuery<Character[]>({
    queryKey: queryKeys.characters.list(campaignId),
    queryFn: () => characters.list(campaignId),
    enabled: !!campaignId && campaign?.role === 'dm',
  });

  const detailQueries = useQueries({
    queries: (summaries ?? []).map((summary) => ({
      queryKey: queryKeys.characters.detail(campaignId, summary.characterId),
      queryFn: () => characters.get(campaignId, summary.characterId),
      enabled: !!campaignId && campaign?.role === 'dm',
    })),
  });

  if (campaignLoading) {
    return (
      <main className="flex-1 p-4 pb-24">
        <Skeleton className="mb-4 h-8 w-40" />
        <div className="space-y-2">
          {[0, 1, 2].map((n) => (
            <Skeleton key={n} className="h-24 w-full rounded-lg" />
          ))}
        </div>
      </main>
    );
  }

  if (campaignError || !campaign) {
    return (
      <main className="flex-1 flex flex-col items-center justify-center gap-2 p-4 pb-24 text-center">
        <ShieldOff size={36} className="text-red-500 opacity-50" />
        <p className="text-sm text-muted-foreground">Failed to load campaign.</p>
      </main>
    );
  }

  if (campaign.role !== 'dm') {
    return (
      <main className="flex-1 flex flex-col items-center justify-center gap-2 p-4 pb-24 text-center">
        <ShieldOff size={36} className="text-muted-foreground opacity-40" />
        <p className="text-sm text-muted-foreground">This page is DM only.</p>
      </main>
    );
  }

  const unlinkedPlayers = campaign.members.filter(
    (m) => m.role === 'player' && !m.characterId,
  );
  const players = campaign.members.filter((m) => m.role === 'player');
  const partyCharacters = summaries ?? [];

  return (
    <main className="flex-1 p-4 pb-24">
      <div className="mb-4 flex items-center gap-2">
        <Users className="h-5 w-5 text-muted-foreground" aria-hidden />
        <h1 className="text-lg font-bold text-foreground">Party</h1>
      </div>

      {partyCharacters.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-6 text-center">
          <p className="text-sm text-foreground">No party members yet.</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Link a player&apos;s D&amp;D Beyond character from Settings →
            Members, or promote an NPC from the world roster.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {partyCharacters.map((summary, idx) => {
            const characterId = summary.characterId;
            const member = campaign.members.find((m) => m.characterId === characterId);
            const assignedMember = summary.assignedUserId
              ? campaign.members.find((m) => m.userId === summary.assignedUserId)
              : undefined;
            const q = detailQueries[idx];
            return (
              <PartyMemberCard
                key={characterId}
                campaignId={campaignId}
                member={member}
                assignedMember={assignedMember}
                players={players}
                characterId={characterId}
                summary={summary}
                detail={q?.data}
                detailLoading={q?.isLoading ?? false}
              />
            );
          })}
        </div>
      )}

      {unlinkedPlayers.length > 0 && (
        <section className="mt-6">
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Players without a linked character
          </h2>
          <ul className="divide-y divide-border rounded-lg border border-border bg-card">
            {unlinkedPlayers.map((m) => (
              <li
                key={m.userId}
                className="flex items-center justify-between px-3 py-2 text-sm"
              >
                <span className="text-foreground">{m.displayName}</span>
                <span className="text-xs text-muted-foreground">
                  No character
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">
            Link a character from{' '}
            <Link
              href={`/campaigns/${campaignId}/settings`}
              className="text-primary hover:underline"
            >
              Settings
            </Link>
            .
          </p>
        </section>
      )}
    </main>
  );
}
