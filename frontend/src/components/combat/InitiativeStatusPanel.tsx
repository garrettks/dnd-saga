'use client';

import { useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Check, Dice1, UserMinus } from 'lucide-react';
import { encounters } from '@/lib/api';
import { Input } from '@/components/ui/input';
import type { EncounterCombatant } from '@/components/combat/CombatView';
import {
  confirmRemoveFromBattle,
  useRemoveFromBattle,
} from '@/components/combat/dm/useRemoveFromBattle';

interface InitiativeEditContext {
  campaignId: string;
  encounterId: string;
  onSaved: () => void;
}

interface InitiativeStatusPanelProps {
  combatants: EncounterCombatant[];
  // Highlight the viewer's own combatant(s) with a "you" pill.
  myCombatantId?: string | null;
  myCombatantIds?: string[];
  className?: string;
  /** When set (DM rolling UI), each row exposes an editable initiative total. */
  editContext?: InitiativeEditContext;
}

// Shown to everyone (DM + players) while an encounter is in
// phase='rolling_initiative'. Per-row state mirrors the server: rolled
// combatants show their final total and the raw d20 → modifier breakdown;
// others show "Waiting…". With editContext, the DM can override any total.
export function InitiativeStatusPanel({
  combatants,
  myCombatantId,
  myCombatantIds,
  className,
  editContext,
}: InitiativeStatusPanelProps) {
  const mine = new Set<string>([
    ...(myCombatantIds ?? []),
    ...(myCombatantId ? [myCombatantId] : []),
  ]);
  const sorted = [...combatants].sort((a, b) => {
    const aInit = a.initiative ?? -Infinity;
    const bInit = b.initiative ?? -Infinity;
    if (bInit !== aInit) return bInit - aInit;
    return a.name.localeCompare(b.name);
  });

  const rolled = sorted.filter((c) => c.initiative !== null).length;
  const total = sorted.length;

  return (
    <section className={className ?? 'space-y-3'}>
      <header className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Dice1 size={16} className="text-amber-400" />
          <h2 className="text-sm font-semibold uppercase tracking-wide text-amber-400">
            Rolling Initiative
          </h2>
        </div>
        <span className="text-xs text-muted-foreground">
          {rolled} / {total} rolled
        </span>
      </header>

      {editContext && (
        <p className="text-[11px] text-muted-foreground">
          Edit any total to override a roll (including player submissions). Press Enter or leave the field to save.
          Use the remove control to drop anyone from this battle before it starts.
        </p>
      )}

      <ul className="space-y-2">
        {sorted.map((c) => {
          const isMe = mine.has(c.combatantId);
          const mod = c.initiativeModifier ?? 0;
          const modLabel = mod === 0 ? '+0' : mod > 0 ? `+${mod}` : `${mod}`;
          const hasRolled = c.initiative !== null;
          const d20 = (c as { initiativeD20?: number | null }).initiativeD20 ?? null;

          return (
            <li
              key={c.combatantId}
              className={[
                'flex items-center justify-between gap-3 rounded-lg border px-3 py-2',
                hasRolled
                  ? 'border-emerald-700/40 bg-emerald-950/20'
                  : 'border-border/60 bg-muted/20',
              ].join(' ')}
            >
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className={[
                    'inline-flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold',
                    hasRolled
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : 'bg-muted text-muted-foreground',
                  ].join(' ')}
                  aria-hidden
                >
                  {hasRolled ? <Check size={12} /> : '…'}
                </span>
                <span className="truncate text-sm font-medium text-foreground">
                  {c.name}
                </span>
                {isMe && (
                  <span className="rounded-full bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-sky-300">
                    You
                  </span>
                )}
                {c.type === 'player_character' && c.characterKind === 'companion' && (
                  <span className="rounded-full bg-violet-500/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-violet-300">
                    Companion
                  </span>
                )}
                {c.type === 'enemy' && (
                  <span className="rounded-full bg-red-500/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-red-300">
                    Enemy
                  </span>
                )}
                {c.type === 'npc' && (
                  <span className="rounded-full bg-slate-500/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-300">
                    NPC
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 text-xs">
                {hasRolled && d20 !== null && !editContext && (
                  <span className="font-mono tabular-nums text-muted-foreground">
                    d20 {d20} {modLabel}
                  </span>
                )}
                {!hasRolled && !editContext && (
                  <>
                    <span className="font-mono tabular-nums text-muted-foreground">
                      {modLabel}
                    </span>
                    <span className="text-muted-foreground">Waiting…</span>
                  </>
                )}
                {editContext ? (
                  <>
                    <span className="font-mono tabular-nums text-muted-foreground">
                      {modLabel}
                    </span>
                    <InitiativeTotalInput
                      combatant={c}
                      campaignId={editContext.campaignId}
                      encounterId={editContext.encounterId}
                      onSaved={editContext.onSaved}
                    />
                    <InitiativeRemoveButton
                      combatant={c}
                      campaignId={editContext.campaignId}
                      encounterId={editContext.encounterId}
                      onSaved={editContext.onSaved}
                    />
                  </>
                ) : hasRolled ? (
                  <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 font-mono tabular-nums text-sm font-semibold text-emerald-200">
                    {c.initiative}
                  </span>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function InitiativeRemoveButton({
  combatant,
  campaignId,
  encounterId,
  onSaved,
}: {
  combatant: EncounterCombatant;
  campaignId: string;
  encounterId: string;
  onSaved: () => void;
}) {
  const removeMutation = useRemoveFromBattle(campaignId, encounterId);
  return (
    <button
      type="button"
      title={removeMutation.isError ? 'Failed to remove. Try again.' : `Remove ${combatant.name} from battle`}
      disabled={removeMutation.isPending}
      onClick={() => {
        if (!confirmRemoveFromBattle(combatant.name)) return;
        removeMutation.mutate(combatant.combatantId, { onSuccess: onSaved });
      }}
      className={`p-0.5 rounded hover:bg-red-900/50 transition-colors disabled:opacity-50 ${
        removeMutation.isError ? 'text-red-400' : 'text-zinc-500 hover:text-red-400'
      }`}
    >
      <UserMinus size={14} />
    </button>
  );
}

function InitiativeTotalInput({
  combatant,
  campaignId,
  encounterId,
  onSaved,
}: {
  combatant: EncounterCombatant;
  campaignId: string;
  encounterId: string;
  onSaved: () => void;
}) {
  const [value, setValue] = useState(
    combatant.initiative != null ? String(combatant.initiative) : ''
  );
  const lastSynced = useRef(combatant.initiative ?? null);

  useEffect(() => {
    if (combatant.initiative !== lastSynced.current) {
      lastSynced.current = combatant.initiative ?? null;
      setValue(combatant.initiative != null ? String(combatant.initiative) : '');
    }
  }, [combatant.initiative]);

  const mutation = useMutation({
    mutationFn: (initiative: number) =>
      encounters.setInitiative(campaignId, encounterId, combatant.combatantId, { initiative }),
    onSuccess: onSaved,
  });

  function commit() {
    const parsed = parseInt(value, 10);
    if (Number.isNaN(parsed)) return;
    if (parsed === combatant.initiative) return;
    mutation.mutate(parsed);
  }

  return (
    <Input
      type="number"
      inputMode="numeric"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          (e.target as HTMLInputElement).blur();
        }
      }}
      disabled={mutation.isPending}
      aria-label={`Initiative total for ${combatant.name}`}
      className="h-7 w-16 text-center font-mono text-xs font-semibold tabular-nums"
      placeholder="—"
    />
  );
}
