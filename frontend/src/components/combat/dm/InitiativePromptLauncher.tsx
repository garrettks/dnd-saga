'use client';

import { useState, useMemo, useRef, useEffect } from 'react';
import { useMutation } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DieIcon } from '@/components/ui/DieIcon';
import { Dices } from 'lucide-react';
import {
  initiativeTypeLabel,
  isManualInitiativeCombatant,
  isPlayerRolledInitiative,
} from '@/components/combat/initiativeGrouping';
import type { EncounterDetail, EncounterCombatant } from '@/components/combat/CombatView';

interface Props {
  campaignId: string;
  encounterId: string;
  encounter: EncounterDetail;
}

export function InitiativePromptLauncher({
  campaignId,
  encounterId,
  encounter,
}: Props) {
  const [lastSent, setLastSent] = useState<number | null>(null);
  const dmUserId = useDndStore((s) => s.currentUser?.userId ?? null);

  const { playerCombatants, enemyCombatants } = useMemo(() => {
    const players: EncounterCombatant[] = [];
    const enemies: EncounterCombatant[] = [];
    for (const c of encounter.combatants) {
      if (isPlayerRolledInitiative(c, dmUserId)) players.push(c);
      else if (isManualInitiativeCombatant(c, dmUserId)) enemies.push(c);
    }
    return { playerCombatants: players, enemyCombatants: enemies };
  }, [encounter.combatants, dmUserId]);

  const missingPlayers = playerCombatants.filter(
    (c) => c.initiative === null || c.initiative === undefined
  );
  const missingEnemies = enemyCombatants.filter(
    (c) => c.initiative === null || c.initiative === undefined
  );

  const invalidate = () =>
    queryClient.invalidateQueries({
      queryKey: queryKeys.encounters.detail(campaignId, encounterId),
    });

  const promptMutation = useMutation({
    mutationFn: () => encounters.promptInitiativeAll(campaignId, encounterId),
    onSuccess: (res) => {
      setLastSent(res.sent);
      invalidate();
    },
  });

  if (playerCombatants.length === 0 && enemyCombatants.length === 0) return null;

  return (
    <section className="rounded-lg border border-amber-800/60 bg-amber-950/20 p-3 space-y-3">
      <div className="flex items-center gap-2">
        <DieIcon dice="1d20" size={36} />
        <div className="flex-1">
          <p className="text-sm font-semibold text-amber-200">Initiative</p>
          <p className="text-xs text-amber-100/70">
            {missingPlayers.length === 0 && missingEnemies.length === 0
              ? 'All combatants have initiative set.'
              : `${missingPlayers.length} player${
                  missingPlayers.length === 1 ? '' : 's'
                } · ${missingEnemies.length} enem${
                  missingEnemies.length === 1 ? 'y' : 'ies'
                }/NPC${missingEnemies.length === 1 ? '' : 's'} still need rolls.`}
          </p>
        </div>
      </div>

      {/* Players — prompted to roll on their own clients */}
      {playerCombatants.length > 0 && (
        <div className="space-y-1.5">
          <Button
            size="sm"
            variant="outline"
            className="w-full border-amber-700 text-amber-200 hover:bg-amber-900/30"
            onClick={() => promptMutation.mutate()}
            disabled={promptMutation.isPending}
          >
            <Dices size={14} className="mr-1.5" />
            {promptMutation.isPending
              ? 'Sending…'
              : missingPlayers.length > 0
                ? `Prompt ${missingPlayers.length} player${
                    missingPlayers.length === 1 ? '' : 's'
                  } to roll`
                : 'Re-prompt all players'}
          </Button>
          {promptMutation.isError && (
            <p className="text-xs text-red-400">Failed to send initiative prompts.</p>
          )}
          {lastSent != null && !promptMutation.isPending && !promptMutation.isError && (
            <p className="text-xs text-amber-100/70">
              Sent to {lastSent} player{lastSent === 1 ? '' : 's'}.
            </p>
          )}
        </div>
      )}

      {/* Enemies / NPCs / unassigned companions — DM enters each roll manually */}
      {enemyCombatants.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-[11px] font-medium text-amber-100/70 uppercase tracking-wide">
            Enemy &amp; Manual Initiative
          </p>
          <div className="space-y-1.5 rounded-md border border-amber-800/50 bg-zinc-950/40 p-2">
            {enemyCombatants.map((c) => (
              <ManualInitiativeRow
                key={c.combatantId}
                combatant={c}
                campaignId={campaignId}
                encounterId={encounterId}
                onSaved={invalidate}
              />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

interface ManualInitiativeRowProps {
  combatant: EncounterCombatant;
  campaignId: string;
  encounterId: string;
  onSaved: () => void;
}

function ManualInitiativeRow({
  combatant,
  campaignId,
  encounterId,
  onSaved,
}: ManualInitiativeRowProps) {
  const [value, setValue] = useState(
    combatant.initiative != null ? String(combatant.initiative) : ''
  );
  const lastSynced = useRef(combatant.initiative ?? null);

  // Keep the input in sync if initiative is updated elsewhere (e.g. via the
  // inline edit in DmCombatantRow). Only overwrite when the server value
  // actually changed, so we don't clobber an in-progress edit.
  useEffect(() => {
    if (combatant.initiative !== lastSynced.current) {
      lastSynced.current = combatant.initiative ?? null;
      setValue(combatant.initiative != null ? String(combatant.initiative) : '');
    }
  }, [combatant.initiative]);

  const mutation = useMutation({
    mutationFn: (initiative: number) =>
      encounters.setInitiative(campaignId, encounterId, combatant.combatantId, { initiative }),
    onSuccess: () => {
      onSaved();
    },
  });

  const modifier = combatant.initiativeModifier ?? 0;
  const modifierLabel = `${modifier >= 0 ? '+' : ''}${modifier}`;

  function commit() {
    const parsed = parseInt(value, 10);
    if (Number.isNaN(parsed)) return;
    if (parsed === combatant.initiative) return;
    mutation.mutate(parsed);
  }

  return (
    <div className="flex items-center gap-2">
      <div className="flex-1 min-w-0">
        <p className="text-xs text-amber-50 truncate">{combatant.name}</p>
        <p className="text-[10px] text-amber-100/60">
          {initiativeTypeLabel(combatant)} · mod {modifierLabel}
        </p>
      </div>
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
        className="w-16 h-7 text-center text-xs font-semibold"
        placeholder="—"
      />
    </div>
  );
}
