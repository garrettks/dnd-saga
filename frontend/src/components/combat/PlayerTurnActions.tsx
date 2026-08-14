'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { TurnActionSheet } from './TurnActionSheet';
import { CharacterAttackDialog } from './CharacterAttackDialog';
import { UseItemDialog } from './UseItemDialog';
import { CastSpellDialog } from './CastSpellDialog';
import type { EncounterCombatant } from './CombatView';

interface Props {
  campaignId: string;
  encounterId: string;
  combatant: EncounterCombatant;
  combatants: EncounterCombatant[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

// Shared action sheet + satellite dialogs for a player character's active
// turn. Used from the player-facing CombatView and also from the DM panel
// when the DM is the owner of the active PC (e.g. a solo-DM campaign).
export function PlayerTurnActions({
  campaignId,
  encounterId,
  combatant,
  combatants,
  open,
  onOpenChange,
}: Props) {
  const { advanceTurn } = useDndStore();
  const [attackOpen, setAttackOpen] = useState(false);
  const [attackSlot, setAttackSlot] = useState<'action' | 'bonus_action' | 'reaction'>('action');
  const [useItemOpen, setUseItemOpen] = useState(false);
  const [castSpellOpen, setCastSpellOpen] = useState(false);
  const [castSpellSlot, setCastSpellSlot] = useState<'action' | 'bonus_action'>('action');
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
      onOpenChange(false);
    },
  });

  return (
    <>
      <TurnActionSheet
        campaignId={campaignId}
        encounterId={encounterId}
        combatant={combatant}
        open={open}
        onOpenChange={onOpenChange}
        onEndTurn={() => nextTurnMutation.mutate()}
        endingTurn={nextTurnMutation.isPending}
        onAttack={(slot = 'action') => {
          setAttackSlot(slot);
          setAttackOpen(true);
        }}
        onUseItem={() => setUseItemOpen(true)}
        onCastSpell={(slot = 'action') => {
          setCastSpellSlot(slot);
          setCastSpellOpen(true);
        }}
      />
      <CharacterAttackDialog
        campaignId={campaignId}
        encounterId={encounterId}
        attacker={combatant}
        combatants={combatants}
        open={attackOpen}
        actionSlot={attackSlot}
        onOpenChange={setAttackOpen}
      />
      <UseItemDialog
        campaignId={campaignId}
        encounterId={encounterId}
        combatant={combatant}
        combatants={combatants}
        open={useItemOpen}
        onOpenChange={setUseItemOpen}
      />
      <CastSpellDialog
        campaignId={campaignId}
        encounterId={encounterId}
        combatant={combatant}
        combatants={combatants}
        open={castSpellOpen}
        initialActionSlot={castSpellSlot}
        onOpenChange={setCastSpellOpen}
      />
    </>
  );
}
