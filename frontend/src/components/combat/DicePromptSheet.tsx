'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { useDndStore } from '@/store';
import { queryClient, queryKeys } from '@/lib/queryClient';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InitiativeEntry } from './InitiativeEntry';
import { AttackPrompt } from './AttackPrompt';
import type { EncounterCombatant } from './CombatantCard';

interface DicePromptSheetProps {
  campaignId: string;
  combatants: EncounterCombatant[];
}

function GenericDicePrompt({
  campaignId,
  combatants,
}: {
  campaignId: string;
  combatants: EncounterCombatant[];
}) {
  const { activeDicePrompt, setDicePrompt } = useDndStore();
  const prompt = activeDicePrompt;
  const [value, setValue] = useState('');

  const encounterId = prompt?.encounterId ?? '';
  const combatantId = prompt?.combatantId ?? '';

  const deathSaveMutation = useMutation({
    mutationFn: (roll: number) =>
      encounters.deathSave(campaignId, encounterId, combatantId, roll),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
      setDicePrompt(null);
    },
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = parseInt(value, 10);
    if (isNaN(parsed)) return;

    if (prompt?.type === 'save' && combatantId && encounterId) {
      deathSaveMutation.mutate(parsed);
    } else {
      // For 'check' / 'custom': just close after showing result
      setDicePrompt(null);
    }
  }

  if (!prompt) return null;

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-1">
        <label className="text-sm font-medium text-foreground">
          {prompt.label}
        </label>
        <p className="text-xs text-muted-foreground">
          Dice: <span className="font-semibold text-sky-400">{prompt.dice}</span>
        </p>
        <Input
          type="number"
          placeholder="Enter roll result"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="text-center text-xl font-bold h-12"
          autoFocus
        />
      </div>

      {deathSaveMutation.isError && (
        <p className="text-xs text-red-400">Failed to record save. Try again.</p>
      )}

      <Button
        type="submit"
        className="w-full"
        disabled={!value || deathSaveMutation.isPending}
      >
        {deathSaveMutation.isPending ? 'Recording…' : 'Confirm'}
      </Button>
    </form>
  );
}

export function DicePromptSheet({ campaignId, combatants }: DicePromptSheetProps) {
  const { activeDicePrompt, setDicePrompt } = useDndStore();

  const isOpen = activeDicePrompt !== null;

  function getTitle(): string {
    if (!activeDicePrompt) return '';
    switch (activeDicePrompt.type) {
      case 'initiative': return 'Roll Initiative';
      case 'attack':     return activeDicePrompt.label || 'Make an Attack';
      case 'save':       return 'Death Saving Throw';
      case 'check':      return activeDicePrompt.label || 'Ability Check';
      case 'custom':     return activeDicePrompt.label || 'Roll Dice';
      default:           return activeDicePrompt.label || 'Roll Dice';
    }
  }

  return (
    <Sheet open={isOpen} onOpenChange={(open) => { if (!open) setDicePrompt(null); }}>
      <SheetContent
        side="bottom"
        className="rounded-t-2xl border-zinc-700 bg-zinc-950 max-h-[90vh] overflow-y-auto"
      >
        <SheetHeader className="mb-4">
          <SheetTitle className="text-foreground">{getTitle()}</SheetTitle>
        </SheetHeader>

        {activeDicePrompt?.type === 'initiative' && (
          <InitiativeEntry prompt={activeDicePrompt} campaignId={campaignId} />
        )}

        {activeDicePrompt?.type === 'attack' && (
          <AttackPrompt
            prompt={activeDicePrompt}
            campaignId={campaignId}
            combatants={combatants}
          />
        )}

        {(activeDicePrompt?.type === 'save' ||
          activeDicePrompt?.type === 'check' ||
          activeDicePrompt?.type === 'custom') && (
          <GenericDicePrompt campaignId={campaignId} combatants={combatants} />
        )}
      </SheetContent>
    </Sheet>
  );
}
