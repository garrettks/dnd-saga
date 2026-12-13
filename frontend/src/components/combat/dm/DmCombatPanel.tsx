'use client';

import { useEffect, useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { encounters, interactionScenes } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { TurnOrderList } from '@/components/combat/TurnOrderList';
import { DmCombatantRow } from './DmCombatantRow';
import { EndEncounterButton } from './EndEncounterButton';
import { RollInitiativePanel } from './RollInitiativePanel';
import { DmEnemyActionPanel } from './DmEnemyActionPanel';
import { PlayerTurnActions } from '@/components/combat/PlayerTurnActions';
import { AddCombatantsDialog } from './AddCombatantsDialog';
import { RemoveCombatantsDialog } from './RemoveCombatantsDialog';
import { EnemyInitiativeDialog } from './EnemyInitiativeDialog';
import { isManualInitiativeCombatant } from '@/components/combat/initiativeGrouping';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { Swords, SkipForward, PlayCircle, ChevronDown, ChevronUp, MessageCircle, UserPlus, UserMinus } from 'lucide-react';
import type { EncounterDetail } from '@/components/combat/CombatView';

interface DmCombatPanelProps {
  campaignId: string;
  encounterId: string;
}

export function DmCombatPanel({ campaignId, encounterId }: DmCombatPanelProps) {
  const advanceTurn = useDndStore((s) => s.advanceTurn);
  const currentUserId = useDndStore((s) => s.currentUser?.userId ?? null);
  const setAssistantOpen = useDndStore((s) => s.setAssistantOpen);
  const setDmAssistTab = useDndStore((s) => s.setDmAssistTab);
  const [pcActionSheetOpen, setPcActionSheetOpen] = useState(false);
  const [scenePanelOpen, setScenePanelOpen] = useState(false);
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [removeDialogOpen, setRemoveDialogOpen] = useState(false);
  const [enemyInitOpen, setEnemyInitOpen] = useState(false);
  /** After a mid-battle add, open enemy initiative once the roster refetch lands. */
  const [pendingEnemyInit, setPendingEnemyInit] = useState(false);

  // Load encounter data
  const { data: encounter, isLoading, isError } = useQuery<EncounterDetail>({
    queryKey: queryKeys.encounters.detail(campaignId, encounterId),
    queryFn: () => encounters.get(campaignId, encounterId) as Promise<EncounterDetail>,
    refetchInterval: 5_000,
  });

  const { data: scenes = [] } = useQuery({
    queryKey: queryKeys.interactionScenes.list(campaignId),
    queryFn: () => interactionScenes.list(campaignId),
    refetchInterval: 8_000,
  });
  const activeScene = scenes.find((s) => s.status === 'active');

  // Keep Zustand turn state in sync with server. Runs in an effect so we
  // don't write to the store during render (which triggers React's warning
  // about updating other subscribed components mid-render, e.g. TopModeBanner).
  const serverTurnId = encounter?.currentTurnCombatantId;
  const serverRound = encounter?.currentRound;
  const storeTurnId = useDndStore((s) => s.currentTurnCombatantId);
  const storeRound = useDndStore((s) => s.currentRound);

  useEffect(() => {
    if (serverRound === undefined) return;
    if (serverTurnId !== storeTurnId || serverRound !== storeRound) {
      advanceTurn(serverTurnId ?? null, serverRound);
    }
  }, [serverTurnId, serverRound, storeTurnId, storeRound, advanceTurn]);

  // After mid-battle adds, once encounter data refreshes with pending manual
  // initiative rows, open the enemy initiative dialog.
  useEffect(() => {
    if (!pendingEnemyInit || !encounter) return;
    const pendingManual = encounter.combatants.some(
      (c) => isManualInitiativeCombatant(c, currentUserId) && c.initiative === null
    );
    if (pendingManual) {
      setEnemyInitOpen(true);
      setPendingEnemyInit(false);
    } else {
      // Refetch may not have landed yet; keep waiting briefly via next render.
      // If nothing is pending after data is present, clear the flag.
      const stillLoading = encounter.combatants.length === 0;
      if (!stillLoading) setPendingEnemyInit(false);
    }
  }, [pendingEnemyInit, encounter, currentUserId]);

  // Next turn mutation
  const nextTurnMutation = useMutation({
    mutationFn: () => encounters.nextTurn(campaignId, encounterId),
    onSuccess: (data) => {
      const result = data as { currentTurnCombatantId?: string; currentRound?: number };
      if (result.currentTurnCombatantId && result.currentRound !== undefined) {
        advanceTurn(result.currentTurnCombatantId, result.currentRound);
      }
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
    },
  });

  const acVisibilityMutation = useMutation({
    mutationFn: (args: { combatantId: string; acVisible: boolean }) =>
      encounters.setAcVisibility(campaignId, encounterId, args.combatantId, args.acVisible),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
    },
  });

  async function handleCombatantsAdded(result: {
    addedParty: boolean;
    addedEnemies: boolean;
  }) {
    // Prompt player-controlled combatants (existing + new) that still need a roll.
    if (result.addedParty) {
      try {
        await encounters.promptInitiativeAll(campaignId, encounterId);
      } catch {
        // Non-fatal — DM can re-prompt from the initiative panel.
      }
    }
    if (result.addedEnemies) {
      setPendingEnemyInit(true);
    }
    await queryClient.invalidateQueries({
      queryKey: queryKeys.encounters.detail(campaignId, encounterId),
    });
  }

  if (isLoading) {
    return (
      <div className="flex flex-col gap-3 p-4">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-24 w-full rounded-xl" />
      </div>
    );
  }

  if (isError || !encounter) {
    return (
      <div className="flex flex-col items-center justify-center p-8 gap-3 text-center">
        <Swords size={40} className="text-red-500 opacity-60" />
        <p className="text-sm text-muted-foreground">
          Failed to load encounter. Try refreshing.
        </p>
      </div>
    );
  }

  const phase = encounter.phase ?? 'active';
  const isRolling = phase === 'rolling_initiative';
  const combatantRows = encounter.combatants.filter((c) => c.type === 'enemy' || c.type === 'player_character' || c.type === 'npc');
  const players = encounter.combatants
    .filter((combatant) => combatant.type !== 'enemy' && combatant.userId)
    .map((combatant) => ({
      userId: combatant.userId as string,
      name: combatant.name,
    }));
  const activeCombatant = encounter.combatants.find(
    (c) => c.combatantId === encounter.currentTurnCombatantId
  );
  const isEnemyTurn =
    phase === 'active' &&
    (activeCombatant?.type === 'enemy' || activeCombatant?.type === 'npc');
  // In a solo-DM scenario the DM also owns some player characters. When
  // one of those PCs is the active combatant we surface the same action
  // UI that a normal player would see so the DM can actually take their
  // turn without leaving this panel.
  const isOwnedPcTurn =
    phase === 'active' &&
    activeCombatant?.type === 'player_character' &&
    !!currentUserId &&
    activeCombatant?.userId === currentUserId;

  return (
    <div className="flex flex-col gap-4 p-4 pb-24">
      {/* Header: round counter + encounter name */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Swords size={16} className="text-amber-400" />
          <span className="text-sm font-bold text-amber-400 uppercase tracking-wide">
            DM View
          </span>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-sm font-bold text-foreground">
            Round {encounter.currentRound}
          </span>
          <span className="text-xs text-muted-foreground truncate max-w-[120px]">
            {encounter.name}
          </span>
        </div>
      </div>

      {isRolling && (
        <RollInitiativePanel
          campaignId={campaignId}
          encounterId={encounterId}
          encounter={encounter}
        />
      )}

      {/* Shared turn order (hidden during rolling phase since initiative panel
          already shows the equivalent roster). */}
      {activeScene && (
        <section className="rounded-lg border border-violet-500/40 bg-violet-950/25 overflow-hidden">
          <button
            type="button"
            onClick={() => setScenePanelOpen((v) => !v)}
            className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-violet-950/40 transition-colors"
          >
            <div className="min-w-0">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-violet-300">
                Interaction scene
              </p>
              <p className="text-sm font-medium text-foreground truncate">{activeScene.name}</p>
            </div>
            {scenePanelOpen ? (
              <ChevronUp className="h-4 w-4 text-violet-300 shrink-0" />
            ) : (
              <ChevronDown className="h-4 w-4 text-violet-300 shrink-0" />
            )}
          </button>
          {scenePanelOpen && (
            <div className="px-3 pb-3 space-y-2 border-t border-violet-500/20">
              <p className="text-xs text-muted-foreground pt-2">
                Parley or negotiation can run alongside combat. Use Table log to paste a short
                summary — the AI proposes drafts you can apply without leaving this screen.
              </p>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="w-full gap-2 bg-violet-900/50 border-violet-700/50"
                onClick={() => {
                  setDmAssistTab('narrate');
                  setAssistantOpen(true);
                }}
              >
                <MessageCircle className="h-4 w-4" />
                Open DM AI (Table log)
              </Button>
            </div>
          )}
        </section>
      )}

      {/* Active enemy/NPC turn: DM-facing action panel (attack, end turn…) */}
      {isEnemyTurn && activeCombatant && (
        <DmEnemyActionPanel
          campaignId={campaignId}
          encounterId={encounterId}
          combatant={activeCombatant}
          combatants={encounter.combatants}
          onEndTurn={() => nextTurnMutation.mutate()}
          endingTurn={nextTurnMutation.isPending}
        />
      )}

      {/* DM-controlled PC turn: reuse the player-facing action UI so the
          DM can roll attacks, cast spells, and use items without
          switching views. */}
      {isOwnedPcTurn && activeCombatant && (
        <section className="rounded-xl border border-emerald-900/60 bg-emerald-950/20 p-3 space-y-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-300">
              <PlayCircle size={16} />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-300">
                Your Turn
              </p>
              <p className="truncate text-sm font-semibold text-foreground">
                {activeCombatant.name}
              </p>
              {activeCombatant.hpCurrent !== null && activeCombatant.hpMax !== null && (
                <p className="text-xs text-muted-foreground">
                  HP {activeCombatant.hpCurrent}/{activeCombatant.hpMax}
                  {activeCombatant.hpTemp > 0 ? ` (+${activeCombatant.hpTemp} temp)` : ''}
                </p>
              )}
            </div>
          </div>
          <Button
            className="w-full bg-emerald-600 text-white hover:bg-emerald-500"
            onClick={() => setPcActionSheetOpen(true)}
          >
            Take Action…
          </Button>
          <PlayerTurnActions
            campaignId={campaignId}
            encounterId={encounterId}
            combatant={activeCombatant}
            combatants={encounter.combatants}
            open={pcActionSheetOpen}
            onOpenChange={setPcActionSheetOpen}
          />
        </section>
      )}

      {!isRolling && (
        <section>
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-2">
            Turn Order
          </p>
          <TurnOrderList
            campaignId={campaignId}
            encounterId={encounterId}
            combatants={encounter.combatants}
            allowRemove
          />
        </section>
      )}

      {/* Fallback End Turn button if the action panel is collapsed */}
      {isEnemyTurn && !activeCombatant && (
        <Button
          className="w-full bg-amber-600 hover:bg-amber-500 text-white font-semibold"
          onClick={() => nextTurnMutation.mutate()}
          disabled={nextTurnMutation.isPending}
        >
          <SkipForward size={14} className="mr-1.5" />
          {nextTurnMutation.isPending ? 'Advancing…' : 'End Turn'}
        </Button>
      )}
      {nextTurnMutation.isError && (
        <p className="text-xs text-red-400 text-center">Failed to advance turn.</p>
      )}

      {/* DM combatant controls — available during rolling so the DM can
          drop someone before the first turn, and mid-battle for removals. */}
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
            Combatant Controls
          </p>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1.5 text-xs"
              onClick={() => setRemoveDialogOpen(true)}
              disabled={encounter.combatants.length === 0}
            >
              <UserMinus size={12} />
              Remove from battle
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1.5 text-xs"
              onClick={() => setAddDialogOpen(true)}
            >
              <UserPlus size={12} />
              Add to battle
            </Button>
          </div>
        </div>
        {combatantRows.length > 0 ? (
          <div className="space-y-2">
            {combatantRows.map((combatant) => (
              <DmCombatantRow
                key={combatant.combatantId}
                combatant={combatant}
                campaignId={campaignId}
                encounterId={encounterId}
                players={players}
                acVisible={combatant.acVisible}
                onToggleAcVisible={(combatantId) =>
                  acVisibilityMutation.mutate({
                    combatantId,
                    acVisible: !combatant.acVisible,
                  })
                }
              />
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">No combatants yet.</p>
        )}
      </section>

      <AddCombatantsDialog
        open={addDialogOpen}
        onOpenChange={setAddDialogOpen}
        campaignId={campaignId}
        encounterId={encounterId}
        combatants={encounter.combatants}
        onAdded={handleCombatantsAdded}
      />

      <RemoveCombatantsDialog
        open={removeDialogOpen}
        onOpenChange={setRemoveDialogOpen}
        campaignId={campaignId}
        encounterId={encounterId}
        combatants={encounter.combatants}
      />

      <EnemyInitiativeDialog
        campaignId={campaignId}
        encounterId={encounterId}
        combatants={
          // Mid-battle adds: only prompt combatants still missing a roll.
          // (Start-of-combat flow uses RollInitiativePanel's own dialog.)
          encounter.combatants.filter(
            (c) => isManualInitiativeCombatant(c, currentUserId) && c.initiative === null
          )
        }
        dmUserId={currentUserId}
        open={enemyInitOpen}
        onOpenChange={setEnemyInitOpen}
      />

      {/* End encounter */}
      <EndEncounterButton campaignId={campaignId} encounterId={encounterId} />
    </div>
  );
}
