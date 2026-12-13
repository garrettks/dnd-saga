'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { useDndStore } from '@/store';
import { queryKeys } from '@/lib/queryClient';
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
  characterKind?: 'pc' | 'companion' | null;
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

function buildInitiativePrompt(
  combatant: EncounterCombatant,
  encounterId: string,
  targetUserId: string | undefined
) {
  const mod = combatant.initiativeModifier ?? 0;
  const dice = mod === 0 ? '1d20' : `1d20${mod > 0 ? '+' : ''}${mod}`;
  return {
    type: 'initiative' as const,
    label: `${combatant.name} — Roll for Initiative`,
    dice,
    advantage: 'none' as const,
    encounterId,
    combatantId: combatant.combatantId,
    targetUserId,
    meta: { kind: 'initiative' as const, initiativeModifier: mod },
  };
}

interface TurnHandoff {
  endedId: string;
  endedName: string;
  nextId: string;
  nextName: string;
  nextKind: 'pc' | 'companion' | null;
  round: number;
}

export function CombatView() {
  const { campaignMode, activeEncounterId, activeCampaignId, advanceTurn, currentUser } =
    useDndStore();
  const activeDicePrompt = useDndStore((s) => s.activeDicePrompt);
  const setDicePrompt = useDndStore((s) => s.setDicePrompt);
  const [actionSheetOpen, setActionSheetOpen] = useState(false);
  const [handoff, setHandoff] = useState<TurnHandoff | null>(null);
  const [startedAfter, setStartedAfter] = useState<{
    combatantId: string;
    endedName: string;
  } | null>(null);
  // Set synchronously when a same-player handoff begins so the auto-open
  // effect does not immediately pop the next action sheet.
  const handoffGuardRef = useRef(false);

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
    if (!turnKey || handoffGuardRef.current) return;
    setActionSheetOpen(true);
  }, [turnKey]);

  useEffect(() => {
    if (!handoff || !currentTurnFromServer) return;
    if (
      currentTurnFromServer !== handoff.nextId &&
      currentTurnFromServer !== handoff.endedId
    ) {
      handoffGuardRef.current = false;
      setHandoff(null);
    }
  }, [currentTurnFromServer, handoff]);

  useEffect(() => {
    if (!startedAfter) return;
    if (
      currentTurnFromServer &&
      currentTurnFromServer !== startedAfter.combatantId
    ) {
      setStartedAfter(null);
    }
  }, [currentTurnFromServer, startedAfter]);

  // All combatants this viewer controls (PC + assigned companions).
  const myCombatants =
    currentUser?.userId && encounter?.combatants
      ? encounter.combatants.filter(
          (c) =>
            c.type === 'player_character' &&
            !c.isDefeated &&
            c.userId === currentUser.userId
        )
      : [];
  const myCombatantIds = myCombatants.map((c) => c.combatantId);

  // Next controlled combatant that still needs initiative (sequential queue).
  const nextPendingInitiative =
    (encounter?.phase ?? 'active') === 'rolling_initiative'
      ? myCombatants.find((c) => c.initiative === null)
      : undefined;

  // Auto-open the initiative prompt for the next pending controlled combatant.
  // Supports PC + assigned companion: after one roll submits and the encounter
  // refetches, the key changes to the next combatant and this opens again.
  // Depend only on the key — including activeDicePrompt would re-open the same
  // roll when the sheet clears after submit, before initiative is refreshed.
  const initiativeAutoOpenKey = nextPendingInitiative
    ? `${activeEncounterId ?? ''}:${nextPendingInitiative.combatantId}`
    : '';
  useEffect(() => {
    if (!initiativeAutoOpenKey) return;
    if (!nextPendingInitiative || !activeEncounterId) return;
    // Don't clobber an already-open prompt (e.g. one the server pushed).
    if (useDndStore.getState().activeDicePrompt) return;
    setDicePrompt(
      buildInitiativePrompt(
        nextPendingInitiative,
        activeEncounterId,
        currentUser?.userId
      )
    );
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

  const pendingInitiativeCount = myCombatants.filter((c) => c.initiative === null).length;
  const needsMyInitiative = isRolling && !!nextPendingInitiative;
  const initiativeButtonVisible = needsMyInitiative && !activeDicePrompt;

  function openInitiativePrompt() {
    if (!nextPendingInitiative || !activeEncounterId) return;
    setDicePrompt(
      buildInitiativePrompt(
        nextPendingInitiative,
        activeEncounterId,
        currentUser?.userId
      )
    );
  }

  function isControlledByMe(combatant: EncounterCombatant | undefined): boolean {
    return (
      !!combatant &&
      combatant.type === 'player_character' &&
      !!currentUser?.userId &&
      combatant.userId === currentUser.userId &&
      !combatant.isDefeated
    );
  }

  function handleTurnAdvanced(info: {
    endedCombatantId: string;
    endedName: string;
    nextCombatantId: string;
    round: number;
  }) {
    if (!encounter) return;
    const ended = encounter.combatants.find(
      (c) => c.combatantId === info.endedCombatantId
    );
    const next = encounter.combatants.find(
      (c) => c.combatantId === info.nextCombatantId
    );
    if (
      !isControlledByMe(ended) ||
      !isControlledByMe(next) ||
      ended!.combatantId === next!.combatantId
    ) {
      handoffGuardRef.current = false;
      setHandoff(null);
      return;
    }
    handoffGuardRef.current = true;
    setActionSheetOpen(false);
    setStartedAfter(null);
    setHandoff({
      endedId: ended!.combatantId,
      endedName: info.endedName,
      nextId: next!.combatantId,
      nextName: next!.name,
      nextKind: next!.characterKind ?? null,
      round: info.round,
    });
  }

  function beginHandoffTurn() {
    if (!handoff) return;
    setStartedAfter({
      combatantId: handoff.nextId,
      endedName: handoff.endedName,
    });
    handoffGuardRef.current = false;
    setHandoff(null);
    setActionSheetOpen(true);
  }

  const actingCombatant = startedAfter
    ? encounter.combatants.find((c) => c.combatantId === startedAfter.combatantId) ??
      activeCombatant
    : activeCombatant;
  const showHandoff = !!handoff;
  const turnNote =
    startedAfter &&
    actingCombatant &&
    actingCombatant.combatantId === startedAfter.combatantId
      ? `${startedAfter.endedName}'s turn has ended. ${actingCombatant.name} is starting a new turn with a fresh action, bonus action, and movement.`
      : undefined;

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
            {pendingInitiativeCount > 1
              ? `Roll Initiative (${nextPendingInitiative!.name})`
              : 'Roll Initiative'}
          </Button>
        )}

        {isRolling && (
          <InitiativeStatusPanel
            combatants={encounter.combatants}
            myCombatantIds={myCombatantIds}
          />
        )}

        {showHandoff && handoff && (
          <TurnHandoffNotice handoff={handoff} onBegin={beginHandoffTurn} />
        )}

        {!isRolling && !showHandoff && isMyTurn && activeCombatant && (
          <Button
            onClick={() => setActionSheetOpen(true)}
            className="w-full bg-amber-600 hover:bg-amber-500 text-white font-semibold"
          >
            <PlayCircle size={14} className="mr-1.5" />
            Take {activeCombatant.name}&apos;s turn
          </Button>
        )}

        {!isRolling && !showHandoff && !isMyTurn && activeCombatant && (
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
            suppressEndTurn={showHandoff}
            onTurnAdvanced={handleTurnAdvanced}
          />
        )}
      </div>

      {!showHandoff &&
        actingCombatant &&
        (isMyTurn || startedAfter?.combatantId === actingCombatant.combatantId) && (
        <PlayerTurnActions
          key={actingCombatant.combatantId}
          campaignId={activeCampaignId!}
          encounterId={activeEncounterId!}
          combatant={actingCombatant}
          combatants={encounter.combatants}
          open={actionSheetOpen}
          onOpenChange={setActionSheetOpen}
          turnNote={turnNote}
          onTurnAdvanced={handleTurnAdvanced}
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

function TurnHandoffNotice({
  handoff,
  onBegin,
}: {
  handoff: TurnHandoff;
  onBegin: () => void;
}) {
  const role = handoff.nextKind === 'companion' ? 'Companion' : 'Character';
  return (
    <section className="rounded-xl border border-emerald-700/70 bg-emerald-950/40 p-4 space-y-3">
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-wide text-zinc-400">
          Turn ended
        </p>
        <p className="text-sm text-zinc-200">{handoff.endedName}&apos;s turn is over.</p>
      </div>
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-300">
          New turn
        </p>
        <p className="text-lg font-semibold text-foreground">{handoff.nextName}</p>
        <p className="text-xs text-emerald-100/80">
          {role} you control. This turn has a fresh action, bonus action, and movement.
        </p>
      </div>
      <Button
        className="w-full bg-emerald-600 text-white hover:bg-emerald-500"
        onClick={onBegin}
      >
        <PlayCircle size={14} className="mr-1.5" />
        Begin {handoff.nextName}&apos;s turn
      </Button>
    </section>
  );
}
