'use client';

import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Wand2 } from 'lucide-react';
import { apiErrorMessage, characters, encounters } from '@/lib/api';
import type { CharacterSpell, CustomActionEffect } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { AttackResolutionFlow } from '@/components/combat/AttackResolutionFlow';
import { SaveEffectFlow } from '@/components/combat/effects/SaveEffectFlow';
import { HealEffectFlow } from '@/components/combat/effects/HealEffectFlow';
import { allyTargets, offensiveTargets } from '@/components/combat/effects/targets';
import {
  castingTimeMatches,
  guessHalfOnSave,
  guessSpellDamage,
  guessSpellEffect,
  guessSpellHealing,
} from '@/components/combat/effects/spellHints';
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

const OTHER_SPELL = '__other__';

type CastPayload = Parameters<typeof encounters.castSpell>[3];

const EFFECT_LABELS: Record<CustomActionEffect, string> = {
  attack: 'Spell attack',
  save: 'Saving throw',
  heal: 'Healing',
  utility: 'No roll',
};

export function CastSpellDialog({
  campaignId,
  encounterId,
  combatant,
  combatants,
  open,
  initialActionSlot = 'action',
  onOpenChange,
}: Props) {
  const [spellKey, setSpellKey] = useState('');
  const [customName, setCustomName] = useState('');
  const [showAllSpells, setShowAllSpells] = useState(false);
  const [slotOverride, setSlotOverride] = useState<number | null>(null);
  const [actionSlotOverride, setActionSlotOverride] =
    useState<'action' | 'bonus_action' | null>(null);
  const [effectOverride, setEffectOverride] = useState<CustomActionEffect | null>(null);
  const [halfOnSaveOverride, setHalfOnSaveOverride] = useState<boolean | null>(null);
  const [castStarted, setCastStarted] = useState(false);
  const [flowKey, setFlowKey] = useState(0);
  const slotBurnedRef = useRef(false);

  const characterQuery = useQuery({
    queryKey: queryKeys.characters.detail(campaignId, combatant.characterId ?? ''),
    queryFn: () => characters.get(campaignId, combatant.characterId!),
    enabled: open && !!combatant.characterId,
  });
  const character = characterQuery.data;

  const actionSlot = actionSlotOverride ?? initialActionSlot;
  const slots = useMemo(() => character?.spellSlots ?? {}, [character?.spellSlots]);
  const slotsMax = useMemo(() => character?.spellSlotsMax ?? {}, [character?.spellSlotsMax]);

  // Known spells, de-duplicated by name (DDB can list a spell under two classes).
  const knownSpells = useMemo(() => {
    const byName = new Map<string, CharacterSpell>();
    for (const spell of character?.spells ?? []) {
      const key = spell.name.toLowerCase();
      if (!byName.has(key)) byName.set(key, spell);
    }
    return [...byName.values()].sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));
  }, [character?.spells]);
  const visibleSpells = showAllSpells
    ? knownSpells
    : knownSpells.filter((s) => castingTimeMatches(s.castingTime, actionSlot));

  const spell = knownSpells.find((s) => s.name.toLowerCase() === spellKey) ?? null;
  const isOther = spellKey === OTHER_SPELL;
  const spellName = isOther ? customName.trim() : spell?.name ?? '';
  const minLevel = spell?.level ?? 0;

  const slotLevels = useMemo(() => {
    const maxLevels = Object.keys(slotsMax).filter((key) => (slotsMax[key] ?? 0) > 0);
    const keys = maxLevels.length > 0 ? maxLevels : Object.keys(slots);
    return [...new Set(keys.map((key) => Number.parseInt(key, 10)))]
      .filter((level) => Number.isInteger(level) && level >= 1 && level <= 9)
      .sort((a, b) => a - b);
  }, [slots, slotsMax]);

  // Default to the lowest slot the spell can use that still has charges.
  const defaultSlot = minLevel === 0
    ? 0
    : slotLevels.find((l) => l >= minLevel && (slots[String(l)] ?? 0) > 0) ?? minLevel;
  const slotLevel = slotOverride !== null && slotOverride >= minLevel ? slotOverride : defaultSlot;
  const hasSlotAvailable = slotLevel === 0 || (slots[String(slotLevel)] ?? 0) > 0;

  const effect = effectOverride ?? (isOther ? 'attack' : guessSpellEffect(spell));
  const halfOnSave = halfOnSaveOverride ?? guessHalfOnSave(spell);
  const spellAttackBonus = character?.spellcasting?.[0]?.attackBonus ?? 0;
  const spellMod = spellAttackBonus - (character?.proficiencyBonus ?? 2);
  const damageGuess = guessSpellDamage(spell);
  const healGuess = guessSpellHealing(spell, spellMod);

  const enemyTargets = offensiveTargets(combatants, combatant);
  const healTargets = allyTargets(combatants, combatant);
  const ready = spellName.length > 0;
  const blockedMessage = !ready
    ? 'Choose a spell first.'
    : !hasSlotAvailable
      ? 'That spell slot is no longer available.'
      : null;

  function resetDialog() {
    slotBurnedRef.current = false;
    setSpellKey('');
    setCustomName('');
    setShowAllSpells(false);
    setSlotOverride(null);
    setActionSlotOverride(null);
    setEffectOverride(null);
    setHalfOnSaveOverride(null);
    setCastStarted(false);
    setFlowKey((key) => key + 1);
  }

  function close() {
    resetDialog();
    onOpenChange(false);
  }

  function afterCast() {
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

  function cast(extra: Partial<CastPayload> = {}) {
    return encounters.castSpell(campaignId, encounterId, combatant.combatantId, {
      spellName,
      slotLevel,
      actionSlot,
      useConcentration: spell?.concentration ?? false,
      ...extra,
    });
  }

  // Attack spells: hits/damage go through the attack flow; the cast itself
  // (slot, action, concentration, log) is recorded once it finishes.
  async function recordAttackCast() {
    if (slotBurnedRef.current) return;
    await cast();
    afterCast();
  }

  const utilityCast = useMutation({
    mutationFn: () => cast(),
    onSuccess: () => {
      afterCast();
      close();
    },
  });

  const setupLocked = castStarted;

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
            {spellName ? `Cast ${spellName}` : 'Cast a Spell'}
          </DialogTitle>
          <DialogDescription>
            Pick the spell and slot, then resolve it at the table.
          </DialogDescription>
        </DialogHeader>

        {characterQuery.isLoading && (
          <p className="text-sm text-muted-foreground">Loading spells…</p>
        )}

        <div className="space-y-2">
          <div>
            <div className="flex items-center justify-between">
              <label className="text-xs uppercase tracking-wide text-muted-foreground">Spell</label>
              <label className="flex items-center gap-1 text-[11px] text-muted-foreground">
                <input
                  type="checkbox"
                  checked={showAllSpells}
                  disabled={setupLocked}
                  onChange={(e) => setShowAllSpells(e.target.checked)}
                />
                Show all casting times
              </label>
            </div>
            <select
              value={spellKey}
              disabled={setupLocked}
              onChange={(e) => {
                setSpellKey(e.target.value);
                setSlotOverride(null);
                setEffectOverride(null);
                setHalfOnSaveOverride(null);
                setFlowKey((k) => k + 1);
              }}
              className="mt-1 flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm disabled:opacity-60"
            >
              <option value="">Choose a spell…</option>
              {visibleSpells.map((s) => (
                <option key={s.name} value={s.name.toLowerCase()}>
                  {s.level === 0 ? 'Cantrip' : `Lvl ${s.level}`} · {s.name}
                  {s.concentration ? ' (C)' : ''}
                </option>
              ))}
              <option value={OTHER_SPELL}>Other spell…</option>
            </select>
            {visibleSpells.length === 0 && knownSpells.length > 0 && !showAllSpells && (
              <p className="mt-1 text-[11px] text-muted-foreground">
                No known spells with a {actionSlot === 'bonus_action' ? 'bonus action' : '1 action'} casting time.
              </p>
            )}
            {isOther && (
              <Input
                className="mt-1.5 h-9"
                placeholder="Spell name"
                value={customName}
                disabled={setupLocked}
                onChange={(e) => setCustomName(e.target.value)}
              />
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-xs uppercase tracking-wide text-muted-foreground">Slot</label>
              <select
                value={slotLevel}
                onChange={(e) => setSlotOverride(Number.parseInt(e.target.value, 10))}
                disabled={setupLocked}
                className="mt-1 flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm disabled:opacity-60"
              >
                {minLevel === 0 && <option value={0}>Cantrip / no slot</option>}
                {slotLevels
                  .filter((level) => level >= minLevel)
                  .map((level) => {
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
                onChange={(e) => setActionSlotOverride(e.target.value as 'action' | 'bonus_action')}
                disabled={setupLocked}
                className="mt-1 flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm disabled:opacity-60"
              >
                <option value="action">Action</option>
                <option value="bonus_action">Bonus action</option>
              </select>
            </div>
          </div>

          {ready && (
            <div>
              <label className="text-xs uppercase tracking-wide text-muted-foreground">Resolve as</label>
              <div className="mt-1 grid grid-cols-4 gap-1">
                {(Object.keys(EFFECT_LABELS) as CustomActionEffect[]).map((key) => (
                  <button
                    key={key}
                    type="button"
                    disabled={setupLocked}
                    onClick={() => {
                      setEffectOverride(key);
                      setFlowKey((k) => k + 1);
                    }}
                    className={`rounded border px-1.5 py-1 text-[11px] transition-colors disabled:opacity-60 ${
                      effect === key
                        ? 'border-violet-500 bg-violet-900/40 text-violet-200'
                        : 'border-zinc-700 bg-zinc-800 text-zinc-300'
                    }`}
                  >
                    {EFFECT_LABELS[key]}
                  </button>
                ))}
              </div>
              {spell?.concentration && (
                <p className="mt-1 text-[11px] text-amber-300">
                  Concentration — casting this ends any spell {combatant.name} is concentrating on.
                </p>
              )}
            </div>
          )}
        </div>

        {ready && effect === 'attack' && (
          <AttackResolutionFlow
            key={`attack-${flowKey}`}
            campaignId={campaignId}
            encounterId={encounterId}
            attacker={combatant}
            targetOptions={enemyTargets}
            defaultAttackBonus={spellAttackBonus}
            defaultDamageType={damageGuess.damageType ?? 'force'}
            damageHint={damageGuess.dice}
            checkDisabled={!hasSlotAvailable}
            checkDisabledMessage="That spell slot is no longer available."
            onCheckComplete={() => {
              void recordAttackCast();
            }}
            onClose={close}
          />
        )}

        {ready && effect === 'save' && (
          <>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={halfOnSave}
                disabled={setupLocked}
                onChange={(e) => setHalfOnSaveOverride(e.target.checked)}
              />
              Half damage on a successful save
            </label>
            <SaveEffectFlow
              key={`save-${flowKey}`}
              targetOptions={enemyTargets}
              saveDc={character?.spellcasting?.[0]?.saveDc ?? null}
              damageHint={damageGuess.dice}
              defaultDamageType={damageGuess.damageType}
              halfOnSave={halfOnSave}
              submitLabel={`Cast ${spellName}`}
              disabledMessage={castStarted ? null : blockedMessage}
              onApply={async ({ targets, damageTotal, damageType }) => {
                const result = await cast({
                  targetIds: targets.map((t) => t.targetId),
                  manualDamage: {
                    total: damageTotal,
                    damageType,
                    savedTargetIds: targets.filter((t) => t.saved).map((t) => t.targetId),
                    halfOnSave,
                  },
                });
                afterCast();
                return result.outcomes;
              }}
              onDone={close}
            />
          </>
        )}

        {ready && effect === 'heal' && (
          <HealEffectFlow
            key={`heal-${flowKey}`}
            caster={combatant}
            targetOptions={healTargets}
            healHint={healGuess}
            submitLabel={`Cast ${spellName}`}
            disabledMessage={castStarted ? null : blockedMessage}
            onApply={async ({ targetIds, healTotal }) => {
              const result = await cast({ targetIds, manualHeal: { total: healTotal } });
              afterCast();
              return result.outcomes;
            }}
            onDone={close}
          />
        )}

        {ready && effect === 'utility' && (
          <div className="space-y-2">
            {spell?.description && (
              <p className="max-h-32 overflow-y-auto rounded-md border border-zinc-800 bg-zinc-900/40 p-2 text-xs text-muted-foreground whitespace-pre-wrap">
                {spell.description}
              </p>
            )}
            {utilityCast.isError && (
              <p className="text-xs text-destructive">
                {apiErrorMessage(utilityCast.error, 'Failed to cast spell.')}
              </p>
            )}
            {blockedMessage && <p className="text-xs text-destructive">{blockedMessage}</p>}
            <Button
              className="w-full"
              onClick={() => utilityCast.mutate()}
              disabled={!!blockedMessage || utilityCast.isPending}
            >
              {utilityCast.isPending ? 'Casting…' : `Cast ${spellName}`}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
