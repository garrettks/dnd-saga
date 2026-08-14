'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { Button } from '@/components/ui/button';
import { InitiativeStatusPanel } from '@/components/combat/InitiativeStatusPanel';
import {
  isManualInitiativeCombatant,
  isPlayerRolledInitiative,
} from '@/components/combat/initiativeGrouping';
import { EnemyInitiativeDialog } from './EnemyInitiativeDialog';
import { Dices, Send, Users, Swords } from 'lucide-react';
import type { EncounterDetail } from '@/components/combat/CombatView';

interface Props {
  campaignId: string;
  encounterId: string;
  encounter: EncounterDetail;
}

// DM-facing replacement for InitiativePromptLauncher. Rendered by the DM
// panel only while phase === 'rolling_initiative'. It:
//   1) Auto-pings every player's client to roll (once per encounter),
//      including assigned companions.
//   2) Shows InitiativeStatusPanel with inline total overrides (players +
//      manual combatants) so the DM can fix bad/absent rolls before start.
//   3) Exposes a "Roll for enemies" button that opens EnemyInitiativeDialog
//      for d20+mod entry on enemies/NPCs/unassigned companions; submitting
//      there writes every manual roll in one server transaction and — when
//      that fills the last gap — flips the encounter phase to 'active'.
export function RollInitiativePanel({ campaignId, encounterId, encounter }: Props) {
  const [enemyDialogOpen, setEnemyDialogOpen] = useState(false);
  const autoPromptedRef = useRef<string | null>(null);
  const dmUserId = useDndStore((s) => s.currentUser?.userId ?? null);

  const invalidate = () =>
    queryClient.invalidateQueries({
      queryKey: queryKeys.encounters.detail(campaignId, encounterId),
    });

  const promptPlayersMutation = useMutation({
    mutationFn: () => encounters.promptInitiativeAll(campaignId, encounterId),
    onSuccess: invalidate,
  });

  const { pendingPlayers, pendingManual } = useMemo(() => {
    const pendingPlayers: number = encounter.combatants.filter(
      (c) => isPlayerRolledInitiative(c, dmUserId) && c.initiative === null
    ).length;
    const pendingManual: number = encounter.combatants.filter(
      (c) => isManualInitiativeCombatant(c, dmUserId) && c.initiative === null
    ).length;
    return { pendingPlayers, pendingManual };
  }, [encounter.combatants, dmUserId]);

  // Fire the initial player prompts once per encounter so the DM doesn't have
  // to click "Prompt players" on open. If a player hasn't submitted by the
  // time the page reloads, the DM can resend manually via the button below.
  useEffect(() => {
    if (autoPromptedRef.current === encounterId) return;
    autoPromptedRef.current = encounterId;
    if (pendingPlayers > 0) promptPlayersMutation.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [encounterId]);

  return (
    <section className="space-y-4 rounded-xl border border-amber-800/60 bg-amber-950/20 p-4">
      <header className="flex items-center gap-3">
        <Swords size={18} className="text-amber-300" />
        <div className="flex-1">
          <h2 className="text-sm font-semibold text-amber-200">
            Starting Combat
          </h2>
          <p className="text-xs text-amber-100/70">
            Combat begins automatically once everyone has rolled initiative.
            Pending: {pendingPlayers} player
            {pendingPlayers === 1 ? '' : 's'} · {pendingManual} manual.
          </p>
        </div>
      </header>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Button
          variant="outline"
          className="border-amber-700 text-amber-200 hover:bg-amber-900/30"
          onClick={() => promptPlayersMutation.mutate()}
          disabled={promptPlayersMutation.isPending}
        >
          <Send size={14} className="mr-1.5" />
          {promptPlayersMutation.isPending
            ? 'Sending…'
            : pendingPlayers > 0
            ? `Re-prompt ${pendingPlayers} player${pendingPlayers === 1 ? '' : 's'}`
            : 'Re-prompt all players'}
        </Button>
        <Button
          className="bg-amber-600 text-white hover:bg-amber-500"
          onClick={() => setEnemyDialogOpen(true)}
        >
          <Dices size={14} className="mr-1.5" />
          {pendingManual > 0
            ? `Roll for ${pendingManual} manual combatant${pendingManual === 1 ? '' : 's'}`
            : 'Edit manual rolls'}
        </Button>
      </div>

      <div className="rounded-lg border border-amber-900/50 bg-zinc-950/40 p-3">
        <InitiativeStatusPanel
          combatants={encounter.combatants}
          editContext={{
            campaignId,
            encounterId,
            onSaved: invalidate,
          }}
        />
      </div>

      {pendingPlayers > 0 && (
        <p className="flex items-center gap-1.5 text-xs text-amber-100/70">
          <Users size={12} />
          Battle begins as soon as the last initiative is submitted. You can
          enter or override a player&apos;s total above if they&apos;re absent
          or rolled wrong.
        </p>
      )}

      <EnemyInitiativeDialog
        campaignId={campaignId}
        encounterId={encounterId}
        combatants={encounter.combatants}
        dmUserId={dmUserId}
        open={enemyDialogOpen}
        onOpenChange={setEnemyDialogOpen}
      />
    </section>
  );
}
