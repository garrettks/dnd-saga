'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { TurnActionSheet } from '@/components/combat/TurnActionSheet';
import { DmEnemyAttackDialog } from './DmEnemyAttackDialog';
import { SkipForward, Swords } from 'lucide-react';
import type { EncounterCombatant } from '@/components/combat/CombatView';

interface Props {
  campaignId: string;
  encounterId: string;
  combatant: EncounterCombatant;
  combatants: EncounterCombatant[];
  onEndTurn: () => void;
  endingTurn?: boolean;
}

// Inline DM-facing panel shown while an enemy or NPC combatant is active.
// Reuses the shared TurnActionSheet for Dodge/Dash/Disengage etc., and routes
// the Attack action into a DM-only attack dialog with explicit target + attack
// pickers (the shared CharacterAttackDialog requires a linked character sheet
// and so can't be used for bare monster stat blocks).
export function DmEnemyActionPanel({
  campaignId,
  encounterId,
  combatant,
  combatants,
  onEndTurn,
  endingTurn,
}: Props) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const [attackOpen, setAttackOpen] = useState(false);
  const [attackSlot, setAttackSlot] = useState<'action' | 'bonus_action' | 'reaction'>('action');

  const label =
    combatant.type === 'npc' ? 'NPC' : combatant.type === 'enemy' ? 'Enemy' : 'Active';

  const actionUsed = combatant.actionUsed ?? false;

  return (
    <section className="rounded-xl border border-red-900/60 bg-red-950/20 p-3 space-y-3">
      <div className="flex items-center gap-3">
        <div className="flex h-9 w-9 items-center justify-center rounded-full bg-red-500/20 text-red-300">
          <Swords size={16} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-red-300">
            {label} Turn
          </p>
          <p className="truncate text-sm font-semibold text-foreground">
            {combatant.name}
          </p>
          {combatant.hpCurrent !== null && combatant.hpMax !== null && (
            <p className="text-xs text-muted-foreground">
              HP {combatant.hpCurrent}/{combatant.hpMax}
              {combatant.hpTemp > 0 ? ` (+${combatant.hpTemp} temp)` : ''}
            </p>
          )}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <Button
          className="bg-red-700 text-white hover:bg-red-600 disabled:bg-zinc-800 disabled:text-zinc-500"
          onClick={() => {
            setAttackSlot('action');
            setAttackOpen(true);
          }}
          disabled={actionUsed}
          title={actionUsed ? 'Action already used this turn' : undefined}
        >
          <Swords size={14} className="mr-1.5" />
          {actionUsed ? 'Attacked' : 'Attack'}
        </Button>
        <Button
          variant="outline"
          className="border-red-800 text-red-200 hover:bg-red-900/40"
          onClick={() => setSheetOpen(true)}
        >
          More…
        </Button>
        <Button
          className="bg-amber-600 text-white hover:bg-amber-500"
          onClick={onEndTurn}
          disabled={endingTurn}
        >
          <SkipForward size={14} className="mr-1.5" />
          {endingTurn ? 'Ending…' : 'End Turn'}
        </Button>
      </div>

      <TurnActionSheet
        campaignId={campaignId}
        encounterId={encounterId}
        combatant={combatant}
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        onEndTurn={() => {
          setSheetOpen(false);
          onEndTurn();
        }}
        endingTurn={endingTurn}
        onAttack={(slot = 'action') => {
          setSheetOpen(false);
          setAttackSlot(slot);
          setAttackOpen(true);
        }}
      />

      <DmEnemyAttackDialog
        campaignId={campaignId}
        encounterId={encounterId}
        attacker={combatant}
        combatants={combatants}
        open={attackOpen}
        actionSlot={attackSlot}
        onOpenChange={setAttackOpen}
      />
    </section>
  );
}
