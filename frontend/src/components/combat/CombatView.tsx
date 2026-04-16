'use client';

import { useQuery } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { useDndStore } from '@/store';
import { queryKeys } from '@/lib/queryClient';
import { Skeleton } from '@/components/ui/skeleton';
import { TurnOrderList } from './TurnOrderList';
import { DicePromptSheet } from './DicePromptSheet';
import { Swords } from 'lucide-react';

// Local types — do not import from backend
export interface EncounterCombatant {
  combatantId: string;
  name: string;
  type: 'player' | 'enemy';
  characterId: string | null;
  userId: string | null;
  initiative: number | null;
  hpCurrent: number | null;
  hpMax: number | null;
  hpTemp: number;
  ac: number | null;
  acVisible: boolean;
  conditions: string[];
  concentration: string | null;
  deathSaves: { successes: number; failures: number };
  isDefeated: boolean;
  damageResistances: string[];
  damageImmunities: string[];
  damageVulnerabilities: string[];
}

export interface EncounterDetail {
  encounterId: string;
  name: string;
  status: 'active' | 'ended';
  currentTurnCombatantId: string | null;
  currentRound: number;
  combatants: EncounterCombatant[];
}

export function CombatView() {
  const { campaignMode, activeEncounterId, activeCampaignId, advanceTurn } =
    useDndStore();

  const enabled =
    campaignMode === 'combat' &&
    !!activeEncounterId &&
    !!activeCampaignId;

  const { data: encounter, isLoading, isError } = useQuery<EncounterDetail>({
    queryKey: queryKeys.encounters.detail(
      activeCampaignId ?? '',
      activeEncounterId ?? ''
    ),
    queryFn: () =>
      encounters.get(activeCampaignId!, activeEncounterId!) as Promise<EncounterDetail>,
    enabled,
    refetchInterval: 5_000, // poll every 5s for turn updates
    select: (data) => {
      // Sync Zustand turn state from server data
      return data;
    },
  });

  // Keep Zustand in sync whenever encounter data arrives
  const currentTurnFromServer = encounter?.currentTurnCombatantId;
  const currentRoundFromServer = encounter?.currentRound;
  const storeCurrentTurn = useDndStore((s) => s.currentTurnCombatantId);
  const storeCurrentRound = useDndStore((s) => s.currentRound);

  if (
    currentTurnFromServer &&
    currentRoundFromServer !== undefined &&
    (currentTurnFromServer !== storeCurrentTurn ||
      currentRoundFromServer !== storeCurrentRound)
  ) {
    advanceTurn(currentTurnFromServer, currentRoundFromServer);
  }

  if (!enabled) return null;

  if (isLoading) {
    return (
      <div className="flex-1 flex flex-col px-4 pt-4 pb-24 space-y-3">
        <Skeleton className="h-8 w-32" />
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-24 w-full rounded-xl" />
      </div>
    );
  }

  if (isError || !encounter) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center px-4 py-12 space-y-3 text-center">
        <Swords size={40} className="text-red-500 opacity-60" />
        <p className="text-muted-foreground text-sm">
          Failed to load encounter. Pull to refresh or try again.
        </p>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {/* Round counter header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-800">
        <div className="flex items-center gap-2">
          <Swords size={16} className="text-amber-400" />
          <span className="text-sm font-semibold text-amber-400 uppercase tracking-wide">
            Combat
          </span>
        </div>
        <span className="text-sm font-bold text-foreground">
          Round {encounter.currentRound}
        </span>
        <span className="text-xs text-muted-foreground truncate max-w-[120px]">
          {encounter.name}
        </span>
      </div>

      {/* Turn order */}
      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-2 pb-24">
        <TurnOrderList
          campaignId={activeCampaignId!}
          encounterId={activeEncounterId!}
          combatants={encounter.combatants}
        />
      </div>

      {/* Dice prompt sheet — always mounted, driven by store */}
      <DicePromptSheet
        campaignId={activeCampaignId!}
        combatants={encounter.combatants}
      />
    </div>
  );
}
