'use client';

import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { characters, encounters, type Character } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { EnemySetupStep } from './EnemySetupStep';
import type { EnemyData } from './EnemyRosterSearch';
import { Check, Users, Sword } from 'lucide-react';
import type { EncounterCombatant } from '@/components/combat/CombatView';

interface AddCombatantsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  campaignId: string;
  encounterId: string;
  combatants: EncounterCombatant[];
  /** Called after successful adds so the parent can prompt initiative. */
  onAdded?: (result: {
    addedParty: boolean;
    addedEnemies: boolean;
  }) => void;
}

export function AddCombatantsDialog({
  open,
  onOpenChange,
  campaignId,
  encounterId,
  combatants,
  onAdded,
}: AddCombatantsDialogProps) {
  const [selectedCharacterIds, setSelectedCharacterIds] = useState<Set<string>>(new Set());
  const [enemies, setEnemies] = useState<EnemyData[]>([]);

  const inBattleCharacterIds = useMemo(
    () =>
      new Set(
        combatants
          .map((c) => c.characterId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0)
      ),
    [combatants]
  );

  const { data: party = [], isLoading: partyLoading } = useQuery({
    queryKey: queryKeys.characters.list(campaignId),
    queryFn: () => characters.list(campaignId),
    enabled: open,
  });

  const availableParty = useMemo(
    () => party.filter((c) => !inBattleCharacterIds.has(c.characterId)),
    [party, inBattleCharacterIds]
  );

  function toggleCharacter(characterId: string) {
    setSelectedCharacterIds((prev) => {
      const next = new Set(prev);
      if (next.has(characterId)) next.delete(characterId);
      else next.add(characterId);
      return next;
    });
  }

  function resetAndClose() {
    onOpenChange(false);
    setTimeout(() => {
      setSelectedCharacterIds(new Set());
      setEnemies([]);
    }, 200);
  }

  const addMutation = useMutation({
    mutationFn: async () => {
      const partyIds = [...selectedCharacterIds];
      for (const characterId of partyIds) {
        await encounters.addCombatant(campaignId, encounterId, {
          type: 'player_character',
          characterId,
        });
      }
      for (const e of enemies) {
        await encounters.addCombatant(campaignId, encounterId, {
          name: e.name,
          type: 'enemy' as const,
          hpMax: e.hpMax,
          ac: e.ac,
          initiativeModifier: e.initiativeModifier,
          damageResistances: e.damageResistances,
          damageImmunities: e.damageImmunities,
          damageVulnerabilities: e.damageVulnerabilities,
          profile: e.profile ?? {},
          perceptionDc: e.perceptionDc ?? null,
        });
      }
      return {
        addedParty: partyIds.length > 0,
        addedEnemies: enemies.length > 0,
      };
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
      resetAndClose();
      onAdded?.(result);
    },
  });

  const canSubmit = selectedCharacterIds.size > 0 || enemies.length > 0;

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) resetAndClose(); else onOpenChange(true); }}>
      <DialogContent className="max-w-lg max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add to battle</DialogTitle>
          <DialogDescription>
            Pull in party members who are not yet fighting, or add more enemies mid-combat.
            New combatants roll initiative and join the order when their turn comes up.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-6">
          <section className="space-y-2">
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide flex items-center gap-1.5">
              <Users size={12} className="opacity-70" />
              Party
            </p>
            {partyLoading ? (
              <p className="text-xs text-muted-foreground">Loading party…</p>
            ) : availableParty.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                Everyone in the party is already in this battle.
              </p>
            ) : (
              <div className="space-y-1.5">
                {availableParty.map((c) => (
                  <PartyPickRow
                    key={c.characterId}
                    character={c}
                    selected={selectedCharacterIds.has(c.characterId)}
                    onToggle={() => toggleCharacter(c.characterId)}
                  />
                ))}
              </div>
            )}
          </section>

          <section className="space-y-2">
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide flex items-center gap-1.5">
              <Sword size={12} className="opacity-70" />
              Enemies
            </p>
            <EnemySetupStep campaignId={campaignId} enemies={enemies} onChange={setEnemies} />
          </section>
        </div>

        {addMutation.isError && (
          <p className="text-xs text-red-400 text-center">
            Failed to add combatants. Try again.
          </p>
        )}

        <DialogFooter className="gap-2 pt-2">
          <Button
            variant="outline"
            size="sm"
            onClick={resetAndClose}
            disabled={addMutation.isPending}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            onClick={() => addMutation.mutate()}
            disabled={!canSubmit || addMutation.isPending}
          >
            {addMutation.isPending ? 'Adding…' : 'Add to battle'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PartyPickRow({
  character,
  selected,
  onToggle,
}: {
  character: Character;
  selected: boolean;
  onToggle: () => void;
}) {
  const kindLabel = character.kind === 'companion' ? 'Companion' : 'PC';
  return (
    <button
      type="button"
      onClick={onToggle}
      className={`flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left transition-colors ${
        selected
          ? 'border-amber-500/60 bg-amber-950/30'
          : 'border-zinc-700 bg-zinc-900 hover:border-zinc-500'
      }`}
    >
      <div
        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border ${
          selected ? 'border-amber-400 bg-amber-500/20 text-amber-300' : 'border-zinc-600 text-transparent'
        }`}
      >
        <Check size={12} />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-foreground truncate">{character.name}</p>
        <p className="text-xs text-muted-foreground truncate">
          {character.class} {character.level}
          {character.hpCurrent != null && character.hpMax != null
            ? ` · HP ${character.hpCurrent}/${character.hpMax}`
            : ''}
        </p>
      </div>
      <Badge variant="secondary" className="shrink-0 text-[10px]">
        {kindLabel}
      </Badge>
    </button>
  );
}
