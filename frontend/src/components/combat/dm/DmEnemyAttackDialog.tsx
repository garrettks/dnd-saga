'use client';

import { useMemo, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { AttackResolutionFlow } from '@/components/combat/AttackResolutionFlow';
import type { EncounterCombatant } from '@/components/combat/CombatView';

type ActionSlot = 'action' | 'bonus_action' | 'reaction';

interface Props {
  campaignId: string;
  encounterId: string;
  attacker: EncounterCombatant;
  combatants: EncounterCombatant[];
  open: boolean;
  actionSlot?: ActionSlot;
  onOpenChange: (open: boolean) => void;
}

interface AttackDefaults {
  attackBonus: number;
  damageType: string;
}

const DAMAGE_TYPE_PATTERN =
  /\b(acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder)\b/i;

function parseAttackDefaults(raw: unknown): AttackDefaults | null {
  if (!raw || typeof raw !== 'object') return null;
  const entry = raw as Record<string, unknown>;
  const description = typeof entry.desc === 'string' ? entry.desc : '';
  const structuredBonus =
    typeof entry.attack_bonus === 'number' ? entry.attack_bonus : null;
  const descriptionBonus = description.match(/([+-]\d+)\s+to hit/i);
  const hasDamageDice =
    typeof entry.damage_dice === 'string' ||
    /\(\d+\s*d\s*\d+(?:\s*[+-]\s*\d+)?\)/i.test(description);

  if (structuredBonus === null && !descriptionBonus && !hasDamageDice) return null;

  const structuredDamageType =
    typeof entry.damage_type === 'string' ? entry.damage_type.toLowerCase() : null;
  const descriptionDamageType = description.match(DAMAGE_TYPE_PATTERN)?.[1]?.toLowerCase();

  return {
    attackBonus: structuredBonus ?? Number.parseInt(descriptionBonus?.[1] ?? '0', 10),
    damageType: structuredDamageType ?? descriptionDamageType ?? 'slashing',
  };
}

function strongestAttackDefaults(
  profile: Record<string, unknown> | null | undefined
): AttackDefaults {
  if (!profile) return { attackBonus: 0, damageType: 'slashing' };

  const candidates: unknown[] = [];
  for (const key of ['actions', 'attacks', 'bonus_actions']) {
    const value = profile[key];
    if (Array.isArray(value)) candidates.push(...value);
  }

  const attacks = candidates
    .map(parseAttackDefaults)
    .filter((attack): attack is AttackDefaults => attack !== null);

  return attacks.reduce<AttackDefaults | null>(
    (strongest, attack) =>
      strongest === null || attack.attackBonus > strongest.attackBonus ? attack : strongest,
    null
  ) ?? { attackBonus: 0, damageType: 'slashing' };
}

export function DmEnemyAttackDialog({
  campaignId,
  encounterId,
  attacker,
  combatants,
  open,
  actionSlot = 'action',
  onOpenChange,
}: Props) {
  const [flowKey, setFlowKey] = useState(0);
  const actionLoggedRef = useRef(false);

  const defaults = useMemo(
    () => strongestAttackDefaults(attacker.profile ?? null),
    [attacker.profile]
  );

  const targetOptions = useMemo(
    () =>
      combatants.filter(
        (combatant) =>
          combatant.combatantId !== attacker.combatantId &&
          !combatant.isDefeated &&
          combatant.type !== 'enemy'
      ),
    [attacker.combatantId, combatants]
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
    actionLoggedRef.current = false;
    setFlowKey((key) => key + 1);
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
          <DialogTitle>{attacker.name} attacks</DialogTitle>
          <DialogDescription>
            Enter the attack roll, choose targets, then apply damage to each hit.
          </DialogDescription>
        </DialogHeader>

        <AttackResolutionFlow
          key={flowKey}
          campaignId={campaignId}
          encounterId={encounterId}
          attacker={attacker}
          targetOptions={targetOptions}
          defaultAttackBonus={defaults.attackBonus}
          defaultDamageType={defaults.damageType}
          onCheckComplete={consumeAttackActionOnce}
          onClose={() => {
            resetDialog();
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
