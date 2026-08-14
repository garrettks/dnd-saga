'use client';

import { useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Wand2 } from 'lucide-react';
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
  combatant: EncounterCombatant;
  combatants: EncounterCombatant[];
  open: boolean;
  initialActionSlot?: 'action' | 'bonus_action';
  onOpenChange: (open: boolean) => void;
}

export function CastSpellDialog({
  campaignId,
  encounterId,
  combatant,
  combatants,
  open,
  initialActionSlot = 'action',
  onOpenChange,
}: Props) {
  const [slotLevel, setSlotLevel] = useState(0);
  const [actionSlotOverride, setActionSlotOverride] =
    useState<'action' | 'bonus_action' | null>(null);
  const [castStarted, setCastStarted] = useState(false);
  const [flowKey, setFlowKey] = useState(0);
  const slotBurnedRef = useRef(false);

  const characterQuery = useQuery({
    queryKey: queryKeys.characters.detail(campaignId, combatant.characterId ?? ''),
    queryFn: () => characters.get(campaignId, combatant.characterId!),
    enabled: open && !!combatant.characterId,
  });

  const slots = useMemo(
    () => characterQuery.data?.spellSlots ?? {},
    [characterQuery.data?.spellSlots]
  );
  const slotsMax = useMemo(
    () => characterQuery.data?.spellSlotsMax ?? {},
    [characterQuery.data?.spellSlotsMax]
  );
  const slotLevels = useMemo(
    () => {
      const maxLevels = Object.keys(slotsMax).filter(
        (key) => (slotsMax[key] ?? 0) > 0
      );
      const keys = maxLevels.length > 0 ? maxLevels : Object.keys(slots);
      return [...new Set(keys.map((key) => Number.parseInt(key, 10)))]
        .filter((level) => Number.isInteger(level) && level >= 1 && level <= 9)
        .sort((left, right) => left - right);
    },
    [slots, slotsMax]
  );

  const spellAttackBonus = characterQuery.data?.spellcasting?.[0]?.attackBonus ?? 0;
  const actionSlot = actionSlotOverride ?? initialActionSlot;
  const hasSlotAvailable = slotLevel === 0 || (slots[String(slotLevel)] ?? 0) > 0;
  const enemyTargets = combatants.filter(
    (target) => !target.isDefeated && target.type === 'enemy'
  );

  function resetDialog() {
    slotBurnedRef.current = false;
    setSlotLevel(0);
    setActionSlotOverride(null);
    setCastStarted(false);
    setFlowKey((key) => key + 1);
  }

  async function burnSlot() {
    if (slotBurnedRef.current) return;
    await encounters.castSpell(campaignId, encounterId, combatant.combatantId, {
      spellName: 'Spell',
      slotLevel,
      actionSlot,
    });
    slotBurnedRef.current = true;
    setCastStarted(true);
    queryClient.invalidateQueries({
      queryKey: queryKeys.encounters.detail(campaignId, encounterId),
    });
    if (combatant.characterId) {
      queryClient.invalidateQueries({
        queryKey: queryKeys.characters.detail(campaignId, combatant.characterId),
      });
    }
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
          <DialogTitle className="flex items-center gap-2">
            <Wand2 size={20} />
            Cast a Spell
          </DialogTitle>
          <DialogDescription>
            Choose a spell slot, enter your attack roll, then apply damage to each hit.
          </DialogDescription>
        </DialogHeader>

        {characterQuery.isLoading && (
          <p className="text-sm text-muted-foreground">Loading spell slots…</p>
        )}

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="text-xs uppercase tracking-wide text-muted-foreground">
              Slot
            </label>
            <select
              value={slotLevel}
              onChange={(event) => setSlotLevel(Number.parseInt(event.target.value, 10))}
              disabled={castStarted}
              className="mt-1 flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm disabled:opacity-60"
            >
              <option value={0}>Cantrip</option>
              {slotLevels.map((level) => {
                const remaining = slots[String(level)] ?? 0;
                const maximum = slotsMax[String(level)];
                return (
                  <option key={level} value={level} disabled={remaining <= 0}>
                    Level {level} — {remaining}
                    {maximum !== undefined ? `/${maximum}` : ''} left
                </option>
                );
              })}
            </select>
          </div>
          <div>
            <label className="text-xs uppercase tracking-wide text-muted-foreground">
              Casting time
            </label>
            <select
              value={actionSlot}
              onChange={(event) =>
                setActionSlotOverride(event.target.value as 'action' | 'bonus_action')
              }
              disabled={castStarted}
              className="mt-1 flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm disabled:opacity-60"
            >
              <option value="action">Action</option>
              <option value="bonus_action">Bonus action</option>
            </select>
          </div>
        </div>

        <AttackResolutionFlow
          key={flowKey}
          campaignId={campaignId}
          encounterId={encounterId}
          attacker={combatant}
          targetOptions={enemyTargets}
          defaultAttackBonus={spellAttackBonus}
          defaultDamageType="force"
          checkDisabled={!hasSlotAvailable}
          checkDisabledMessage="That spell slot is no longer available."
          beforeCheck={burnSlot}
          onClose={() => {
            resetDialog();
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
