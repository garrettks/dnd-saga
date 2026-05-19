'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { useDndStore } from '@/store';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { DieIcon } from '@/components/ui/DieIcon';
import type { DicePrompt } from '@/store';

interface InitiativeEntryProps {
  prompt: DicePrompt;
  campaignId: string;
}

// Prefer the explicit meta.initiativeModifier populated by the backend
// prompt; fall back to parsing the dice string ("1d20+3").
function resolveModifier(prompt: DicePrompt): number {
  const metaMod = prompt.meta?.['initiativeModifier'];
  if (typeof metaMod === 'number') return metaMod;
  const m = prompt.dice.match(/([+-]\d+)$/);
  return m ? parseInt(m[1], 10) : 0;
}

function formatModifier(mod: number): string {
  if (mod === 0) return '+0';
  return mod > 0 ? `+${mod}` : `${mod}`;
}

export function InitiativeEntry({ prompt, campaignId }: InitiativeEntryProps) {
  const { setDicePrompt } = useDndStore();
  const [d20Text, setD20Text] = useState('');

  const encounterId = prompt.encounterId ?? '';
  const combatantId = prompt.combatantId ?? '';
  const modifier = resolveModifier(prompt);

  const d20 = parseInt(d20Text, 10);
  const d20Valid = !isNaN(d20) && d20 >= 1 && d20 <= 20;
  const total = d20Valid ? d20 + modifier : null;

  const mutation = useMutation({
    mutationFn: () =>
      encounters.setInitiative(campaignId, encounterId, combatantId, {
        d20,
        modifier,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
      queryClient.invalidateQueries({ queryKey: queryKeys.party.passives(campaignId) });
      setDicePrompt(null);
    },
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!d20Valid) return;
    mutation.mutate();
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="flex items-center justify-center pb-2">
        <DieIcon dice="1d20" size={72} />
      </div>

      <div className="space-y-2">
        <label className="text-sm font-medium text-foreground">
          Number shown on your d20
        </label>
        <Input
          type="number"
          min={1}
          max={20}
          placeholder="e.g. 14"
          value={d20Text}
          onChange={(e) => setD20Text(e.target.value)}
          className="text-center text-2xl font-bold h-14"
          autoFocus
          inputMode="numeric"
        />
        <p className="text-xs text-muted-foreground text-center">
          Enter 1–20 — the app adds your bonus for you.
        </p>
        {prompt.meta?.inspirationAvailable === true && (
          <p className="text-xs text-amber-300/90 text-center">
            Inspiration will be auto-used for best-of-two when you submit.
          </p>
        )}
      </div>

      <div className="rounded-lg border border-border/70 bg-muted/40 px-4 py-3 text-sm">
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">d20 roll</span>
          <span className="font-mono tabular-nums">{d20Valid ? d20 : '—'}</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">Your bonus</span>
          <span className="font-mono tabular-nums text-sky-400">
            {formatModifier(modifier)}
          </span>
        </div>
        <div className="mt-2 flex items-center justify-between border-t border-border/60 pt-2">
          <span className="font-medium">Initiative total</span>
          <span className="font-mono tabular-nums text-xl font-semibold">
            {total !== null ? total : '—'}
          </span>
        </div>
      </div>

      {mutation.isError && (
        <p className="text-xs text-red-400">
          Failed to set initiative. Try again.
        </p>
      )}

      <Button
        type="submit"
        className="w-full"
        disabled={!d20Valid || mutation.isPending}
      >
        {mutation.isPending
          ? 'Submitting…'
          : total !== null
          ? `Submit initiative (${total})`
          : 'Submit initiative'}
      </Button>
    </form>
  );
}
