'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { Swords, Hourglass, Dice1 } from 'lucide-react';
import type {
  EncounterDetail,
  TransientEffect,
} from '@/components/combat/CombatView';

interface Props {
  campaignId: string;
}

// Pretty labels for transient effects so the badge row reads naturally.
const EFFECT_LABELS: Record<string, string> = {
  dodging: 'Dodging',
  hidden: 'Hidden',
  dashing: 'Dashed',
  disengaging: 'Disengaged',
  advantage_next_attack: 'Advantage',
  disadvantage_next_attack: 'Disadvantage',
  helping: 'Helping',
};

function effectLabel(kind: string): string {
  return EFFECT_LABELS[kind] ?? kind.replace(/_/g, ' ');
}

// Campaign-wide banner that shows who's turn it is (or whether the party is
// still rolling initiative) and badges the active combatant's short-lived
// effects. Mounted in the campaign layout so players see the state on every
// screen, not just the Combat view.
export function CombatTurnBanner({ campaignId }: Props) {
  const activeEncounterId = useDndStore((s) => s.activeEncounterId);
  const campaignMode = useDndStore((s) => s.campaignMode);

  const { data: encounter } = useQuery<EncounterDetail>({
    queryKey: queryKeys.encounters.detail(campaignId, activeEncounterId ?? ''),
    queryFn: () =>
      encounters.get(campaignId, activeEncounterId!) as Promise<EncounterDetail>,
    enabled: campaignMode === 'combat' && !!activeEncounterId,
    refetchInterval: 10_000,
  });

  if (campaignMode !== 'combat' || !activeEncounterId || !encounter) return null;

  const phase = encounter.phase ?? 'active';
  const activeCombatant = encounter.combatants.find(
    (c) => c.combatantId === encounter.currentTurnCombatantId
  );

  const gameplayPath = `/campaigns/${campaignId}/gameplay`;

  if (phase === 'rolling_initiative') {
    const rolled = encounter.combatants.filter((c) => c.initiative !== null).length;
    const total = encounter.combatants.length;
    return (
      <Link
        href={gameplayPath}
        className="block border-b border-amber-900/60 bg-gradient-to-r from-amber-950/60 via-amber-900/30 to-transparent px-3 py-2"
      >
        <div className="flex items-center gap-2 text-xs">
          <Dice1 size={14} className="text-amber-300" />
          <span className="font-semibold uppercase tracking-wide text-amber-300">
            Rolling Initiative
          </span>
          <span className="text-amber-100/80">
            {rolled}/{total} entered
          </span>
          <span className="ml-auto text-amber-100/60">Tap for combat view</span>
        </div>
      </Link>
    );
  }

  if (phase === 'ended' || !activeCombatant) return null;

  const effects: TransientEffect[] = activeCombatant.transientEffects ?? [];
  const isPlayer = activeCombatant.type === 'player_character';
  const isEnemy = activeCombatant.type === 'enemy';

  return (
    <Link
      href={gameplayPath}
      className="block border-b border-red-900/60 bg-gradient-to-r from-red-950/70 via-red-900/30 to-transparent px-3 py-2"
    >
      <div className="flex items-center gap-2 text-xs">
        <span
          className={[
            'inline-flex h-5 w-5 items-center justify-center rounded-full',
            isEnemy ? 'bg-red-500/30 text-red-200' : 'bg-sky-500/30 text-sky-200',
          ].join(' ')}
        >
          {isPlayer ? <Hourglass size={11} /> : <Swords size={11} />}
        </span>
        <span className="font-semibold uppercase tracking-wide text-red-200">
          Turn
        </span>
        <span className="truncate font-medium text-foreground">
          {activeCombatant.name}
        </span>
        {effects.length > 0 && (
          <div className="ml-1 flex flex-wrap items-center gap-1">
            {effects.map((fx) => (
              <span
                key={fx.id}
                className="rounded-full border border-violet-600/50 bg-violet-500/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-violet-200"
              >
                {effectLabel(fx.kind)}
              </span>
            ))}
          </div>
        )}
        <span className="ml-auto text-red-100/60">
          Round {encounter.currentRound}
        </span>
      </div>
    </Link>
  );
}
