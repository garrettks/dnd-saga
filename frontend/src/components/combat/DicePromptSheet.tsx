'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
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
import { DieIcon } from '@/components/ui/DieIcon';
import { InitiativeEntry } from './InitiativeEntry';
import { AttackPrompt } from './AttackPrompt';
import type { EncounterCombatant } from './CombatantCard';
import type { EncounterDetail } from './CombatView';

interface DicePromptSheetProps {
  campaignId?: string;
  combatants?: EncounterCombatant[];
}

function GenericDicePrompt({
  campaignId,
  combatants,
}: {
  campaignId: string;
  combatants: EncounterCombatant[];
}) {
  void combatants;
  const { activeDicePrompt, setDicePrompt } = useDndStore();
  const prompt = activeDicePrompt;
  const [value, setValue] = useState('');
  const [resultText, setResultText] = useState<string | null>(null);

  const encounterId = prompt?.encounterId ?? '';
  const combatantId = prompt?.combatantId ?? '';
  const promptModifier = typeof prompt?.meta?.skillModifier === 'number'
    ? prompt.meta.skillModifier
    : typeof prompt?.meta?.modifier === 'number'
      ? prompt.meta.modifier
      : 0;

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
  const perceptionCheckMutation = useMutation({
    mutationFn: (roll: number) =>
      encounters.perceptionCheck(campaignId, encounterId, combatantId, roll),
    onSuccess: (result) => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
      setResultText(result.success ? 'You notice something useful.' : 'You do not glean new details.');
      setTimeout(() => {
        setResultText(null);
        setDicePrompt(null);
      }, 1000);
    },
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = parseInt(value, 10);
    if (isNaN(parsed)) return;
    const total = parsed + promptModifier;

    if (prompt?.type === 'save' && combatantId && encounterId) {
      deathSaveMutation.mutate(total);
    } else if (prompt?.meta?.kind === 'perception_reveal' && combatantId && encounterId) {
      perceptionCheckMutation.mutate(total);
    } else {
      setDicePrompt(null);
    }
  }

  if (!prompt) return null;

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="flex items-center justify-center pb-2">
        <DieIcon dice={prompt.dice} size={72} />
      </div>
      <div className="space-y-1">
        <label className="text-sm font-medium text-foreground">
          {prompt.label}
        </label>
        <p className="text-xs text-muted-foreground">
          Dice: <span className="font-semibold text-sky-400">{prompt.dice}</span>
        </p>
        {promptModifier !== 0 && (
          <p className="text-xs text-muted-foreground">
            Modifier: <span className="font-semibold text-emerald-400">{promptModifier >= 0 ? `+${promptModifier}` : promptModifier}</span>
            {' '}({value ? `total ${Number(value) + promptModifier}` : 'enter roll'})
          </p>
        )}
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
      {perceptionCheckMutation.isError && (
        <p className="text-xs text-red-400">Failed to submit perception check.</p>
      )}
      {resultText && (
        <p className="text-xs text-emerald-400">{resultText}</p>
      )}

      <Button
        type="submit"
        className="w-full"
        disabled={!value || deathSaveMutation.isPending || perceptionCheckMutation.isPending}
      >
        {deathSaveMutation.isPending || perceptionCheckMutation.isPending ? 'Recording…' : 'Confirm'}
      </Button>
    </form>
  );
}

export function DicePromptSheet({
  campaignId: campaignIdProp,
  combatants: combatantsProp,
}: DicePromptSheetProps = {}) {
  const { activeDicePrompt, setDicePrompt, activeCampaignId, activeEncounterId } =
    useDndStore();

  const campaignId = campaignIdProp ?? activeCampaignId ?? '';
  const encounterId = activeDicePrompt?.encounterId ?? activeEncounterId ?? '';

  const needsEncounter = !combatantsProp && !!encounterId && !!campaignId;
  const { data: encounter } = useQuery<EncounterDetail>({
    queryKey: queryKeys.encounters.detail(campaignId, encounterId),
    queryFn: () =>
      encounters.get(campaignId, encounterId) as Promise<EncounterDetail>,
    enabled: needsEncounter,
  });

  const combatants =
    combatantsProp ?? (encounter?.combatants as EncounterCombatant[] | undefined) ?? [];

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

  if (!campaignId) return null;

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
