'use client';

import { useMutation } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { useDndStore } from '@/store';
import { queryClient } from '@/lib/queryClient';
import { queryKeys } from '@/lib/queryClient';
import { CombatantCard } from './CombatantCard';
import type { EncounterCombatant } from './CombatantCard';

interface TurnOrderListProps {
  campaignId: string;
  encounterId: string;
  combatants: EncounterCombatant[];
}

export function TurnOrderList({
  campaignId,
  encounterId,
  combatants,
}: TurnOrderListProps) {
  const { currentUser, currentTurnCombatantId, advanceTurn } = useDndStore();

  const nextTurnMutation = useMutation({
    mutationFn: () => encounters.nextTurn(campaignId, encounterId),
    onSuccess: (data) => {
      // Optimistically update turn state if the API returns the new combatant/round
      const result = data as { currentTurnCombatantId?: string; currentRound?: number };
      if (result.currentTurnCombatantId && result.currentRound !== undefined) {
        advanceTurn(result.currentTurnCombatantId, result.currentRound);
      }
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
    },
  });

  // Find the current player's combatant (by userId)
  const myUserId = currentUser?.userId;
  const myCombatantId = combatants.find((c) => c.userId === myUserId)?.combatantId;

  // Sort: non-defeated by initiative desc, then defeated at bottom
  const active = [...combatants]
    .filter((c) => !c.isDefeated)
    .sort((a, b) => (b.initiative ?? -Infinity) - (a.initiative ?? -Infinity));

  const defeated = combatants.filter((c) => c.isDefeated);

  const sorted = [...active, ...defeated];

  return (
    <div className="space-y-2">
      {sorted.map((combatant) => {
        const isActive = combatant.combatantId === currentTurnCombatantId;
        const isCurrentPlayer = combatant.combatantId === myCombatantId;

        return (
          <CombatantCard
            key={combatant.combatantId}
            combatant={combatant}
            isActive={isActive}
            isCurrentPlayer={isCurrentPlayer}
            onEndTurn={
              isActive && isCurrentPlayer
                ? () => nextTurnMutation.mutate()
                : undefined
            }
          />
        );
      })}
      {nextTurnMutation.isError && (
        <p className="text-xs text-red-400 text-center">
          Failed to advance turn. Try again.
        </p>
      )}
    </div>
  );
}
