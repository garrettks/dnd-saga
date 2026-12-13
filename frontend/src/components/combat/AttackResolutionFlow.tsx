'use client';

import { useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { apiErrorMessage, encounters } from '@/lib/api';
import type { AttackResult } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DieIcon } from '@/components/ui/DieIcon';
import type { EncounterCombatant } from '@/components/combat/CombatantCard';

export const DAMAGE_TYPES = [
  'acid', 'bludgeoning', 'cold', 'fire', 'force', 'lightning', 'necrotic',
  'piercing', 'poison', 'psychic', 'radiant', 'slashing', 'thunder',
] as const;

type Phase = 'roll' | 'targets' | 'damage' | 'resolved';
type Advantage = 'none' | 'advantage' | 'disadvantage';

interface TargetResolution {
  target: EncounterCombatant;
  check: AttackResult;
  damage?: AttackResult;
}

interface Props {
  campaignId: string;
  encounterId: string;
  attacker: EncounterCombatant;
  targetOptions: EncounterCombatant[];
  defaultAttackBonus: number;
  defaultDamageType?: string;
  /** Damage roll shown as a hint in the damage step, e.g. "1d8+3". */
  damageHint?: string | null;
  checkDisabled?: boolean;
  checkDisabledMessage?: string;
  /** Fired once the attack is fully finished (damage applied, or Finish Attack on all misses). */
  onCheckComplete?: () => void;
  onClose: () => void;
  onRepeat?: () => void;
  repeatLabel?: string;
}

function parseD20(value: string): number | null {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 20 ? parsed : null;
}

