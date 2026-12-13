'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { apiErrorMessage } from '@/lib/api';
import { rollDiceExpression } from '@/lib/dice';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { EncounterCombatant } from '@/components/combat/CombatantCard';
import type { EffectOutcome } from './SaveEffectFlow';

interface Props {
  caster: EncounterCombatant;
  /** Allies (including the caster) that can be healed. */
  targetOptions: EncounterCombatant[];
  selfOnly?: boolean;
  healHint?: string | null;
  submitLabel?: string;
  disabledMessage?: string | null;
  onApply: (args: { targetIds: string[]; healTotal: number }) => Promise<EffectOutcome[]>;
  onDone: () => void;
}

/** Healing: choose who is healed (self by default), enter or roll the amount. */
export function HealEffectFlow({
  caster,
  targetOptions,
  selfOnly = false,
  healHint,
  submitLabel = 'Heal',
  disabledMessage,
  onApply,
  onDone,
}: Props) {
  const [selected, setSelected] = useState<string[]>([caster.combatantId]);
  const [total, setTotal] = useState('');
  const [results, setResults] = useState<EffectOutcome[] | null>(null);

  const targetIds = selfOnly ? [caster.combatantId] : selected;
  const parsedTotal = Number.parseInt(total, 10);
  const valid = targetIds.length > 0 && Number.isInteger(parsedTotal) && parsedTotal >= 0;

  const mutation = useMutation({
    mutationFn: () => onApply({ targetIds, healTotal: parsedTotal }),
    onSuccess: (outcomes) => setResults(outcomes),
  });

  const nameOf = (id: string) =>
    id === caster.combatantId
      ? caster.name
      : targetOptions.find((t) => t.combatantId === id)?.name ?? 'Target';

  if (results) {
    return (
      <div className="space-y-2">
        {results.map((o) => (
          <div key={o.targetId} className="rounded-md border border-emerald-900/60 bg-emerald-950/20 p-3 text-sm">
            <span className="font-semibold">{nameOf(o.targetId)}</span>
            <span className="text-muted-foreground"> regains {o.healed ?? 0} HP</span>
          </div>
        ))}
        <Button variant="outline" className="w-full" onClick={onDone}>
          Close
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {selfOnly ? (
        <p className="text-xs text-muted-foreground">Heals {caster.name} (self only).</p>
      ) : (
        <div>
          <label className="text-xs uppercase tracking-wide text-muted-foreground">Heal who?</label>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {targetOptions.map((t) => (
              <button
                key={t.combatantId}
                type="button"
                onClick={() =>
                  setSelected((cur) =>
                    cur.includes(t.combatantId)
                      ? cur.filter((id) => id !== t.combatantId)
                      : [...cur, t.combatantId]
                  )
                }
                className={`rounded border px-2 py-1 text-xs transition-colors ${
                  selected.includes(t.combatantId)
                    ? 'border-emerald-500 bg-emerald-900/40 text-emerald-200'
                    : 'border-zinc-700 bg-zinc-800 text-zinc-300'
                }`}
              >
                {t.combatantId === caster.combatantId ? `${t.name} (self)` : t.name}
                {t.hpCurrent !== null && t.hpMax !== null && (
                  <span className="ml-1 text-[10px] text-zinc-400">
                    {t.hpCurrent}/{t.hpMax}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}

      <div>
        <label className="text-xs uppercase tracking-wide text-muted-foreground">
          Healing{healHint ? ` (${healHint})` : ''}
        </label>
        <div className="mt-1 flex gap-1">
          <Input
            type="number"
            min={0}
            value={total}
            onChange={(e) => setTotal(e.target.value)}
            placeholder={healHint || 'Total'}
            className="h-9"
          />
          {healHint && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 px-2 text-xs"
              onClick={() => {
                const rolled = rollDiceExpression(healHint);
                if (rolled !== null) setTotal(String(rolled));
              }}
            >
              Roll
            </Button>
          )}
        </div>
      </div>

      {disabledMessage && <p className="text-xs text-destructive">{disabledMessage}</p>}
      {mutation.isError && (
        <p className="text-xs text-destructive">
          {apiErrorMessage(mutation.error, 'Failed to apply healing.')}
        </p>
      )}
      <Button
        className="w-full bg-emerald-700 text-white hover:bg-emerald-600"
        onClick={() => mutation.mutate()}
        disabled={!valid || !!disabledMessage || mutation.isPending}
      >
        {mutation.isPending ? 'Healing…' : submitLabel}
      </Button>
    </div>
  );
}
