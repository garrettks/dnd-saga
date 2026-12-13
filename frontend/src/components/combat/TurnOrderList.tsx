'use client';

import { useRef } from 'react';
import { useMutation } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { useDndStore } from '@/store';
import { queryClient } from '@/lib/queryClient';
import { queryKeys } from '@/lib/queryClient';
import { CombatantCard } from './CombatantCard';
import type { EncounterCombatant } from './CombatantCard';
import {
  confirmRemoveFromBattle,
  useRemoveFromBattle,
} from '@/components/combat/dm/useRemoveFromBattle';

interface TurnOrderListProps {
  campaignId: string;
  encounterId: string;
  combatants: EncounterCombatant[];
  /** When true (DM combat panel), each row can drop that combatant from the fight. */
  allowRemove?: boolean;
  /** Hide the inline end-turn control, e.g. while a same-player handoff is on screen. */
  suppressEndTurn?: boolean;
  onTurnAdvanced?: (info: {
    endedCombatantId: string;
    endedName: string;
    nextCombatantId: string;
    round: number;
  }) => void;
}

export function TurnOrderList({
  campaignId,
  encounterId,
  combatants,
  allowRemove = false,
  suppressEndTurn = false,
  onTurnAdvanced,
}: TurnOrderListProps) {
  const { currentUser, currentTurnCombatantId, advanceTurn } = useDndStore();
  const removeMutation = useRemoveFromBattle(campaignId, encounterId);
  const endingCombatantRef = useRef<EncounterCombatant | null>(null);

  const nextTurnMutation = useMutation({
    mutationFn: () => encounters.nextTurn(campaignId, encounterId),
    onSuccess: (data) => {
      // Optimistically update turn state if the API returns the new combatant/round
      const result = data as { currentTurnCombatantId?: string; currentRound?: number };
      const ended = endingCombatantRef.current;
      if (result.currentTurnCombatantId && result.currentRound !== undefined) {
        advanceTurn(result.currentTurnCombatantId, result.currentRound);
        if (ended) {
          onTurnAdvanced?.({
            endedCombatantId: ended.combatantId,
            endedName: ended.name,
            nextCombatantId: result.currentTurnCombatantId,
            round: result.currentRound,
          });
        }
      }
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
    },
  });

  // Find the current player's combatant (by userId)
  const myUserId = currentUser?.userId;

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
        const isOwnedByMe = !!myUserId && combatant.userId === myUserId;

        return (
          <CombatantCard
            key={combatant.combatantId}
            combatant={combatant}
            isActive={isActive}
            isCurrentPlayer={isOwnedByMe}
            onEndTurn={
              isActive && isOwnedByMe && !suppressEndTurn
                ? () => {
                    endingCombatantRef.current = combatant;
                    nextTurnMutation.mutate();
                  }
                : undefined
            }
            onRemove={
              allowRemove
                ? () => {
                    if (!confirmRemoveFromBattle(combatant.name)) return;
                    removeMutation.mutate(combatant.combatantId);
                  }
                : undefined
            }
            removing={
              removeMutation.isPending &&
              removeMutation.variables === combatant.combatantId
            }
          />
        );
      })}
      {nextTurnMutation.isError && (
        <p className="text-xs text-red-400 text-center">
          Failed to advance turn. Try again.
        </p>
      )}
      {removeMutation.isError && (
        <p className="text-xs text-red-400 text-center">
          Failed to remove combatant. Try again.
        </p>
      )}
    </div>
  );
}
