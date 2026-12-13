'use client';

import { useMutation } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';

export function confirmRemoveFromBattle(name: string): boolean {
  if (typeof window === 'undefined') return false;
  return window.confirm(`Remove ${name} from this battle?`);
}

export function useRemoveFromBattle(campaignId: string, encounterId: string) {
  return useMutation({
    mutationFn: (combatantId: string) =>
      encounters.removeCombatant(campaignId, encounterId, combatantId),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
    },
  });
}

export function combatantKindLabel(combatant: {
  type: string;
  characterKind?: 'pc' | 'companion' | null;
}): string {
  if (combatant.type === 'enemy') return 'Enemy';
  if (combatant.type === 'npc') return 'NPC';
  if (combatant.characterKind === 'companion') return 'Companion';
  return 'Player';
}