export function AttackResolutionFlow({
  campaignId,
  encounterId,
  attacker,
  targetOptions,
  defaultAttackBonus,
  defaultDamageType = 'slashing',
  damageHint,
  checkDisabled = false,
  checkDisabledMessage,
  onCheckComplete,
  onClose,
  onRepeat,
  repeatLabel = 'Strike again',
}: Props) {
  const [phase, setPhase] = useState<Phase>('roll');
  const [attackBonusOverride, setAttackBonusOverride] = useState<string | null>(null);
  const [advantage, setAdvantage] = useState<Advantage>('none');
  const [d20A, setD20A] = useState('');
  const [d20B, setD20B] = useState('');
  const [targetIds, setTargetIds] = useState<string[]>([]);
  const [damageType, setDamageType] = useState(defaultDamageType);
  const [damageTotals, setDamageTotals] = useState<Record<string, string>>({});
  const [resolutions, setResolutions] = useState<TargetResolution[]>([]);

  const attackBonus = attackBonusOverride ?? String(defaultAttackBonus);
  const needSecondD20 = advantage !== 'none';
  const firstD20 = parseD20(d20A);
  const secondD20 = needSecondD20 ? parseD20(d20B) : null;
  const d20Valid = firstD20 !== null && (!needSecondD20 || secondD20 !== null);

  const selectedTargets = useMemo(
    () => targetIds
      .map((id) => targetOptions.find((target) => target.combatantId === id))
      .filter((target): target is EncounterCombatant => target !== undefined),
    [targetIds, targetOptions]
  );

  const hitResolutions = resolutions.filter(({ check }) => check.hit);
  const allDamageValid =
    hitResolutions.length > 0 &&
    hitResolutions.every(({ target }) => {
      const value = damageTotals[target.combatantId];
      return value !== undefined && value !== '' && Number.parseInt(value, 10) >= 0;
    });

  function attackPayload(targetId: string) {
    const primary = parseD20(d20A);
    const secondary = needSecondD20 ? parseD20(d20B) : null;
    if (primary === null || (needSecondD20 && secondary === null)) {
      throw new Error('d20 must be between 1 and 20');
    }
    return {
      attackerId: attacker.combatantId,
      targetId,
      d20FaceValue: primary,
      d20FaceValue2: secondary ?? undefined,
      attackBonus: Number.parseInt(attackBonus, 10) || 0,
      advantage,
    };
  }

  const checkMutation = useMutation({
    mutationFn: async () =>
      Promise.all(
        selectedTargets.map(async (target) => ({
          target,
          check: await encounters.attack(campaignId, encounterId, {
            ...attackPayload(target.combatantId),
            damageDice: [],
          }),
        }))
      ),
    onSuccess: (results) => {
      setResolutions(results);
      setDamageTotals(
        Object.fromEntries(
          results.filter(({ check }) => check.hit).map(({ target }) => [target.combatantId, ''])
        )
      );
      setPhase('damage');
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
    },
  });

  const damageMutation = useMutation({
    mutationFn: () =>
      Promise.all(
        hitResolutions.map(async ({ target, check }) => ({
          target,
          check,
          damage: await encounters.attack(campaignId, encounterId, {
            ...attackPayload(target.combatantId),
            damageTotal: Number.parseInt(damageTotals[target.combatantId], 10),
            damageType,
            skipFeatureBonuses: true,
          }),
        }))
      ),
    onSuccess: (results) => {
      const damageByTarget = new Map(
        results.map(({ target, damage }) => [target.combatantId, damage])
      );
      setResolutions((current) =>
        current.map((resolution) => ({
          ...resolution,
          damage: damageByTarget.get(resolution.target.combatantId),
        }))
      );
      setPhase('resolved');
      onCheckComplete?.();
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
    },
  });

  function toggleTarget(targetId: string) {
    setTargetIds((current) =>
      current.includes(targetId)
        ? current.filter((id) => id !== targetId)
        : [...current, targetId]
    );
  }

  return (
    <div className="space-y-3">
      {phase === 'roll' && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-xs uppercase tracking-wide text-muted-foreground">
                Attack bonus
              </label>
              <Input
                type="number"
                value={attackBonus}
                onChange={(event) => setAttackBonusOverride(event.target.value)}
                className="mt-1 h-9 text-sm"
              />
            </div>
            <div>
              <label className="text-xs uppercase tracking-wide text-muted-foreground">
                Advantage
              </label>
              <select
                value={advantage}
                onChange={(event) => setAdvantage(event.target.value as Advantage)}
                className="mt-1 flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                <option value="none">Normal</option>
                <option value="advantage">Advantage</option>
                <option value="disadvantage">Disadvantage</option>
              </select>
            </div>
          </div>

          <div className="rounded-md border border-zinc-800 bg-zinc-900/40 p-3">
            <div className="flex items-center gap-3">
              <DieIcon dice="1d20" size={48} />
              <div className="flex-1">
                <p className="text-xs text-muted-foreground">Enter your d20 roll</p>
                <div className="mt-1 grid grid-cols-2 gap-2">
                  <Input
                    type="number"
                    min={1}
                    max={20}
                    value={d20A}
                    onChange={(event) => setD20A(event.target.value)}
                    placeholder="d20"
                    className="h-8"
                  />
                  {needSecondD20 && (
                    <Input
                      type="number"
                      min={1}
                      max={20}
                      value={d20B}
                      onChange={(event) => setD20B(event.target.value)}
                      placeholder="d20 (2nd)"
                      className="h-8"
                    />
                  )}
                </div>
              </div>
            </div>
          </div>

          {!d20Valid && (d20A || d20B) && (
            <p className="text-xs text-destructive">d20 must be between 1 and 20.</p>
          )}
          <Button className="w-full" onClick={() => setPhase('targets')} disabled={!d20Valid}>
            Choose Targets
          </Button>
        </>
      )}

      {phase === 'targets' && (
        <>
          <div className="rounded-md border border-zinc-800 bg-zinc-900/40 p-3">
            <p className="text-xs text-muted-foreground">
              Roll {needSecondD20 ? `${d20A} / ${d20B}` : d20A}
              {' · '}
              {Number.parseInt(attackBonus, 10) >= 0 ? '+' : ''}
              {Number.parseInt(attackBonus, 10) || 0} attack bonus
            </p>
          </div>
          <div>
            <label className="text-xs uppercase tracking-wide text-muted-foreground">
              Targets
            </label>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {targetOptions.map((target) => (
                <button
                  key={target.combatantId}
                  type="button"
                  onClick={() => toggleTarget(target.combatantId)}
                  className={`rounded border px-2 py-1 text-xs transition-colors ${
                    targetIds.includes(target.combatantId)
                      ? 'border-amber-500 bg-amber-900/40 text-amber-200'
                      : 'border-zinc-700 bg-zinc-800 text-zinc-300'
                  }`}
                >
                  {target.name}
                </button>
              ))}
              {targetOptions.length === 0 && (
                <p className="text-xs text-muted-foreground">No available targets.</p>
              )}
            </div>
          </div>
          {checkDisabledMessage && checkDisabled && (
            <p className="text-xs text-destructive">{checkDisabledMessage}</p>
          )}
          {checkMutation.isError && (
            <p className="text-xs text-destructive">
              {apiErrorMessage(checkMutation.error, 'Failed to check attack results.')}
            </p>
          )}
          <div className="grid grid-cols-2 gap-2">
            <Button variant="outline" onClick={() => setPhase('roll')}>
              Back
            </Button>
            <Button
              onClick={() => checkMutation.mutate()}
              disabled={targetIds.length === 0 || checkDisabled || checkMutation.isPending}
            >
              {checkMutation.isPending ? 'Checking…' : 'Check Hits'}
            </Button>
          </div>
        </>
      )}

      {phase === 'damage' && (
        <>
          <div className="space-y-2">
            {resolutions.map(({ target, check }) => (
              <div
                key={target.combatantId}
                className={`rounded-md border p-3 ${
                  check.hit
                    ? 'border-emerald-800/60 bg-emerald-950/20'
                    : 'border-zinc-700 bg-zinc-900'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold">
                      {target.name}: {check.critical ? 'Critical hit' : check.hit ? 'Hit' : 'Miss'}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      d20 {check.d20} · total {check.attackTotal} vs AC {check.targetAc ?? '—'}
                    </p>
                  </div>
                  {check.hit && (
                    <Input
                      type="number"
                      min={0}
                      value={damageTotals[target.combatantId] ?? ''}
                      onChange={(event) =>
                        setDamageTotals((current) => ({
                          ...current,
                          [target.combatantId]: event.target.value,
                        }))
                      }
                      placeholder={damageHint || 'Damage'}
                      aria-label={`Damage to ${target.name}`}
                      className="h-8 w-24"
                    />
                  )}
                </div>
              </div>
            ))}
          </div>

          {hitResolutions.length > 0 && damageHint && (
            <p className="text-xs text-muted-foreground">
              Roll {damageHint} for each hit{resolutions.some(({ check }) => check.critical) ? ' (double the dice on a crit)' : ''}.
            </p>
          )}

          {hitResolutions.length > 0 && (
            <div>
              <label className="text-xs uppercase tracking-wide text-muted-foreground">
                Damage type
              </label>
              <select
                value={damageType}
                onChange={(event) => setDamageType(event.target.value)}
                className="mt-1 flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                {DAMAGE_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {type.charAt(0).toUpperCase() + type.slice(1)}
                  </option>
                ))}
              </select>
            </div>
          )}

          {damageMutation.isError && (
            <p className="text-xs text-destructive">
              {apiErrorMessage(damageMutation.error, 'Failed to apply damage.')}
            </p>
          )}
          <Button
            className="w-full"
            onClick={() => {
              if (hitResolutions.length === 0) {
                setPhase('resolved');
                onCheckComplete?.();
              } else {
                damageMutation.mutate();
              }
            }}
            disabled={
              damageMutation.isPending || (hitResolutions.length > 0 && !allDamageValid)
            }
          >
            {damageMutation.isPending
              ? 'Applying…'
              : hitResolutions.length > 0
                ? 'Apply Damage'
                : 'Finish Attack'}
          </Button>
        </>
      )}

      {phase === 'resolved' && (
        <>
          <div className="space-y-2">
            {resolutions.map(({ target, check, damage }) => (
              <div key={target.combatantId} className="rounded-md border border-zinc-700 bg-zinc-900 p-3">
                <p className="text-sm font-semibold">
                  {target.name}: {check.critical ? 'Critical hit' : check.hit ? 'Hit' : 'Miss'}
                </p>
                {check.hit && damage && (
                  <p className="text-xs text-muted-foreground">
                    {damage.rawDamage !== undefined &&
                    damage.finalDamage !== undefined &&
                    damage.rawDamage !== damage.finalDamage
                      ? `${damage.rawDamage} → ${damage.finalDamage} applied`
                      : `${damage.finalDamage ?? damage.rawDamage} applied`}
                    {target.type !== 'enemy' && damage.hpCurrent !== undefined
                      ? ` · HP ${damage.hpCurrent}`
                      : ''}
                  </p>
                )}
              </div>
            ))}
          </div>
          <div className={`grid gap-2 ${onRepeat ? 'grid-cols-2' : 'grid-cols-1'}`}>
            <Button variant="outline" onClick={onClose}>
              Close
            </Button>
            {onRepeat && (
              <Button variant="outline" onClick={onRepeat}>
                {repeatLabel}
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
