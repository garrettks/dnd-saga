'use client';

import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { skillCheckRequests, characters, party } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { CompileRevealView } from '@/components/campaign/CompileRevealView';
import type { LocationDetailRow } from '@/lib/api';

const SKILLS = [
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

interface Props {
  campaignId: string;
  sessionId: string | null;
  locationId: string;
  initialRequestId: string | null;
  initialDetail: LocationDetailRow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function RunCheckDialog({
  campaignId,
  sessionId,
  locationId,
  initialRequestId,
  initialDetail,
  open,
  onOpenChange,
}: Props) {
  const qc = useQueryClient();
  const [phase, setPhase] = useState<'configure' | 'waiting' | 'compile'>('configure');
  const [localRequestId, setLocalRequestId] = useState<string | null>(null);

  const [skill, setSkill] = useState<string>('perception');
  const [dc, setDc] = useState<string>('15');
  const [groupCheck, setGroupCheck] = useState(false);
  const [rollAdvantage, setRollAdvantage] = useState<'none' | 'advantage' | 'disadvantage'>('none');
  const [selectedChars, setSelectedChars] = useState<string[]>([]);

  const { data: roster = [] } = useQuery({
    queryKey: queryKeys.characters.list(campaignId),
    queryFn: () => characters.list(campaignId),
    enabled: open,
  });

  const { data: passives = [] } = useQuery({
    queryKey: queryKeys.party.passives(campaignId),
    queryFn: () => party.passives(campaignId),
    enabled: open,
  });

  const { data: inbound } = useQuery({
    queryKey: ['skillCheckRequest', campaignId, initialRequestId],
    queryFn: () => skillCheckRequests.get(campaignId, initialRequestId!),
    enabled: open && !!initialRequestId,
  });

  const requestId = initialRequestId ?? localRequestId;

  const { data: live } = useQuery({
    queryKey: ['skillCheckRequest', campaignId, requestId],
    queryFn: () => skillCheckRequests.get(campaignId, requestId!),
    enabled: open && !!requestId && phase !== 'configure',
    refetchInterval: phase === 'waiting' ? 2000 : false,
  });

  useEffect(() => {
    if (!open) {
      setPhase('configure');
      setLocalRequestId(null);
      setRollAdvantage('none');
      return;
    }
    if (initialRequestId && inbound?.request) {
      const r = inbound.request;
      setSkill(r.skill);
      setDc(r.dc != null ? String(r.dc) : '15');
      if (r.status === 'running') setPhase('waiting');
      else setPhase('configure');
    } else if (initialDetail) {
      setSkill(initialDetail.skill ?? 'perception');
      setDc(initialDetail.dc != null ? String(initialDetail.dc) : '15');
      setPhase('configure');
    }
  }, [open, initialRequestId, inbound, initialDetail]);

  useEffect(() => {
    if (!open || roster.length === 0) return;
    setSelectedChars(roster.map((c) => c.characterId));
  }, [open, roster]);

  const runMut = useMutation({
    mutationFn: async (opts: { resolveWithPassives: boolean }) => {
      let rid = initialRequestId ?? localRequestId;
      if (!rid) {
        if (!initialDetail?.detailId) {
          throw new Error('Missing location detail for new request');
        }
        const created = await skillCheckRequests.create(campaignId, {
          sessionId: sessionId ?? undefined,
          targetKind: 'location_detail',
          targetId: initialDetail.detailId,
          skill: skill as (typeof SKILLS)[number],
        });
        rid = created.requestId;
        setLocalRequestId(rid);
      }
      const n = Number(dc);
      if (!Number.isFinite(n) || n < 1) throw new Error('Invalid DC');
      const out = await skillCheckRequests.run(campaignId, rid, {
        dc: Math.floor(n),
        characterIds: selectedChars,
        groupCheck,
        resolveWithPassives: opts.resolveWithPassives,
        ...(opts.resolveWithPassives ? {} : { advantage: rollAdvantage }),
      });
      return { requestId: rid, out };
    },
    onSuccess: (data) => {
      setPhase('waiting');
      qc.invalidateQueries({ queryKey: queryKeys.skillCheckRequests.list(campaignId) });
      qc.invalidateQueries({ queryKey: ['skillCheckRequest', campaignId, data.requestId] });
    },
  });

  const targetCount = runMut.data?.out.targets.length ?? selectedChars.length;
  const resultCount = live?.results.length ?? 0;

  const passiveForSkill = (characterId: string): number | null => {
    const row = passives.find((p) => p.characterId === characterId);
    if (!row) return null;
    if (skill === 'perception') return row.passive.perception;
    if (skill === 'investigation') return row.passive.investigation;
    if (skill === 'insight') return row.passive.insight;
    return null;
  };

  const nDc = Number(dc);
  const canPassive =
    ['perception', 'investigation', 'insight'].includes(skill) &&
    Number.isFinite(nDc) &&
    nDc >= 1;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-base">
            {phase === 'compile' ? 'Reveal & wrap up' : 'Skill check'}
          </DialogTitle>
        </DialogHeader>

        {phase === 'compile' && requestId ? (
          <CompileRevealView
            campaignId={campaignId}
            requestId={requestId}
            locationId={locationId}
            onDone={() => onOpenChange(false)}
          />
        ) : phase === 'configure' ? (
          <div className="space-y-4 pt-1">
            <div>
              <label className="text-xs font-medium text-muted-foreground">Skill</label>
              <select
                value={skill}
                onChange={(e) => setSkill(e.target.value)}
                disabled={!!initialRequestId}
                className="mt-1 w-full h-9 rounded-md border border-input bg-background px-2 text-sm capitalize"
              >
                {SKILLS.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground">DC</label>
              <Input
                value={dc}
                onChange={(e) => setDc(e.target.value)}
                className="mt-1"
                inputMode="numeric"
              />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground">
                Advantage / disadvantage
              </label>
              <select
                value={rollAdvantage}
                onChange={(e) =>
                  setRollAdvantage(e.target.value as 'none' | 'advantage' | 'disadvantage')
                }
                className="mt-1 w-full h-9 rounded-md border border-input bg-background px-2 text-sm"
              >
                <option value="none">Normal</option>
                <option value="advantage">Advantage</option>
                <option value="disadvantage">Disadvantage</option>
              </select>
            </div>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={groupCheck}
                onChange={(e) => setGroupCheck(e.target.checked)}
              />
              Group check (half or more must pass)
            </label>
            <div>
              <div className="flex items-center justify-between mb-2">
                <p className="text-xs font-medium text-muted-foreground">Targets</p>
                {roster.length > 0 && (
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={roster.every((c) => selectedChars.includes(c.characterId))}
                      onChange={() => {
                        const allSelected = roster.every((c) => selectedChars.includes(c.characterId));
                        setSelectedChars(allSelected ? [] : roster.map((c) => c.characterId));
                      }}
                    />
                    All
                  </label>
                )}
              </div>
              <ul className="space-y-1.5 max-h-40 overflow-y-auto">
                {roster.map((c) => {
                  const passive = passiveForSkill(c.characterId);
                  const auto =
                    passive != null && Number.isFinite(nDc) ? passive >= nDc : false;
                  return (
                    <li key={c.characterId} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={selectedChars.includes(c.characterId)}
                        onChange={() =>
                          setSelectedChars((prev) =>
                            prev.includes(c.characterId)
                              ? prev.filter((id) => id !== c.characterId)
                              : [...prev, c.characterId]
                          )
                        }
                      />
                      <span className="flex-1 truncate">{c.name}</span>
                      {passive != null ? (
                        <span className="text-xs text-muted-foreground whitespace-nowrap">
                          Passive {passive}
                        </span>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                      {auto ? (
                        <Badge variant="secondary" className="text-[10px]">
                          Auto-pass
                        </Badge>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </div>
            <div className="flex flex-col gap-2">
              <Button
                type="button"
                disabled={runMut.isPending || selectedChars.length === 0}
                onClick={() => runMut.mutate({ resolveWithPassives: false })}
              >
                Send rolls to players
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={
                  runMut.isPending || selectedChars.length === 0 || !canPassive
                }
                onClick={() => runMut.mutate({ resolveWithPassives: true })}
              >
                Skip rolls — use passives
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4 pt-1">
            <p className="text-xs text-muted-foreground">
              Results ({resultCount}/{targetCount || '?'})
            </p>
            <ul className="space-y-2 max-h-56 overflow-y-auto">
              {(live?.results ?? []).map((r) => (
                <li
                  key={r.characterId}
                  className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm"
                >
                  <span className="truncate">{r.characterName}</span>
                  <span className="text-muted-foreground text-xs shrink-0">
                    {r.total}
                    {r.d20 === 10 ? ' (passive)' : ` · d20 ${r.d20}`}
                  </span>
                  {r.passed ? (
                    <Badge className="bg-emerald-600 shrink-0">Pass</Badge>
                  ) : (
                    <Badge variant="destructive" className="shrink-0">
                      Fail
                    </Badge>
                  )}
                </li>
              ))}
            </ul>
            <Button type="button" variant="secondary" className="w-full" onClick={() => setPhase('compile')}>
              Compile reveal
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
