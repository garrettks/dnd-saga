'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { encounters, skillCheckRequests } from '@/lib/api';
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
  const [d20b, setD20b] = useState('');
  const [spendInspiration, setSpendInspiration] = useState(false);
  const [resultText, setResultText] = useState<string | null>(null);

  const encounterId = prompt?.encounterId ?? '';
  const combatantId = prompt?.combatantId ?? '';
  const promptModifier = typeof prompt?.meta?.skillModifier === 'number'
    ? prompt.meta.skillModifier
    : typeof prompt?.meta?.modifier === 'number'
      ? prompt.meta.modifier
      : 0;

  const dieSides = (() => {
    const m = prompt?.dice?.match(/d(\d+)/i);
    return m ? parseInt(m[1], 10) : 20;
  })();

  const requestId =
    typeof prompt?.meta?.requestId === 'string' ? prompt.meta.requestId : null;
  const characterId =
    typeof prompt?.meta?.characterId === 'string' ? prompt.meta.characterId : null;
  const inspirationAvailable = prompt?.meta?.inspirationAvailable === true;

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

  const skillCheckMutation = useMutation({
    mutationFn: () => {
      const d1 = parseInt(value, 10);
      if (isNaN(d1) || !requestId || !characterId) throw new Error('bad input');
      let d20 = d1;
      let d20FaceValue2: number | undefined;
      if (spendInspiration) {
        const d2 = parseInt(d20b, 10);
        if (isNaN(d2)) throw new Error('second d20');
        d20FaceValue2 = d2;
        d20 = Math.max(d1, d2);
      }
      const total = d20 + promptModifier;
      return skillCheckRequests.submitResult(campaignId, requestId, {
        characterId,
        total,
        d20: d1,
        d20FaceValue2,
        spendInspiration: spendInspiration || undefined,
      });
    },
    onSuccess: (r) => {
      setResultText(r.passed ? 'Success!' : 'Does not meet the DC.');
      queryClient.invalidateQueries({ queryKey: queryKeys.skillCheckRequests.all(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.timeline.all(campaignId) });
      setTimeout(() => {
        setResultText(null);
        setDicePrompt(null);
      }, 1200);
    },
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = parseInt(value, 10);
    if (isNaN(parsed)) return;
    const total = parsed + promptModifier;

    if (
      prompt?.type === 'check' &&
      requestId &&
      characterId &&
      prompt.meta?.skill != null
    ) {
      skillCheckMutation.mutate();
      return;
    }

    if (prompt?.type === 'save' && combatantId && encounterId) {
      deathSaveMutation.mutate(total);
    } else if (prompt?.meta?.kind === 'perception_reveal' && combatantId && encounterId) {
      perceptionCheckMutation.mutate(total);
    } else {
      setDicePrompt(null);
    }
  }

  if (!prompt) return null;

  const isStructuredSkillCheck =
    prompt.type === 'check' && requestId && characterId && prompt.meta?.skill != null;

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
          min={1}
          max={dieSides}
          placeholder={`1–${dieSides}`}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="text-center text-xl font-bold h-12"
          autoFocus
        />
      </div>

      {isStructuredSkillCheck && inspirationAvailable && (
        <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
          <input
            type="checkbox"
            checked={spendInspiration}
            onChange={(e) => {
              setSpendInspiration(e.target.checked);
              if (!e.target.checked) setD20b('');
            }}
            className="h-4 w-4 rounded border-border"
          />
          Spend inspiration for advantage (roll twice, take higher)
        </label>
      )}

      {isStructuredSkillCheck && spendInspiration && (
        <Input
          type="number"
          min={1}
          max={dieSides}
          placeholder={`1–${dieSides}`}
          value={d20b}
          onChange={(e) => setD20b(e.target.value)}
          className="text-center text-lg font-bold h-11"
        />
      )}

      {deathSaveMutation.isError && (
        <p className="text-xs text-red-400">Failed to record save. Try again.</p>
      )}
      {perceptionCheckMutation.isError && (
        <p className="text-xs text-red-400">Failed to submit perception check.</p>
      )}
      {skillCheckMutation.isError && (
        <p className="text-xs text-red-400">Failed to submit check. Verify totals.</p>
      )}
      {resultText && (
        <p className="text-xs text-emerald-400">{resultText}</p>
      )}

      <Button
        type="submit"
        className="w-full"
        disabled={
          !value
          || deathSaveMutation.isPending
          || perceptionCheckMutation.isPending
          || skillCheckMutation.isPending
          || Boolean(isStructuredSkillCheck && spendInspiration && !d20b.trim())
        }
      >
        {deathSaveMutation.isPending || perceptionCheckMutation.isPending || skillCheckMutation.isPending
          ? 'Recording…'
          : 'Confirm'}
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
