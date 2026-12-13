'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { apiErrorMessage } from '@/lib/api';
import { rollDiceExpression } from '@/lib/dice';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DAMAGE_TYPES } from '@/components/combat/AttackResolutionFlow';
import type { EncounterCombatant } from '@/components/combat/CombatantCard';

export interface EffectOutcome {
  targetId: string;
  damage?: number;
  healed?: number;
  saved?: boolean;
}

interface Props {
  targetOptions: EncounterCombatant[];
  saveAbility?: string | null;
  saveDc?: number | null;
  damageHint?: string | null;
  defaultDamageType?: string | null;
  halfOnSave: boolean;
  submitLabel?: string;
  disabledMessage?: string | null;
  onApply: (args: {
    targets: Array<{ targetId: string; saved: boolean }>;
    damageTotal: number;
    damageType: string;
  }) => Promise<EffectOutcome[]>;
  onDone: () => void;
}

/** Saving-throw damage: pick targets, mark who saved, enter one damage roll. */
export function SaveEffectFlow({
  targetOptions,
  saveAbility,
  saveDc,
  damageHint,
  defaultDamageType,
  halfOnSave,
  submitLabel = 'Apply Damage',
  disabledMessage,
  onApply,
  onDone,
}: Props) {
  const [selected, setSelected] = useState<string[]>([]);
  const [saved, setSaved] = useState<Record<string, boolean>>({});
  const [total, setTotal] = useState('');
  const [damageType, setDamageType] = useState(
    (defaultDamageType ?? '').toLowerCase() || 'fire'
  );
  const [results, setResults] = useState<EffectOutcome[] | null>(null);

  const parsedTotal = Number.parseInt(total, 10);
  const valid = selected.length > 0 && Number.isInteger(parsedTotal) && parsedTotal >= 0;

  const mutation = useMutation({
    mutationFn: () =>
      onApply({
        targets: selected.map((targetId) => ({ targetId, saved: !!saved[targetId] })),
        damageTotal: parsedTotal,
        damageType,
      }),
    onSuccess: (outcomes) => setResults(outcomes),
  });

  const nameOf = (id: string) => targetOptions.find((t) => t.combatantId === id)?.name ?? 'Target';

  if (results) {
    return (
      <div className="space-y-2">
        {results.map((o) => (
          <div key={o.targetId} className="rounded-md border border-zinc-700 bg-zinc-900 p-3 text-sm">
            <span className="font-semibold">{nameOf(o.targetId)}</span>
            <span className="text-muted-foreground">
              {o.saved ? ' saved' : ' failed'} · {o.damage ?? 0} damage
            </span>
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
      <div className="rounded-md border border-zinc-800 bg-zinc-900/40 p-3 text-xs text-muted-foreground">
        {saveAbility ? `${saveAbility.toUpperCase()} save` : 'Saving throw'}
        {saveDc ? ` · DC ${saveDc}` : ''}
        {' · '}
        {halfOnSave ? 'half damage on a success' : 'no damage on a success'}
      </div>

      <div>
        <label className="text-xs uppercase tracking-wide text-muted-foreground">Targets</label>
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
                  ? 'border-amber-500 bg-amber-900/40 text-amber-200'
                  : 'border-zinc-700 bg-zinc-800 text-zinc-300'
              }`}
            >
              {t.name}
            </button>
          ))}
          {targetOptions.length === 0 && (
            <p className="text-xs text-muted-foreground">No available targets.</p>
          )}
        </div>
      </div>

      {selected.length > 0 && (
        <div className="space-y-1.5">
          <label className="text-xs uppercase tracking-wide text-muted-foreground">
            Who made the save?
          </label>
          {selected.map((id) => (
            <label
              key={id}
              className="flex items-center justify-between rounded-md border border-zinc-800 bg-zinc-950/60 px-3 py-1.5 text-sm"
            >
              <span>{nameOf(id)}</span>
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={!!saved[id]}
                  onChange={(e) => setSaved((cur) => ({ ...cur, [id]: e.target.checked }))}
                />
                Saved
              </span>
            </label>
          ))}
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="text-xs uppercase tracking-wide text-muted-foreground">Damage</label>
          <div className="mt-1 flex gap-1">
            <Input
              type="number"
              min={0}
              value={total}
              onChange={(e) => setTotal(e.target.value)}
              placeholder={damageHint || 'Total'}
              className="h-9"
            />
            {damageHint && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9 px-2 text-xs"
                onClick={() => {
                  const rolled = rollDiceExpression(damageHint);
                  if (rolled !== null) setTotal(String(rolled));
                }}
              >
                Roll
              </Button>
            )}
          </div>
        </div>
        <div>
          <label className="text-xs uppercase tracking-wide text-muted-foreground">Type</label>
          <select
            value={damageType}
            onChange={(e) => setDamageType(e.target.value)}
            className="mt-1 flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
          >
            {DAMAGE_TYPES.map((type) => (
              <option key={type} value={type}>
                {type.charAt(0).toUpperCase() + type.slice(1)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {disabledMessage && <p className="text-xs text-destructive">{disabledMessage}</p>}
      {mutation.isError && (
        <p className="text-xs text-destructive">
          {apiErrorMessage(mutation.error, 'Failed to apply damage.')}
        </p>
      )}
      <Button
        className="w-full"
        onClick={() => mutation.mutate()}
        disabled={!valid || !!disabledMessage || mutation.isPending}
      >
        {mutation.isPending ? 'Applying…' : submitLabel}
      </Button>
    </div>
  );
}
