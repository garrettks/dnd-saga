'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { useDndStore } from '@/store';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import type { DicePrompt } from '@/store';

interface InitiativeEntryProps {
  prompt: DicePrompt;
  campaignId: string;
}

// Parse modifier label from dice string like "1d20+3" → "+3"
function parseModifier(dice: string): string {
  const match = dice.match(/[+-]\d+$/);
  return match ? match[0] : '';
}

export function InitiativeEntry({ prompt, campaignId }: InitiativeEntryProps) {
  const { setDicePrompt } = useDndStore();
  const [value, setValue] = useState('');

  const encounterId = prompt.encounterId ?? '';
  const combatantId = prompt.combatantId ?? '';
  const modifier = parseModifier(prompt.dice);

  const mutation = useMutation({
    mutationFn: (initiative: number) =>
      encounters.setInitiative(campaignId, encounterId, combatantId, initiative),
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
    mutation.mutate(parsed);
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-1">
        <label className="text-sm font-medium text-foreground">
          Initiative Total
        </label>
        {modifier && (
          <p className="text-xs text-muted-foreground">
            Your modifier is{' '}
            <span className="font-semibold text-sky-400">{modifier}</span>. Enter
            your d20 roll plus modifier.
          </p>
        )}
        <Input
          type="number"
          placeholder="e.g. 14"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="text-center text-xl font-bold h-12"
          autoFocus
        />
      </div>

      {mutation.isError && (
        <p className="text-xs text-red-400">Failed to set initiative. Try again.</p>
      )}

      <Button
        type="submit"
        className="w-full"
        disabled={!value || mutation.isPending}
      >
        {mutation.isPending ? 'Setting…' : 'Confirm Initiative'}
      </Button>
    </form>
  );
}
