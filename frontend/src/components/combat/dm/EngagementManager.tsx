'use client';

import { useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { Button } from '@/components/ui/button';
import { Swords, Plus, X } from 'lucide-react';
import type { EncounterCombatant } from '@/components/combat/CombatantCard';

interface Props {
  campaignId: string;
  encounterId: string;
  combatants: EncounterCombatant[];
}

export function EngagementManager({ campaignId, encounterId, combatants }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);

  const addMutation = useMutation({
    mutationFn: (data: { combatantA: string; combatantB: string }) =>
      encounters.addEngagement(campaignId, encounterId, data),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      }),
  });

  const removeMutation = useMutation({
    mutationFn: (data: { combatantA: string; combatantB: string }) =>
      encounters.removeEngagement(campaignId, encounterId, data),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      }),
  });

  const nameById = useMemo(
    () => new Map(combatants.map((c) => [c.combatantId, c.name])),
    [combatants]
  );
  const activeCombatants = combatants.filter((c) => !c.isDefeated);

  const engagementPairs = useMemo(() => {
    const pairs = new Set<string>();
    for (const c of activeCombatants) {
      for (const t of c.threatenedBy ?? []) {
        const key = [c.combatantId, t].sort().join('|');
        pairs.add(key);
      }
    }
    return Array.from(pairs).map((key) => {
      const [a, b] = key.split('|');
      return { a, b };
    });
  }, [activeCombatants]);

  const selectedCombatant = activeCombatants.find((c) => c.combatantId === selected);
  const currentEngagements = new Set(selectedCombatant?.threatenedBy ?? []);

  return (
    <section className="rounded-lg border border-zinc-700 bg-zinc-900/50 p-3 space-y-2">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex items-center justify-between w-full text-left"
      >
        <span className="text-sm font-medium text-foreground flex items-center gap-1.5">
          <Swords size={14} className="text-amber-400" />
          Engagements
          <span className="text-xs text-muted-foreground ml-1">
            ({engagementPairs.length})
          </span>
        </span>
        <span className="text-xs text-muted-foreground">{expanded ? 'Hide' : 'Show'}</span>
      </button>

      {expanded && (
        <div className="space-y-3">
          <p className="text-[11px] text-muted-foreground">
            Mark which combatants threaten each other (melee reach). Moving out of reach
            provokes an opportunity attack.
          </p>

          {engagementPairs.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {engagementPairs.map(({ a, b }) => (
                <div
                  key={`${a}-${b}`}
                  className="flex items-center gap-1 rounded-full border border-amber-800/60 bg-amber-950/30 pl-2 pr-1 py-0.5 text-xs text-amber-200"
                >
                  <span>{nameById.get(a) ?? '?'}</span>
                  <span className="text-amber-500">⇌</span>
                  <span>{nameById.get(b) ?? '?'}</span>
                  <button
                    onClick={() =>
                      removeMutation.mutate({ combatantA: a, combatantB: b })
                    }
                    className="ml-0.5 rounded-full hover:bg-amber-900/60 p-0.5"
                    title="Remove engagement"
                  >
                    <X size={10} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="space-y-2 border-t border-zinc-800 pt-2">
            <label className="block text-[11px] uppercase tracking-wide text-muted-foreground">
              Add / edit for combatant
            </label>
            <select
              value={selected ?? ''}
              onChange={(e) => setSelected(e.target.value || null)}
              className="h-8 w-full rounded-md border border-input bg-background px-2 text-sm"
            >
              <option value="">Select a combatant…</option>
              {activeCombatants.map((c) => (
                <option key={c.combatantId} value={c.combatantId}>
                  {c.name} ({c.type === 'enemy' ? 'Enemy' : 'PC/NPC'})
                </option>
              ))}
            </select>

            {selectedCombatant && (
              <div className="flex flex-wrap gap-1.5">
                {activeCombatants
                  .filter((c) => c.combatantId !== selected)
                  .map((c) => {
                    const on = currentEngagements.has(c.combatantId);
                    return (
                      <Button
                        key={c.combatantId}
                        size="sm"
                        variant={on ? 'default' : 'outline'}
                        className="h-7 text-xs"
                        disabled={addMutation.isPending || removeMutation.isPending}
                        onClick={() => {
                          if (on) {
                            removeMutation.mutate({
                              combatantA: selected!,
                              combatantB: c.combatantId,
                            });
                          } else {
                            addMutation.mutate({
                              combatantA: selected!,
                              combatantB: c.combatantId,
                            });
                          }
                        }}
                      >
                        {on ? <X size={11} className="mr-1" /> : <Plus size={11} className="mr-1" />}
                        {c.name}
                      </Button>
                    );
                  })}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
