'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useQuery, useMutation } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { useDndStore } from '@/store';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { TurnOrderList } from './TurnOrderList';
import { PlayerTurnActions } from './PlayerTurnActions';
import { InitiativeStatusPanel } from './InitiativeStatusPanel';
import { Swords, PlayCircle, Hourglass, Dices } from 'lucide-react';
import { CombatLogDrawer } from './CombatLogDrawer';

// Local types — do not import from backend
export interface EncounterCombatant {
  combatantId: string;
  name: string;
  type: 'player' | 'enemy' | 'player_character' | 'npc';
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
  profile?: Record<string, unknown> | null;
  playerProfile?: Record<string, unknown> | null;
  perceptionDc?: number | null;
  revealed?: boolean;
  revealedToUserIds?: string[];
  initiativeModifier?: number;
  initiativeD20?: number | null;
  speedFt?: number;
  movementUsedFt?: number;
  actionUsed?: boolean;
  bonusActionUsed?: boolean;
  reactionUsed?: boolean;
  threatenedBy?: string[];
  transientEffects?: TransientEffect[];
  capabilities?: CombatantCapabilities;
}

export interface CombatantCapabilities {
  canCastSpells: boolean;
  hasUsableItems: boolean;
  hasAttacks: boolean;
}

export interface TransientEffect {
  id: string;
  kind: string;
  combatantId: string;
  targetId?: string | null;
  expiresOnCombatantId?: string | null;
  expiresOnEvent?: string | null;
  roundApplied?: number | null;
  metadata?: Record<string, unknown> | null;
}

export type EncounterPhase = 'rolling_initiative' | 'active' | 'ended';

export interface EncounterDetail {
  encounterId: string;
  name: string;
  status: 'active' | 'ended';
  phase?: EncounterPhase;
  currentTurnCombatantId: string | null;
  currentRound: number;
  combatants: EncounterCombatant[];
}

