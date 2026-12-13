'use client';

import { useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { TurnActionSheet } from './TurnActionSheet';
import { CharacterAttackDialog } from './CharacterAttackDialog';
import { UseItemDialog } from './UseItemDialog';
import { CastSpellDialog } from './CastSpellDialog';
import { UseCustomActionDialog } from './UseCustomActionDialog';
import type { CustomAction } from '@/lib/api';
import type { EncounterCombatant } from './CombatView';

interface Props {
  campaignId: string;
  encounterId: string;
  combatant: EncounterCombatant;
  combatants: EncounterCombatant[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Shown when this turn starts right after another combatant you control. */
  turnNote?: string;
  onTurnAdvanced?: (info: {
    endedCombatantId: string;
    endedName: string;
    nextCombatantId: string;
    round: number;
  }) => void;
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
  turnNote,
  onTurnAdvanced,
}: Props) {
  const { advanceTurn } = useDndStore();
  const endingCombatantRef = useRef(combatant);
  const [attackOpen, setAttackOpen] = useState(false);
  const [attackSlot, setAttackSlot] = useState<'action' | 'bonus_action' | 'reaction'>('action');
  const [useItemOpen, setUseItemOpen] = useState(false);
  const [castSpellOpen, setCastSpellOpen] = useState(false);
  const [castSpellSlot, setCastSpellSlot] = useState<'action' | 'bonus_action'>('action');
  const [customAction, setCustomAction] = useState<CustomAction | null>(null);
  const [customActionOpen, setCustomActionOpen] = useState(false);
  const nextTurnMutation = useMutation({
    mutationFn: () => encounters.nextTurn(campaignId, encounterId),
    onSuccess: (data) => {
      const result = data as { currentTurnCombatantId?: string; currentRound?: number };
      if (result.currentTurnCombatantId && result.currentRound !== undefined) {
        advanceTurn(result.currentTurnCombatantId, result.currentRound);
        const ended = endingCombatantRef.current;
        onTurnAdvanced?.({
          endedCombatantId: ended.combatantId,
          endedName: ended.name,
          nextCombatantId: result.currentTurnCombatantId,
          round: result.currentRound,
        });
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
        turnNote={turnNote}
        onEndTurn={() => {
          endingCombatantRef.current = combatant;
          nextTurnMutation.mutate();
        }}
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
        onCustomAction={(action) => {
          setCustomAction(action);
          setCustomActionOpen(true);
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
      <UseCustomActionDialog
        campaignId={campaignId}
        encounterId={encounterId}
        combatant={combatant}
        combatants={combatants}
        action={customAction}
        open={customActionOpen}
        onOpenChange={setCustomActionOpen}
      />
    </>
  );
}
