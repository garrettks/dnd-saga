'use client';

import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { apiErrorMessage, characters, encounters } from '@/lib/api';
import type { CustomAction } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { AttackResolutionFlow } from '@/components/combat/AttackResolutionFlow';
import { SaveEffectFlow } from '@/components/combat/effects/SaveEffectFlow';
import { HealEffectFlow } from '@/components/combat/effects/HealEffectFlow';
import { allyTargets, offensiveTargets } from '@/components/combat/effects/targets';
import type { EncounterCombatant } from '@/components/combat/CombatantCard';

interface Props {
  campaignId: string;
  encounterId: string;
  combatant: EncounterCombatant;
  combatants: EncounterCombatant[];
  action: CustomAction | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function describeCustomAction(action: CustomAction): string {
  const parts: string[] = [];
  if (action.spellName) {
    parts.push(action.spellLevel ? `Lvl ${action.spellLevel} spell` : 'Cantrip');
  }
  switch (action.effect) {
    case 'attack':
      parts.push(
        `${action.attackBonus != null ? `${action.attackBonus >= 0 ? '+' : ''}${action.attackBonus} to hit` : 'Attack'}` +
          (action.damage ? ` · ${action.damage}${action.damageType ? ` ${action.damageType}` : ''}` : '')
      );
      break;
    case 'save':
      parts.push(
        `${action.saveDc ? `DC ${action.saveDc} ` : ''}${(action.saveAbility ?? '').toUpperCase()} save` +
          (action.damage ? ` · ${action.damage}${action.damageType ? ` ${action.damageType}` : ''}` : '')
      );
      break;
    case 'heal':
      parts.push(`Heal ${action.healing ?? ''}${action.selfOnly ? ' (self)' : ''}`.trim());
      break;
    case 'utility':
      break;
  }
  return parts.join(' · ');
}

export function UseCustomActionDialog({
  campaignId,
  encounterId,
  combatant,
  combatants,
  action: selectedAction,
  open,
  onOpenChange,
}: Props) {
  const [slotOverride, setSlotOverride] = useState<number | null>(null);
  const [flowKey, setFlowKey] = useState(0);
  const [spent, setSpent] = useState(false);
  const [spendError, setSpendError] = useState<string | null>(null);
  const spendingRef = useRef(false);

  const characterQuery = useQuery({
    queryKey: queryKeys.characters.detail(campaignId, combatant.characterId ?? ''),
    queryFn: () => characters.get(campaignId, combatant.characterId!),
    enabled: open && !!combatant.characterId,
  });
  const slots = useMemo(
    () => characterQuery.data?.spellSlots ?? {},
    [characterQuery.data?.spellSlots]
  );
  // Prefer the freshest server copy so uses remaining stay accurate.
  const action =
    characterQuery.data?.customActions?.find((a) => a.id === selectedAction?.id) ??
    selectedAction;

  const spellLevel = action?.spellName ? action.spellLevel ?? 0 : 0;
  const slotLevels = useMemo(
    () =>
      Object.keys(slots)
        .map((k) => Number.parseInt(k, 10))
        .filter((l) => Number.isInteger(l) && l >= Math.max(1, spellLevel) && l <= 9)
        .sort((a, b) => a - b),
    [slots, spellLevel]
  );
  const defaultSlot =
    spellLevel === 0 ? 0 : slotLevels.find((l) => (slots[String(l)] ?? 0) > 0) ?? spellLevel;
  const slotLevel = spellLevel === 0 ? 0 : slotOverride ?? defaultSlot;
  const slotAvailable = spellLevel === 0 || (slots[String(slotLevel)] ?? 0) > 0;
  const usesLeft = action?.usesMax != null ? action.usesRemaining ?? 0 : null;

  const blockedMessage = !action
    ? null
    : usesLeft === 0
      ? `No uses of ${action.name} remaining.`
      : !slotAvailable
        ? `No level ${slotLevel} spell slots remaining.`
        : null;

  function reset() {
    setSlotOverride(null);
    setFlowKey((k) => k + 1);
    setSpent(false);
    setSpendError(null);
    spendingRef.current = false;
  }

  function close() {
    reset();
    onOpenChange(false);
  }

  function refresh() {
    queryClient.invalidateQueries({ queryKey: queryKeys.encounters.detail(campaignId, encounterId) });
    if (combatant.characterId) {
      queryClient.invalidateQueries({
        queryKey: queryKeys.characters.detail(campaignId, combatant.characterId),
      });
    }
  }

  async function spend(data: Parameters<typeof encounters.useCustomAction>[4] = {}) {
    if (!action) throw new Error('No action selected');
    const result = await encounters.useCustomAction(
      campaignId,
      encounterId,
      combatant.combatantId,
      action.id,
      { ...data, ...(spellLevel > 0 ? { slotLevel } : {}) }
    );
    setSpent(true);
    refresh();
    return result;
  }

  // Attack actions apply damage hit-by-hit; resources are spent once, after
  // the first attack resolves (repeat strikes don't spend again).
  async function spendAfterAttack() {
    if (spendingRef.current) return;
    spendingRef.current = true;
    try {
      await spend();
    } catch (err) {
      setSpendError(apiErrorMessage(err, 'Failed to record the action.'));
    }
  }

  const utilityUse = useMutation({
    mutationFn: () => spend(),
    onSuccess: close,
  });

  if (!action) return null;
  const slotWord = action.actionSlot === 'bonus_action' ? 'Bonus action' : 'Action';

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-h-[85dvh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles size={18} className="text-sky-300" />
            {action.name}
          </DialogTitle>
          <DialogDescription>
            {slotWord}
            {describeCustomAction(action) ? ` · ${describeCustomAction(action)}` : ''}
            {usesLeft !== null ? ` · ${usesLeft}/${action.usesMax} uses` : ''}
          </DialogDescription>
        </DialogHeader>

        {action.description && (
          <p className="max-h-32 overflow-y-auto rounded-md border border-zinc-800 bg-zinc-900/40 p-2 text-xs text-muted-foreground whitespace-pre-wrap">
            {action.description}
          </p>
        )}

        {spellLevel > 0 && (
          <div>
            <label className="text-xs uppercase tracking-wide text-muted-foreground">
              {action.spellName} slot
            </label>
            <select
              value={slotLevel}
              disabled={spent}
              onChange={(e) => setSlotOverride(Number.parseInt(e.target.value, 10))}
              className="mt-1 flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm disabled:opacity-60"
            >
              {slotLevels.length === 0 && <option value={spellLevel}>Level {spellLevel}</option>}
              {slotLevels.map((level) => {
                const remaining = slots[String(level)] ?? 0;
                return (
                  <option key={level} value={level} disabled={remaining <= 0}>
                    Level {level} — {remaining} left
                  </option>
                );
              })}
            </select>
          </div>
        )}

        {action.effect === 'attack' && (
          <>
            <AttackResolutionFlow
              key={`attack-${flowKey}`}
              campaignId={campaignId}
              encounterId={encounterId}
              attacker={combatant}
              targetOptions={offensiveTargets(combatants, combatant)}
              defaultAttackBonus={action.attackBonus ?? 0}
              defaultDamageType={action.damageType ?? 'slashing'}
              damageHint={action.damage}
              checkDisabled={!spent && !!blockedMessage}
              checkDisabledMessage={blockedMessage ?? undefined}
              onCheckComplete={() => {
                void spendAfterAttack();
              }}
              onClose={close}
              onRepeat={() => setFlowKey((k) => k + 1)}
              repeatLabel="Attack again"
            />
            {spendError && <p className="text-xs text-destructive">{spendError}</p>}
          </>
        )}

        {action.effect === 'save' && (
          <SaveEffectFlow
            key={`save-${flowKey}`}
            targetOptions={offensiveTargets(combatants, combatant)}
            saveAbility={action.saveAbility}
            saveDc={action.saveDc}
            damageHint={action.damage}
            defaultDamageType={action.damageType}
            halfOnSave={action.halfOnSave}
            submitLabel={`Use ${action.name}`}
            disabledMessage={blockedMessage}
            onApply={async ({ targets, damageTotal, damageType }) =>
              (await spend({ targets, damageTotal, damageType })).outcomes
            }
            onDone={close}
          />
        )}

        {action.effect === 'heal' && (
          <HealEffectFlow
            key={`heal-${flowKey}`}
            caster={combatant}
            targetOptions={allyTargets(combatants, combatant)}
            selfOnly={action.selfOnly}
            healHint={action.healing}
            submitLabel={`Use ${action.name}`}
            disabledMessage={blockedMessage}
            onApply={async ({ targetIds, healTotal }) =>
              (await spend({ targets: targetIds.map((targetId) => ({ targetId })), healTotal })).outcomes
            }
            onDone={close}
          />
        )}

        {action.effect === 'utility' && (
          <div className="space-y-2">
            {blockedMessage && <p className="text-xs text-destructive">{blockedMessage}</p>}
            {utilityUse.isError && (
              <p className="text-xs text-destructive">
                {apiErrorMessage(utilityUse.error, 'Failed to use action.')}
              </p>
            )}
            <Button
              className="w-full"
              onClick={() => utilityUse.mutate()}
              disabled={!!blockedMessage || utilityUse.isPending}
            >
              {utilityUse.isPending ? 'Using…' : `Use ${action.name}`}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
