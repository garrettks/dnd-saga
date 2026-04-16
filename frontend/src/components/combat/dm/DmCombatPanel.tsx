'use client';

import { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { TurnOrderList } from '@/components/combat/TurnOrderList';
import { DmCombatantRow } from './DmCombatantRow';
import { EndEncounterButton } from './EndEncounterButton';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { Swords, SkipForward } from 'lucide-react';
import type { EncounterDetail } from '@/components/combat/CombatView';

interface DmCombatPanelProps {
  campaignId: string;
  encounterId: string;
}

export function DmCombatPanel({ campaignId, encounterId }: DmCombatPanelProps) {
  const { currentTurnCombatantId, advanceTurn } = useDndStore();

  // Per-combatant AC visibility overrides (local state only — no dedicated endpoint yet)
  const [acVisibleOverrides, setAcVisibleOverrides] = useState<Record<string, boolean>>({});

  function toggleAcVisible(combatantId: string) {
    setAcVisibleOverrides((prev) => ({
      ...prev,
      [combatantId]: !prev[combatantId],
    }));
  }

  function getAcVisible(combatantId: string, serverValue: boolean) {
    if (combatantId in acVisibleOverrides) return acVisibleOverrides[combatantId];
    return serverValue;
  }

  // Load encounter data
  const { data: encounter, isLoading, isError } = useQuery<EncounterDetail>({
    queryKey: queryKeys.encounters.detail(campaignId, encounterId),
    queryFn: () => encounters.get(campaignId, encounterId) as Promise<EncounterDetail>,
    refetchInterval: 5_000,
  });

  // Keep Zustand turn state in sync with server
  const serverTurnId = encounter?.currentTurnCombatantId;
  const serverRound = encounter?.currentRound;
  const storeTurnId = useDndStore((s) => s.currentTurnCombatantId);
  const storeRound = useDndStore((s) => s.currentRound);

  if (
    serverTurnId &&
    serverRound !== undefined &&
    (serverTurnId !== storeTurnId || serverRound !== storeRound)
  ) {
    advanceTurn(serverTurnId, serverRound);
  }

  // Next turn mutation
  const nextTurnMutation = useMutation({
    mutationFn: () => encounters.nextTurn(campaignId, encounterId),
    onSuccess: (data) => {
      const result = data as { currentTurnCombatantId?: string; currentRound?: number };
      if (result.currentTurnCombatantId && result.currentRound !== undefined) {
        advanceTurn(result.currentTurnCombatantId, result.currentRound);
      }
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
    },
  });

  if (isLoading) {
    return (
      <div className="flex flex-col gap-3 p-4">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-24 w-full rounded-xl" />
      </div>
    );
  }

  if (isError || !encounter) {
    return (
      <div className="flex flex-col items-center justify-center p-8 gap-3 text-center">
        <Swords size={40} className="text-red-500 opacity-60" />
        <p className="text-sm text-muted-foreground">
          Failed to load encounter. Try refreshing.
        </p>
      </div>
    );
  }

  const enemies = encounter.combatants.filter((c) => c.type === 'enemy');
  const activeCombatant = encounter.combatants.find(
    (c) => c.combatantId === currentTurnCombatantId
  );
  const isEnemyTurn = activeCombatant?.type === 'enemy';

  return (
    <div className="flex flex-col gap-4 p-4 pb-24">
      {/* Header: round counter + encounter name */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Swords size={16} className="text-amber-400" />
          <span className="text-sm font-bold text-amber-400 uppercase tracking-wide">
            DM View
          </span>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-sm font-bold text-foreground">
            Round {encounter.currentRound}
          </span>
          <span className="text-xs text-muted-foreground truncate max-w-[120px]">
            {encounter.name}
          </span>
        </div>
      </div>

      {/* Shared turn order (Phase 7 component) */}
      <section>
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-2">
          Turn Order
        </p>
        <TurnOrderList
          campaignId={campaignId}
          encounterId={encounterId}
          combatants={encounter.combatants}
        />
      </section>

      {/* End Turn button — only shown when it's an enemy's turn */}
      {isEnemyTurn && (
        <Button
          className="w-full bg-amber-600 hover:bg-amber-500 text-white font-semibold"
          onClick={() => nextTurnMutation.mutate()}
          disabled={nextTurnMutation.isPending}
        >
          <SkipForward size={14} className="mr-1.5" />
          {nextTurnMutation.isPending
            ? 'Advancing…'
            : `End ${activeCombatant?.name ?? 'Enemy'}'s Turn`}
        </Button>
      )}
      {nextTurnMutation.isError && (
        <p className="text-xs text-red-400 text-center">Failed to advance turn.</p>
      )}

      {/* DM-only enemy controls */}
      {enemies.length > 0 && (
        <section>
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-2">
            Enemy Controls
          </p>
          <div className="space-y-2">
            {enemies.map((combatant) => (
              <DmCombatantRow
                key={combatant.combatantId}
                combatant={combatant}
                campaignId={campaignId}
                encounterId={encounterId}
                acVisible={getAcVisible(combatant.combatantId, combatant.acVisible)}
                onToggleAcVisible={toggleAcVisible}
              />
            ))}
          </div>
        </section>
      )}

      {/* End encounter */}
      <EndEncounterButton campaignId={campaignId} encounterId={encounterId} />
    </div>
  );
}
