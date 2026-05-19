'use client';

import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { MapPin, ScrollText, Sparkles, Zap } from 'lucide-react';
import { locations, locationDetails, skillCheckRequests, quests, characters } from '@/lib/api';
import type { LocationDetailRow, SkillCheckRequestRow } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { SpellSlotPips } from '@/components/character/SpellSlotPips';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { EntityDrawer } from '@/components/timeline/EntityDrawer';
import type { EntityOpenTarget } from '@/components/timeline/EntityChip';
import { RecentSessionLogCard } from '@/components/campaign/RecentSessionLogCard';
import { cn } from '@/lib/utils';

const SKILL_OPTIONS = [
  'perception',
  'investigation',
  'arcana',
  'history',
  'nature',
  'religion',
  'insight',
  'medicine',
  'survival',
  'other',
] as const;

function formatSkill(s: string): string {
  return s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

interface Props {
  campaignId: string;
  sessionId: string | null;
  characterId: string | null;
}

export function PlayerGameplayCard({ campaignId, sessionId, characterId }: Props) {
  const qc = useQueryClient();
  const [drawer, setDrawer] = useState<EntityOpenTarget | null>(null);
  const [checkOpen, setCheckOpen] = useState(false);
  const [checkDetail, setCheckDetail] = useState<LocationDetailRow | null>(null);
  const [checkSkill, setCheckSkill] = useState<string>('perception');
  const [checkNote, setCheckNote] = useState('');

  const { data: locList = [] } = useQuery({
    queryKey: queryKeys.locations.list(campaignId),
    queryFn: () => locations.list(campaignId),
    enabled: !!campaignId,
  });

  const current = useMemo(
    () => locList.find((l) => l.isCurrentPartyLocation) ?? null,
    [locList]
  );

  const { data: currentDetail } = useQuery({
    queryKey: current
      ? queryKeys.locations.detail(campaignId, current.locationId)
      : ['locations', campaignId, 'detail', 'none'],
    queryFn: () => locations.get(campaignId, current!.locationId),
    enabled: !!current,
  });

  const { data: details = [] } = useQuery({
    queryKey: queryKeys.locationDetails.list(campaignId, current?.locationId ?? ''),
    queryFn: () => locationDetails.list(campaignId, current!.locationId),
    enabled: !!current,
  });

  const { data: questList = [] } = useQuery({
    queryKey: queryKeys.quests.list(campaignId),
    queryFn: () => quests.list(campaignId),
    enabled: !!campaignId,
  });

  const questById = useMemo(() => new Map(questList.map((q) => [q.questId, q])), [questList]);

  const { data: myRequests = [] } = useQuery({
    queryKey: queryKeys.skillCheckRequests.list(campaignId),
    queryFn: () => skillCheckRequests.list(campaignId),
    enabled: !!campaignId,
  });

  const pendingMine = useMemo(
    () =>
      myRequests.filter(
        (r) =>
          r.status === 'pending' || r.status === 'running'
      ),
    [myRequests]
  );

  const { data: charDetail } = useQuery({
    queryKey: characterId
      ? queryKeys.characters.detail(campaignId, characterId)
      : ['characters', campaignId, 'none'],
    queryFn: () => characters.get(campaignId, characterId!),
    enabled: !!characterId,
  });

  const slotLevels = useMemo(() => {
    if (!charDetail?.spellSlotsMax) return [];
    return Object.entries(charDetail.spellSlotsMax)
      .map(([lvl, max]) => ({ level: Number(lvl), max: Number(max) }))
      .filter((s) => s.max > 0)
      .sort((a, b) => a.level - b.level);
  }, [charDetail]);

  const slotMutation = useMutation({
    mutationFn: (newSlots: Record<string, number>) =>
      characters.updateResources(campaignId, characterId!, { spellSlots: newSlots }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.characters.detail(campaignId, characterId!) });
    },
  });

  function handleSlotToggle(level: number, newCurrent: number) {
    const current = charDetail?.spellSlots ?? {};
    slotMutation.mutate({ ...current, [String(level)]: newCurrent });
  }

  const createRequestMut = useMutation({
    mutationFn: () =>
      skillCheckRequests.create(campaignId, {
        sessionId: sessionId ?? undefined,
        targetKind: checkDetail ? 'location_detail' : 'free',
        targetId: checkDetail?.detailId,
        skill: checkSkill,
        note: checkNote.trim() || undefined,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.skillCheckRequests.all(campaignId) });
      setCheckOpen(false);
      setCheckNote('');
      setCheckDetail(null);
    },
  });

  function openRequestForDetail(d: LocationDetailRow) {
    setCheckDetail(d);
    setCheckSkill((d.skill as string) || 'perception');
    setCheckOpen(true);
  }

  const revealedQuestHooks = useMemo(() => {
    return details.filter((d) => d.revealed && d.questId);
  }, [details]);

  return (
    <div className="space-y-4">
      <RecentSessionLogCard campaignId={campaignId} sessionId={sessionId} />
      <div className="rounded-lg border border-border bg-card p-4 space-y-3">
        <div className="flex items-start gap-2">
          <MapPin className="h-4 w-4 shrink-0 text-emerald-500 mt-0.5" />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
              Your location
            </p>
            <p className="text-sm font-semibold truncate">
              {current?.name ?? 'No location set yet'}
            </p>
            {currentDetail?.description ? (
              <p className="text-xs text-muted-foreground mt-2 leading-relaxed">
                {currentDetail.description}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground mt-2 italic">No description.</p>
            )}
          </div>
        </div>

        {revealedQuestHooks.length > 0 && (
          <div className="rounded-md border border-violet-500/35 bg-violet-500/10 px-3 py-2 space-y-2">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-violet-300 flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5" />
              Quest hook
            </p>
            {revealedQuestHooks.map((d) => {
              const q = d.questId ? questById.get(d.questId) : undefined;
              if (!d.questId) return null;
              return (
                <button
                  key={d.detailId}
                  type="button"
                  onClick={() =>
                    setDrawer({
                      entityType: 'quest',
                      entityId: d.questId,
                      label: q?.title ?? 'Quest',
                    })
                  }
                  className="w-full text-left rounded border border-violet-500/25 bg-background/60 px-2 py-1.5 hover:bg-background/90 transition-colors"
                >
                  <p className="text-xs font-medium text-foreground">
                    {q?.title ?? 'Linked quest'}
                  </p>
                  <p className="text-[11px] text-muted-foreground mt-0.5 line-clamp-2">
                    From detail: {d.name}
                  </p>
                </button>
              );
            })}
          </div>
        )}

        <div>
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-2">
            Discoveries
          </p>
          {details.length === 0 ? (
            <p className="text-xs text-muted-foreground italic">No interactable details here.</p>
          ) : (
            <ul className="space-y-2">
              {details.map((d) => (
                <li
                  key={d.detailId}
                  className={cn(
                    'rounded-md border border-border/80 bg-muted/20 px-3 py-2',
                    d.revealed && d.questId && 'ring-1 ring-violet-500/30'
                  )}
                >
                  <p className="text-sm font-medium text-foreground">{d.name}</p>
                  {d.visibleSummary ? (
                    <p className="text-xs text-muted-foreground mt-1">{d.visibleSummary}</p>
                  ) : null}
                  {d.revealed && d.hiddenDescription ? (
                    <p className="text-xs text-foreground/90 mt-2 border-l-2 border-primary/50 pl-2">
                      {d.hiddenDescription}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap gap-2 mt-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      className="h-8 text-xs"
                      disabled={!sessionId}
                      onClick={() => openRequestForDetail(d)}
                    >
                      Request check
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {pendingMine.length > 0 && (
        <div className="rounded-lg border border-border bg-card p-4 space-y-2">
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
            Your check requests
          </p>
          <ul className="space-y-2">
            {pendingMine.map((r: SkillCheckRequestRow) => (
              <li
                key={r.requestId}
                className="text-xs rounded-md border border-border/60 px-2 py-1.5 flex justify-between gap-2"
              >
                <span className="text-foreground">
                  {formatSkill(r.skill)}
                  {r.note ? ` — ${r.note}` : ''}
                </span>
                <span className="text-muted-foreground shrink-0 capitalize">{r.status}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {slotLevels.length > 0 && (
        <div className="rounded-lg border border-border bg-card p-4 space-y-2">
          <div className="flex items-center gap-1.5">
            <Zap className="h-4 w-4 text-blue-400" />
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
              Spell slots
            </p>
          </div>
          <div className="space-y-1">
            {slotLevels.map(({ level, max }) => {
              const ordinals = ['1st','2nd','3rd','4th','5th','6th','7th','8th','9th'];
              const current = Number(charDetail?.spellSlots?.[String(level)] ?? max);
              return (
                <div key={level} className="flex items-center gap-3">
                  <span className="text-xs text-muted-foreground w-7 shrink-0">{ordinals[level - 1]}</span>
                  <SpellSlotPips
                    level={level}
                    current={current}
                    max={max}
                    onToggle={(val) => handleSlotToggle(level, val)}
                    isUpdating={slotMutation.isPending}
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="rounded-lg border border-dashed border-border bg-card/40 p-4 flex flex-col gap-2">
        <div className="flex items-center gap-2 text-muted-foreground">
          <ScrollText className="h-4 w-4" />
          <p className="text-sm font-medium text-foreground">Character sheet</p>
        </div>
        <p className="text-xs text-muted-foreground">
          Notes, inventory, and the Character Advisor live on your sheet.
        </p>
        {characterId ? (
          <Button asChild variant="outline" size="sm" className="w-full sm:w-auto">
            <Link href={`/campaigns/${campaignId}/characters/${characterId}`}>Open sheet</Link>
          </Button>
        ) : (
          <p className="text-xs text-amber-600">Link a character in campaign settings.</p>
        )}
      </div>

      <Dialog open={checkOpen} onOpenChange={setCheckOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Request a check</DialogTitle>
          </DialogHeader>
          {checkDetail ? (
            <p className="text-xs text-muted-foreground -mt-2">
              About: <span className="text-foreground font-medium">{checkDetail.name}</span>
            </p>
          ) : null}
          <div className="space-y-3 py-2">
            <div>
              <span className="text-xs font-medium text-muted-foreground">Skill</span>
              <select
                value={checkSkill}
                onChange={(e) => setCheckSkill(e.target.value)}
                className="mt-1.5 w-full h-10 rounded-md border border-input bg-background px-3 text-sm"
              >
                {SKILL_OPTIONS.map((s) => (
                  <option key={s} value={s}>
                    {formatSkill(s)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <span className="text-xs font-medium text-muted-foreground">Note to DM (optional)</span>
              <Input
                value={checkNote}
                onChange={(e) => setCheckNote(e.target.value)}
                placeholder="What are you trying to learn?"
                className="mt-1"
              />
            </div>
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={() => setCheckOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={!sessionId || createRequestMut.isPending}
              onClick={() => createRequestMut.mutate()}
            >
              {createRequestMut.isPending ? 'Sending…' : 'Send request'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <EntityDrawer
        campaignId={campaignId}
        root={drawer}
        open={drawer !== null}
        onClose={() => setDrawer(null)}
        isDM={false}
      />
    </div>
  );
}