export function CombatView() {
  const { campaignMode, activeEncounterId, activeCampaignId, advanceTurn, currentUser } =
    useDndStore();
  const activeDicePrompt = useDndStore((s) => s.activeDicePrompt);
  const setDicePrompt = useDndStore((s) => s.setDicePrompt);
  const [actionSheetOpen, setActionSheetOpen] = useState(false);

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

  // Keep Zustand in sync whenever encounter data arrives. Must run inside an
  // effect — writing to the store during render triggers React's "cannot
  // update a component while rendering another" warning because subscribed
  // components (e.g. TopModeBanner) re-render mid-pass.
  const currentTurnFromServer = encounter?.currentTurnCombatantId;
  const currentRoundFromServer = encounter?.currentRound;
  const storeCurrentTurn = useDndStore((s) => s.currentTurnCombatantId);
  const storeCurrentRound = useDndStore((s) => s.currentRound);

  useEffect(() => {
    if (
      currentTurnFromServer &&
      currentRoundFromServer !== undefined &&
      (currentTurnFromServer !== storeCurrentTurn ||
        currentRoundFromServer !== storeCurrentRound)
    ) {
      advanceTurn(currentTurnFromServer, currentRoundFromServer);
    }
  }, [
    currentTurnFromServer,
    currentRoundFromServer,
    storeCurrentTurn,
    storeCurrentRound,
    advanceTurn,
  ]);

  // Auto-open the action sheet the first time our turn starts. We key on the
  // round + combatant id so the sheet reopens naturally on subsequent turns
  // (e.g. round 2 of combat) without retriggering while the user has it
  // already closed mid-turn.
  const activeCombatantForEffect = encounter?.combatants.find(
    (c) => c.combatantId === encounter?.currentTurnCombatantId
  );
  const isMyTurnForEffect =
    (encounter?.phase ?? 'active') === 'active' &&
    !!activeCombatantForEffect &&
    activeCombatantForEffect.type === 'player_character' &&
    !!currentUser?.userId &&
    activeCombatantForEffect.userId === currentUser.userId;
  const turnKey = isMyTurnForEffect
    ? `${encounter?.currentRound ?? 0}:${encounter?.currentTurnCombatantId ?? ''}`
    : '';
  useEffect(() => {
    if (turnKey) setActionSheetOpen(true);
  }, [turnKey]);

  // Auto-open the initiative prompt for the viewer when their own combatant
  // still needs to roll. This ensures players who weren't connected when the
  // DM clicked "Prompt all players" (or who reloaded) still get the sheet,
  // instead of just seeing the waiting status panel.
  const phaseForEffect = encounter?.phase ?? 'active';
  const myCombatantForEffect = currentUser?.userId
    ? encounter?.combatants.find(
        (c) => c.type === 'player_character' && c.userId === currentUser.userId
      )
    : undefined;
  const needsMyInitiativeForEffect =
    phaseForEffect === 'rolling_initiative' &&
    !!myCombatantForEffect &&
    myCombatantForEffect.initiative === null;
  const initiativeAutoOpenKey = needsMyInitiativeForEffect
    ? `${activeEncounterId ?? ''}:${myCombatantForEffect?.combatantId ?? ''}`
    : '';
  useEffect(() => {
    if (!initiativeAutoOpenKey) return;
    if (!myCombatantForEffect || !activeEncounterId) return;
    // Don't clobber an already-open prompt (e.g. one the server pushed).
    if (activeDicePrompt) return;
    const mod = myCombatantForEffect.initiativeModifier ?? 0;
    const dice = mod === 0 ? '1d20' : `1d20${mod > 0 ? '+' : ''}${mod}`;
    setDicePrompt({
      type: 'initiative',
      label: `${myCombatantForEffect.name} — Roll for Initiative`,
      dice,
      advantage: 'none',
      encounterId: activeEncounterId,
      combatantId: myCombatantForEffect.combatantId,
      targetUserId: currentUser?.userId,
      meta: { kind: 'initiative', initiativeModifier: mod },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initiativeAutoOpenKey]);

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

  const activeCombatant = encounter.combatants.find(
    (c) => c.combatantId === encounter.currentTurnCombatantId
  );
  const phase = encounter.phase ?? 'active';
  const isRolling = phase === 'active' ? false : phase === 'rolling_initiative';
  const isMyTurn =
    phase === 'active' &&
    !!activeCombatant &&
    activeCombatant.type === 'player_character' &&
    !!currentUser?.userId &&
    activeCombatant.userId === currentUser.userId;

  const myCombatant = currentUser?.userId
    ? encounter.combatants.find(
        (c) => c.type === 'player_character' && c.userId === currentUser.userId
      )
    : undefined;

  const needsMyInitiative =
    isRolling && !!myCombatant && myCombatant.initiative === null;

  function openInitiativePrompt() {
    if (!myCombatant || !activeEncounterId) return;
    const mod = myCombatant.initiativeModifier ?? 0;
    const dice = mod === 0 ? '1d20' : `1d20${mod > 0 ? '+' : ''}${mod}`;
    setDicePrompt({
      type: 'initiative',
      label: `${myCombatant.name} — Roll for Initiative`,
      dice,
      advantage: 'none',
      encounterId: activeEncounterId,
      combatantId: myCombatant.combatantId,
      targetUserId: currentUser?.userId,
      meta: { kind: 'initiative', initiativeModifier: mod },
    });
  }
  const initiativeButtonVisible = needsMyInitiative && !activeDicePrompt;

  return (
    <div className="flex-1 flex flex-col overflow-hidden min-h-0">
      {/* Round counter header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-800 shrink-0">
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
      <div className="border-b border-zinc-800 px-4 py-2 shrink-0">
        <Link
          href={`/campaigns/${activeCampaignId}/timeline`}
          className="text-xs font-medium text-primary hover:text-primary/90"
        >
          Open Timeline
        </Link>
      </div>

      {/* Turn order / waiting state */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3">
        {initiativeButtonVisible && (
          <Button
            onClick={openInitiativePrompt}
            className="w-full bg-amber-600 hover:bg-amber-500 text-white font-semibold"
          >
            <Dices size={14} className="mr-1.5" />
            Roll Initiative
          </Button>
        )}

        {isRolling && (
          <InitiativeStatusPanel
            combatants={encounter.combatants}
            myCombatantId={myCombatant?.combatantId}
          />
        )}

        {!isRolling && isMyTurn && activeCombatant && (
          <Button
            onClick={() => setActionSheetOpen(true)}
            className="w-full bg-amber-600 hover:bg-amber-500 text-white font-semibold"
          >
            <PlayCircle size={14} className="mr-1.5" />
            Take Turn
          </Button>
        )}

        {!isRolling && !isMyTurn && activeCombatant && (
          <div className="flex items-center gap-3 rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5">
            <Hourglass size={16} className="text-sky-300" />
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-sky-300">
                Waiting for
              </p>
              <p className="truncate text-sm font-medium text-foreground">
                {activeCombatant.name}
                {activeCombatant.type === 'enemy' ? ' (enemy)' : ''}
                {activeCombatant.type === 'npc' ? ' (NPC)' : ''}
              </p>
            </div>
          </div>
        )}

        {!isRolling && (
          <TurnOrderList
            campaignId={activeCampaignId!}
            encounterId={activeEncounterId!}
            combatants={encounter.combatants}
          />
        )}
      </div>

      {isMyTurn && activeCombatant && (
        <PlayerTurnActions
          campaignId={activeCampaignId!}
          encounterId={activeEncounterId!}
          combatant={activeCombatant}
          combatants={encounter.combatants}
          open={actionSheetOpen}
          onOpenChange={setActionSheetOpen}
        />
      )}

      <CombatLogDrawer
        campaignId={activeCampaignId!}
        encounterId={activeEncounterId!}
        encounter={encounter}
      />
    </div>
  );
}
