'use client';

import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { characters, encounters } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { AttackResolutionFlow } from '@/components/combat/AttackResolutionFlow';
import type { EncounterCombatant } from '@/components/combat/CombatantCard';

interface Props {
  campaignId: string;
  encounterId: string;
  attacker: EncounterCombatant;
  combatants: EncounterCombatant[];
  open: boolean;
  actionSlot?: 'action' | 'bonus_action' | 'reaction';
  onOpenChange: (open: boolean) => void;
}

export function CharacterAttackDialog({
  campaignId,
  encounterId,
  attacker,
  combatants,
  open,
  actionSlot = 'action',
  onOpenChange,
}: Props) {
  const [strikeCount, setStrikeCount] = useState(0);
  const [flowKey, setFlowKey] = useState(0);
  const actionLoggedRef = useRef(false);

  const characterQuery = useQuery({
    queryKey: queryKeys.characters.detail(campaignId, attacker.characterId ?? ''),
    queryFn: () => characters.get(campaignId, attacker.characterId!),
    enabled: open && !!attacker.characterId,
  });

  const maxAttacks = useMemo(() => {
    const extraAttack = characterQuery.data?.traits?.find(
      (trait) => trait.slug === 'extra-attack' || /extra attack/i.test(trait.name)
    );
    if (!extraAttack) return 1;
    if (/\(3\)/i.test(extraAttack.name)) return 4;
    if (/\(2\)/i.test(extraAttack.name)) return 3;
    return 2;
  }, [characterQuery.data?.traits]);

  const defaultAttackBonus = useMemo(() => {
    const attacks = characterQuery.data?.attacks ?? [];
    const physicalAttacks = attacks.filter((attack) => !attack.isSpell);
    const candidates = physicalAttacks.length > 0 ? physicalAttacks : attacks;
    return candidates.reduce(
      (highest, attack) => Math.max(highest, attack.attackBonus),
      0
    );
  }, [characterQuery.data?.attacks]);

  const defaultDamageType = useMemo(() => {
    const attacks = characterQuery.data?.attacks ?? [];
    const physicalAttacks = attacks.filter((attack) => !attack.isSpell);
    const strongest = [...(physicalAttacks.length > 0 ? physicalAttacks : attacks)]
      .sort((left, right) => right.attackBonus - left.attackBonus)[0];
    return strongest?.damageType ?? 'slashing';
  }, [characterQuery.data?.attacks]);

  const attackerIsPlayer =
    attacker.type === 'player_character' || attacker.type === 'player';
  const targetOptions = combatants.filter(
    (combatant) =>
      combatant.combatantId !== attacker.combatantId &&
      !combatant.isDefeated &&
      !(attackerIsPlayer &&
        (combatant.type === 'player_character' || combatant.type === 'player'))
  );

  const logActionMutation = useMutation({
    mutationFn: () =>
      encounters.logTurnAction(campaignId, encounterId, attacker.combatantId, {
        actionSlot,
        actionKind: 'attack',
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
    },
  });

  function consumeAttackActionOnce() {
    if (actionLoggedRef.current) return;
    actionLoggedRef.current = true;
    if (actionSlot === 'action' && attacker.actionUsed) return;
    if (actionSlot === 'bonus_action' && attacker.bonusActionUsed) return;
    if (actionSlot === 'reaction' && attacker.reactionUsed) return;
    logActionMutation.mutate();
  }

  function resetDialog() {
    setStrikeCount(0);
    setFlowKey((key) => key + 1);
    actionLoggedRef.current = false;
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) resetDialog();
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-h-[85dvh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Attack</DialogTitle>
          <DialogDescription>
            Enter your attack roll, choose targets, then apply damage to each hit.
          </DialogDescription>
        </DialogHeader>

        <AttackResolutionFlow
          key={flowKey}
          campaignId={campaignId}
          encounterId={encounterId}
          attacker={attacker}
          targetOptions={targetOptions}
          defaultAttackBonus={defaultAttackBonus}
          defaultDamageType={defaultDamageType}
          onCheckComplete={consumeAttackActionOnce}
          onClose={() => {
            resetDialog();
            onOpenChange(false);
          }}
          onRepeat={
            strikeCount < maxAttacks - 1
              ? () => {
                  setStrikeCount((count) => count + 1);
                  setFlowKey((key) => key + 1);
                }
              : undefined
          }
        />
      </DialogContent>
    </Dialog>
  );
}
