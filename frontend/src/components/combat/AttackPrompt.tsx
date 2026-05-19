'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import type { AttackRequest, AttackResult } from '@/lib/api';
import { useDndStore } from '@/store';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import type { DicePrompt } from '@/store';
import type { EncounterCombatant } from './CombatantCard';

interface AttackPromptProps {
  prompt: DicePrompt;
  campaignId: string;
  combatants: EncounterCombatant[];
}

type Advantage = 'none' | 'advantage' | 'disadvantage';

// Parse dice string "NdX+B" → { count, sides, bonus }
function parseDice(dice: string): { count: number; sides: number; bonus: number } {
  const match = dice.match(/^(\d+)d(\d+)([+-]\d+)?$/i);
  if (!match) return { count: 1, sides: 6, bonus: 0 };
  return {
    count: parseInt(match[1], 10),
    sides: parseInt(match[2], 10),
    bonus: match[3] ? parseInt(match[3], 10) : 0,
  };
}

function parseAttackBonus(dice: string): number {
  const match = dice.match(/1d20([+-]\d+)/);
  return match ? parseInt(match[1], 10) : 0;
}

export function AttackPrompt({ prompt, campaignId, combatants }: AttackPromptProps) {
  const { setDicePrompt } = useDndStore();

  const encounterId = prompt.encounterId ?? '';
  const attackerId = prompt.combatantId ?? '';

  // Attack bonus from dice field (e.g. "1d20+5")
  const attackBonus = parseAttackBonus(prompt.dice);

  // Determine damage dice from meta or default
  const damageDiceStr = (prompt.meta?.damageDice as string) ?? '1d8';
  const { count: diceCount, sides: diceSides, bonus: damageBonus } = parseDice(damageDiceStr);

  // Multi-attack meta
  const totalAttacks = typeof prompt.meta?.totalAttacks === 'number' ? prompt.meta.totalAttacks : 1;
  const [attackIndex, setAttackIndex] = useState(0);

  // Form state
  const [targetId, setTargetId] = useState<string>(prompt.targetId ?? '');
  const [advantage, setAdvantage] = useState<Advantage>(prompt.advantage ?? 'none');
  const [d20Roll, setD20Roll] = useState('');
  const [d20Roll2, setD20Roll2] = useState('');
  const [damageRolls, setDamageRolls] = useState<string[]>(
    Array(diceCount).fill('')
  );
  const [result, setResult] = useState<AttackResult | null>(null);

  // Valid targets: exclude self, exclude defeated
  const validTargets = combatants.filter(
    (c) => c.combatantId !== attackerId && !c.isDefeated
  );

  const mutation = useMutation({
    mutationFn: (data: AttackRequest) =>
      encounters.attack(campaignId, encounterId, data),
    onSuccess: (data) => {
      setResult(data);
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
    },
  });

  function handleAttack(e: React.FormEvent) {
    e.preventDefault();
    const d20 = parseInt(d20Roll, 10);
    if (isNaN(d20) || !targetId) return;

    const parsedDamage = damageRolls.map((r) => parseInt(r, 10));
    if (parsedDamage.some(isNaN)) return;

    const payload: AttackRequest = {
      attackerId,
      targetId,
      d20FaceValue: d20,
      damageDice: parsedDamage,
      damageBonus: damageBonus !== 0 ? damageBonus : undefined,
      attackBonus: attackBonus !== 0 ? attackBonus : undefined,
      advantage,
    };

    if (advantage !== 'none') {
      const d20b = parseInt(d20Roll2, 10);
      if (!isNaN(d20b)) payload.d20FaceValue2 = d20b;
    }

    mutation.mutate(payload);
  }

  function handleNextAttack() {
    if (attackIndex + 1 < totalAttacks) {
      setAttackIndex((i) => i + 1);
      setResult(null);
      setD20Roll('');
      setD20Roll2('');
      setDamageRolls(Array(diceCount).fill(''));
    } else {
      setDicePrompt(null);
    }
  }

  // Result view
  if (result) {
    return (
      <div className="space-y-4">
        {totalAttacks > 1 && (
          <p className="text-xs text-muted-foreground text-center">
            Attack {attackIndex + 1} of {totalAttacks}
          </p>
        )}

        <div
          className={`rounded-xl border p-4 text-center space-y-1 ${
            result.critical
              ? 'border-yellow-500 bg-yellow-950/30'
              : result.hit
              ? 'border-green-600 bg-green-950/30'
              : 'border-zinc-600 bg-zinc-900/50'
          }`}
        >
          {result.critical && (
            <p className="text-yellow-400 font-bold text-lg">Critical Hit!</p>
          )}
          {!result.critical && result.hit && (
            <p className="text-green-400 font-bold text-lg">Hit!</p>
          )}
          {!result.hit && (
            <p className="text-zinc-400 font-bold text-lg">Miss</p>
          )}

          <p className="text-xs text-muted-foreground">
            d20 roll: {result.d20} → total {result.attackTotal}
            {result.targetAc !== null && ` vs AC ${result.targetAc}`}
          </p>
          {result.inspirationUsed && (
            <p className="text-xs text-amber-300">
              Inspiration auto-used{result.inspirationD20 ? ` (rolled ${result.inspirationD20})` : ''}.
            </p>
          )}

          {result.hit && result.finalDamage !== undefined && (
            <p className="text-sm text-foreground font-medium">
              {result.finalDamage} {result.damageType ?? ''} damage dealt
            </p>
          )}
        </div>

        <div className="flex gap-2">
          {attackIndex + 1 < totalAttacks ? (
            <>
              <Button
                className="flex-1"
                onClick={handleNextAttack}
              >
                Next Attack ({attackIndex + 2}/{totalAttacks})
              </Button>
              <Button
                variant="outline"
                className="flex-1"
                onClick={() => setDicePrompt(null)}
              >
                Skip Remaining
              </Button>
            </>
          ) : (
            <Button className="w-full" onClick={() => setDicePrompt(null)}>
              Done
            </Button>
          )}
        </div>
      </div>
    );
  }

  // Input form
  return (
    <form onSubmit={handleAttack} className="space-y-4">
      {totalAttacks > 1 && (
        <p className="text-xs text-center text-muted-foreground">
          Attack {attackIndex + 1} of {totalAttacks}
        </p>
      )}

      {attackBonus !== 0 && (
        <div className="text-xs text-muted-foreground text-center">
          Attack bonus:{' '}
          <span className="font-semibold text-sky-400">
            {attackBonus > 0 ? '+' : ''}{attackBonus}
          </span>
        </div>
      )}
      {prompt.meta?.inspirationAvailable === true && (
        <p className="text-xs text-amber-300/90 text-center">
          Inspiration will be auto-used for best-of-two when you submit.
        </p>
      )}

      {/* Target selector */}
      <div className="space-y-1">
        <label className="text-sm font-medium text-foreground">Target</label>
        <select
          value={targetId}
          onChange={(e) => setTargetId(e.target.value)}
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          required
        >
          <option value="" disabled>Select target…</option>
          {validTargets.map((c) => (
            <option key={c.combatantId} value={c.combatantId}>
              {c.name}
              {c.acVisible && c.ac !== null ? ` (AC ${c.ac})` : ''}
            </option>
          ))}
        </select>
      </div>

      {/* Advantage toggle */}
      <div className="space-y-1">
        <label className="text-sm font-medium text-foreground">Roll Type</label>
        <div className="flex gap-1">
          {(['none', 'advantage', 'disadvantage'] as Advantage[]).map((adv) => (
            <button
              key={adv}
              type="button"
              onClick={() => setAdvantage(adv)}
              className={`flex-1 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                advantage === adv
                  ? adv === 'advantage'
                    ? 'bg-green-800 border-green-600 text-green-300'
                    : adv === 'disadvantage'
                    ? 'bg-red-900 border-red-700 text-red-300'
                    : 'bg-zinc-700 border-zinc-500 text-foreground'
                  : 'bg-zinc-900 border-zinc-700 text-muted-foreground hover:border-zinc-500'
              }`}
            >
              {adv === 'none' ? 'Normal' : adv === 'advantage' ? 'Adv.' : 'Disadv.'}
            </button>
          ))}
        </div>
      </div>

      {/* d20 input(s) */}
      <div className="space-y-1">
        <label className="text-sm font-medium text-foreground">
          {advantage !== 'none' ? 'd20 Rolls (both)' : 'd20 Roll'}
        </label>
        <div className="flex gap-2">
          <Input
            type="number"
            min={1}
            max={20}
            placeholder="d20"
            value={d20Roll}
            onChange={(e) => setD20Roll(e.target.value)}
            className="text-center font-bold"
            required
          />
          {advantage !== 'none' && (
            <Input
              type="number"
              min={1}
              max={20}
              placeholder="d20"
              value={d20Roll2}
              onChange={(e) => setD20Roll2(e.target.value)}
              className="text-center font-bold"
            />
          )}
        </div>
      </div>

      {/* Damage dice inputs */}
      <div className="space-y-1">
        <label className="text-sm font-medium text-foreground">
          Damage ({damageDiceStr})
        </label>
        <div className="flex gap-2 flex-wrap">
          {damageRolls.map((roll, idx) => (
            <div key={idx} className="flex-1 min-w-[60px]">
              <Input
                type="number"
                min={1}
                max={diceSides}
                placeholder={`d${diceSides}`}
                value={roll}
                onChange={(e) => {
                  const next = [...damageRolls];
                  next[idx] = e.target.value;
                  setDamageRolls(next);
                }}
                className="text-center"
                required
              />
            </div>
          ))}
        </div>
        {damageBonus !== 0 && (
          <p className="text-xs text-muted-foreground">
            +{damageBonus} damage bonus applied automatically
          </p>
        )}
      </div>

      {mutation.isError && (
        <p className="text-xs text-red-400">Attack failed. Try again.</p>
      )}

      <Button type="submit" className="w-full" disabled={mutation.isPending}>
        {mutation.isPending ? 'Rolling…' : 'Roll Attack'}
      </Button>
    </form>
  );
}
