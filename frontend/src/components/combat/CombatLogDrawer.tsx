'use client';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, Swords } from 'lucide-react';
import { timeline } from '@/lib/api';
import type { TimelineListRow } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Button } from '@/components/ui/button';
import { EntityChip, type EntityOpenTarget } from '@/components/timeline/EntityChip';
import { EntityDrawer } from '@/components/timeline/EntityDrawer';
import type { EncounterDetail } from './CombatView';
import { cn } from '@/lib/utils';

interface Props {
  campaignId: string;
  encounterId: string;
  encounter: EncounterDetail;
  isDm?: boolean;
}

function roundFromEvent(ev: TimelineListRow): number | null {
  const r = ev.eventData?.round;
  return typeof r === 'number' ? r : null;
}

export function CombatLogDrawer({ campaignId, encounterId, encounter, isDm = false }: Props) {
  const [open, setOpen] = useState(false);
  const [drawer, setDrawer] = useState<EntityOpenTarget | null>(null);

  const { data: events = [], isLoading } = useQuery({
    queryKey: [...queryKeys.timeline.list(campaignId), 'combat', encounterId],
    queryFn: async () => {
      const rows = await timeline.list(campaignId, { category: 'combat', limit: 150 });
      return rows.filter((e) => e.eventData?.encounterId === encounterId);
    },
    enabled: !!campaignId && !!encounterId,
    refetchInterval: 4_000,
  });

  const chronological = useMemo(() => [...events].reverse(), [events]);

  const lastSummary = events[0]?.summary ?? 'No actions yet.';

  const activeCombatant = encounter.combatants.find(
    (c) => c.combatantId === encounter.currentTurnCombatantId
  );

  const headerMid = activeCombatant
    ? `${activeCombatant.name}'s turn`
    : 'Waiting…';

  const grouped = useMemo(() => {
    const map = new Map<number, TimelineListRow[]>();
    for (const ev of chronological) {
      const r = roundFromEvent(ev) ?? encounter.currentRound;
      const list = map.get(r) ?? [];
      list.push(ev);
      map.set(r, list);
    }
    return [...map.entries()].sort((a, b) => a[0] - b[0]);
  }, [chronological, encounter.currentRound]);

  return (
    <>
      <div
        className={cn(
          'border-t border-zinc-800 bg-zinc-950/95 backdrop-blur-sm shrink-0',
          open && 'shadow-[0_-8px_24px_rgba(0,0,0,0.35)]'
        )}
      >
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex w-full items-center gap-2 px-4 py-2.5 text-left hover:bg-zinc-900/80 transition-colors"
        >
          <Swords className="h-4 w-4 text-amber-400 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Combat log
            </p>
            <p className="text-xs text-foreground truncate">
              Round {encounter.currentRound} · {headerMid}
            </p>
            <p className="text-[11px] text-muted-foreground truncate">Last: {lastSummary}</p>
          </div>
          {open ? (
            <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />
          ) : (
            <ChevronUp className="h-4 w-4 text-muted-foreground shrink-0 rotate-180" />
          )}
        </button>

        {open && (
          <div className="max-h-[45dvh] overflow-y-auto px-4 pb-4 space-y-4 border-t border-zinc-800/80">
            {isLoading && (
              <p className="text-xs text-muted-foreground py-3">Loading events…</p>
            )}
            {!isLoading && chronological.length === 0 && (
              <p className="text-xs text-muted-foreground py-3">No combat events recorded yet.</p>
            )}
            {grouped.map(([round, row]) => (
              <section key={round}>
                <p className="text-[10px] font-bold uppercase tracking-wider text-amber-500/90 mb-2 sticky top-0 bg-zinc-950/95 py-1">
                  Round {round}
                </p>
                <ul className="space-y-2">
                  {row.map((ev) => (
                    <li
                      key={ev.eventId}
                      className="rounded-md border border-zinc-800/80 bg-zinc-900/40 px-2.5 py-2 text-xs leading-snug"
                    >
                      <p className="text-foreground/90">{ev.summary}</p>
                      {ev.refs.length > 0 && (
                        <div className="flex flex-wrap gap-1 mt-1.5">
                          {ev.refs.map((r, i) => (
                            <EntityChip
                              key={`${ev.eventId}-${i}`}
                              refEntry={r}
                              hints={{
                                encounterId,
                                characterId:
                                  typeof ev.eventData?.characterId === 'string'
                                    ? ev.eventData.characterId
                                    : undefined,
                              }}
                              compact
                              onOpen={setDrawer}
                            />
                          ))}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full text-xs text-muted-foreground"
              onClick={() => setOpen(false)}
            >
              Collapse
            </Button>
          </div>
        )}
      </div>

      <EntityDrawer
        campaignId={campaignId}
        root={drawer}
        open={drawer !== null}
        onClose={() => setDrawer(null)}
        isDM={isDm}
      />
    </>
  );
}
