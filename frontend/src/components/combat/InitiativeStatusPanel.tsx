'use client';

import { Check, Dice1 } from 'lucide-react';
import type { EncounterCombatant } from '@/components/combat/CombatView';

interface InitiativeStatusPanelProps {
  combatants: EncounterCombatant[];
  // Highlight the viewer's own combatant with a "you" pill.
  myCombatantId?: string | null;
  className?: string;
}

// Shown to everyone (DM + players) while an encounter is in
// phase='rolling_initiative'. Per-row state mirrors the server: rolled
// combatants show their final total and the raw d20 → modifier breakdown;
// others show "Waiting…". No interactions — the actual entry happens in the
// DicePromptSheet for players and the EnemyInitiativeDialog for the DM.
export function InitiativeStatusPanel({
  combatants,
  myCombatantId,
  className,
}: InitiativeStatusPanelProps) {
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

      <ul className="space-y-2">
        {sorted.map((c) => {
          const isMe = myCombatantId && c.combatantId === myCombatantId;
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
                {hasRolled ? (
                  <>
                    {d20 !== null && (
                      <span className="font-mono tabular-nums text-muted-foreground">
                        d20 {d20} {modLabel}
                      </span>
                    )}
                    <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 font-mono tabular-nums text-sm font-semibold text-emerald-200">
                      {c.initiative}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="font-mono tabular-nums text-muted-foreground">
                      {modLabel}
                    </span>
                    <span className="text-muted-foreground">Waiting…</span>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
