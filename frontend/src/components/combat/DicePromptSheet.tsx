'use client';

import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { campaigns, encounters, skillCheckRequests } from '@/lib/api';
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
import type { DicePrompt } from '@/store';

type AdvantageMode = 'none' | 'advantage' | 'disadvantage';

function parseD20BonusFromDice(dice: string): number {
  const m = dice.trim().match(/^1d20([+-]\d+)$/i);
  return m ? parseInt(m[1], 10) : 0;
}

function resolvePromptModifier(prompt: DicePrompt): number {
  if (typeof prompt.meta?.skillModifier === 'number') return prompt.meta.skillModifier;
  if (typeof prompt.meta?.modifier === 'number') return prompt.meta.modifier;
  return parseD20BonusFromDice(prompt.dice ?? '');
}

function isPrimaryD20Roll(dice: string | undefined): boolean {
  return /^1d20([+-]\d+)?$/i.test((dice ?? '').trim());
}

function pickD20(mode: AdvantageMode, a: number, b: number | null): number {
  if (b == null || mode === 'none') return a;
  if (mode === 'disadvantage') return Math.min(a, b);
  return Math.max(a, b);
}

// Character the current initiative prompt is for. Prefer the live roster so a
// renamed combatant stays accurate; fall back to the prompt label
// ("Name — Roll for Initiative") when the encounter hasn't loaded yet.
function initiativeSubjectName(
  prompt: DicePrompt,
  combatants: EncounterCombatant[],
): string | null {
  if (prompt.meta?.kind === 'enemy_initiative') return null;
  if (prompt.combatantId) {
    const match = combatants.find((c) => c.combatantId === prompt.combatantId);
    if (match?.name) return match.name;
  }
  const fromLabel = prompt.label.match(/^(.+?)\s+[—–-]\s+Roll for Initiative$/i);
  return fromLabel?.[1]?.trim() || null;
}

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
  const { activeDicePrompt, setDicePrompt, dicePromptAwaitingDm, setDicePromptAwaitingDm } = useDndStore();
  const qc = useQueryClient();
  const prompt = activeDicePrompt;
  const promptRef = useRef(prompt);
  promptRef.current = prompt;
  const [value, setValue] = useState('');
  const [d20b, setD20b] = useState('');
  const [resultText, setResultText] = useState<string | null>(null);

  function clearPendingPrompt() {
    const pendingId = promptRef.current?.meta?.pendingPromptId;
    if (typeof pendingId === 'string' && pendingId && campaignId) {
      campaigns.clearPendingDicePrompt(campaignId, pendingId).catch(() => {});
      qc.invalidateQueries({ queryKey: ['dice-prompts', 'pending', campaignId] });
    }
  }

  const encounterId = prompt?.encounterId ?? '';
  const combatantId = prompt?.combatantId ?? '';
  const promptModifier = prompt ? resolvePromptModifier(prompt) : 0;

  const dieSides = (() => {
    const m = prompt?.dice?.match(/d(\d+)/i);
    return m ? parseInt(m[1], 10) : 20;
  })();

  const requestId =
    typeof prompt?.meta?.requestId === 'string' ? prompt.meta.requestId : null;
  const characterId =
    typeof prompt?.meta?.characterId === 'string' ? prompt.meta.characterId : null;
  const inspirationAvailable = prompt?.meta?.inspirationAvailable === true;
  const pendingPromptId =
    typeof prompt?.meta?.pendingPromptId === 'string' ? prompt.meta.pendingPromptId : null;

  const isStructuredSkillCheck =
    prompt?.type === 'check' && requestId && characterId && prompt.meta?.skill != null;

  const rawAdv: AdvantageMode = (prompt?.advantage ?? 'none') as AdvantageMode;
  const advantageMode: AdvantageMode = rawAdv;

  const primaryD20 = isPrimaryD20Roll(prompt?.dice);
  const needsTwoD20 =
    primaryD20 &&
    (advantageMode === 'advantage' || advantageMode === 'disadvantage');

  const rollCap = primaryD20 ? Math.min(20, dieSides) : dieSides;

  const isConcentration = prompt?.meta?.kind === 'concentration';
  const conSaveMod =
    typeof prompt?.meta?.conSaveModifier === 'number' ? prompt.meta.conSaveModifier : null;

  const deathSaveMutation = useMutation({
    mutationFn: (roll: number) =>
      encounters.deathSave(campaignId, encounterId, combatantId, roll),
    onSuccess: (result) => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
      if (result.inspirationUsed) {
        queryClient.invalidateQueries({ queryKey: queryKeys.party.passives(campaignId) });
      }
      clearPendingPrompt();
      setDicePrompt(null);
    },
  });

  const concentrationMutation = useMutation({
    mutationFn: (roll: number) =>
      encounters.concentrationSave(campaignId, encounterId, combatantId, roll),
    onSuccess: (result) => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
      if (result.inspirationUsed) {
        queryClient.invalidateQueries({ queryKey: queryKeys.party.passives(campaignId) });
      }
      clearPendingPrompt();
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
      setResultText(
        `${result.success ? 'You notice something useful.' : 'You do not glean new details.'}${
          result.inspirationUsed ? ` Inspiration auto-used${result.inspirationD20 ? ` (rolled ${result.inspirationD20})` : ''}.` : ''
        }`
      );
      if (result.inspirationUsed) {
        queryClient.invalidateQueries({ queryKey: queryKeys.party.passives(campaignId) });
      }
      setTimeout(() => {
        setResultText(null);
        clearPendingPrompt();
        setDicePrompt(null);
      }, 1000);
    },
  });

  const skillCheckMutation = useMutation({
    mutationFn: () => {
      const d1 = parseInt(value, 10);
      if (isNaN(d1) || !requestId || !characterId) throw new Error('bad input');
      let d2: number | undefined;
      if (needsTwoD20) {
        const second = parseInt(d20b, 10);
        if (isNaN(second)) throw new Error('second d20');
        d2 = second;
      }
      const chosen = pickD20(advantageMode, d1, d2 ?? null);
      const total = chosen + promptModifier;
      return skillCheckRequests.submitResult(campaignId, requestId, {
        characterId,
        total,
        d20: d1,
        d20FaceValue2: d2,
        advantage: rawAdv,
      });
    },
    onSuccess: (r) => {
      setResultText(
        `${r.passed ? 'Success!' : 'Does not meet the DC.'}${
          r.inspirationUsed ? ` Inspiration auto-used${r.inspirationD20 ? ` (rolled ${r.inspirationD20})` : ''}.` : ''
        }`
      );
      queryClient.invalidateQueries({ queryKey: queryKeys.skillCheckRequests.all(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.timeline.all(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.party.passives(campaignId) });
      if (characterId) {
        queryClient.invalidateQueries({ queryKey: queryKeys.characters.detail(campaignId, characterId) });
      }
      setTimeout(() => {
        setResultText(null);
        clearPendingPrompt();
        setDicePrompt(null);
      }, 1200);
    },
  });

  const submitResultMutation = useMutation({
    mutationFn: (data: { total: number; d20?: number; d20FaceValue2?: number }) => {
      if (!pendingPromptId) throw new Error('no prompt id');
      return campaigns.submitDicePromptResult(campaignId, pendingPromptId, data);
    },
    onSuccess: (r) => {
      if (r.inspirationUsed) {
        queryClient.invalidateQueries({ queryKey: queryKeys.party.passives(campaignId) });
      }
      setDicePromptAwaitingDm(true);
    },
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!prompt) return;
    const v1 = parseInt(value, 10);
    if (isNaN(v1) || v1 < 1 || v1 > rollCap) return;

    let v2: number | null = null;
    if (needsTwoD20) {
      const p = parseInt(d20b, 10);
      if (isNaN(p) || p < 1 || p > rollCap) return;
      v2 = p;
    }

    const dieFace = primaryD20 ? pickD20(advantageMode, v1, v2) : v1;

    if (
      prompt.type === 'check' &&
      requestId &&
      characterId &&
      prompt.meta?.skill != null
    ) {
      skillCheckMutation.mutate();
      return;
    }

    if (isConcentration && combatantId && encounterId) {
      concentrationMutation.mutate(dieFace);
      return;
    }

    if (prompt.type === 'save' && combatantId && encounterId && !isConcentration) {
      deathSaveMutation.mutate(dieFace);
      return;
    }

    if (prompt.meta?.kind === 'perception_reveal' && combatantId && encounterId) {
      // Backend expects the raw d20 face and applies the skill modifier itself.
      perceptionCheckMutation.mutate(dieFace);
      return;
    }

    const total = dieFace + promptModifier;
    submitResultMutation.mutate({
      total,
      d20: primaryD20 ? v1 : undefined,
      d20FaceValue2: primaryD20 && v2 != null ? v2 : undefined,
    });
  }

  if (!prompt) return null;

  const v1Preview = parseInt(value, 10);
  const v2Preview = parseInt(d20b, 10);
  const previewChosen =
    primaryD20 && needsTwoD20 && !isNaN(v1Preview) && !isNaN(v2Preview)
      ? pickD20(advantageMode, v1Preview, v2Preview)
      : !isNaN(v1Preview)
        ? v1Preview
        : null;
  const previewTotal =
    previewChosen !== null &&
    (!needsTwoD20 || !isNaN(v2Preview)) &&
    !isConcentration &&
    promptModifier !== 0
      ? previewChosen + promptModifier
      : null;
  const previewConTotal =
    isConcentration &&
    previewChosen !== null &&
    (!needsTwoD20 || !isNaN(v2Preview)) &&
    conSaveMod != null
      ? previewChosen + conSaveMod
      : null;

  const firstDieOk =
    value !== '' &&
    !isNaN(v1Preview) &&
    v1Preview >= 1 &&
    v1Preview <= rollCap;
  const secondDieOk =
    !needsTwoD20 ||
    (d20b.trim() !== '' &&
      !isNaN(v2Preview) &&
      v2Preview >= 1 &&
      v2Preview <= rollCap);

  // Show "awaiting DM" state after result submitted
  if (dicePromptAwaitingDm) {
    return (
      <div className="flex flex-col items-center gap-3 py-6 text-center">
        <DieIcon dice={prompt.dice} size={56} />
        <p className="text-sm font-semibold text-foreground">Roll submitted</p>
        {resultText && <p className="text-xs text-amber-300">{resultText}</p>}
        <p className="text-xs text-muted-foreground">Waiting for the DM…</p>
      </div>
    );
  }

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
        {primaryD20 && advantageMode !== 'none' && (
          <p className="text-xs text-amber-300/90">
            {advantageMode === 'advantage'
              ? 'Roll two d20s — use the higher result.'
              : 'Roll two d20s — use the lower result.'}
          </p>
        )}
        {primaryD20 && inspirationAvailable && (
          <p className="text-xs text-amber-300/90">
            Inspiration will be auto-used for best-of-two when you submit.
          </p>
        )}
        {isConcentration && conSaveMod != null && (
          <p className="text-xs text-muted-foreground">
            CON save bonus (added when you submit):{' '}
            <span className="font-semibold text-emerald-400">
              {conSaveMod >= 0 ? `+${conSaveMod}` : conSaveMod}
            </span>
          </p>
        )}
        {!isConcentration && promptModifier !== 0 && (
          <p className="text-xs text-muted-foreground">
            Modifier:{' '}
            <span className="font-semibold text-emerald-400">
              {promptModifier >= 0 ? `+${promptModifier}` : promptModifier}
            </span>
            {previewTotal !== null && (
              <>
                {' '}
                <span className="text-muted-foreground">→ total {previewTotal}</span>
              </>
            )}
          </p>
        )}
        <Input
          type="number"
          min={1}
          max={rollCap}
          placeholder={primaryD20 ? `d20 (1–${rollCap})` : `1–${rollCap}`}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="text-center text-xl font-bold h-12"
          autoFocus
        />
      </div>

      {needsTwoD20 && (
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground">Second d20</label>
          <Input
            type="number"
            min={1}
            max={rollCap}
            placeholder={`1–${rollCap}`}
            value={d20b}
            onChange={(e) => setD20b(e.target.value)}
            className="text-center text-lg font-bold h-11"
          />
        </div>
      )}

      {isConcentration &&
        previewConTotal !== null &&
        typeof prompt.meta?.dc === 'number' && (
          <p className="text-xs text-zinc-400 text-center">
            Check total {previewConTotal} vs DC {prompt.meta.dc as number}
          </p>
        )}

      {deathSaveMutation.isError && (
        <p className="text-xs text-red-400">Failed to record save. Try again.</p>
      )}
      {concentrationMutation.isError && (
        <p className="text-xs text-red-400">Failed to record concentration save. Try again.</p>
      )}
      {perceptionCheckMutation.isError && (
        <p className="text-xs text-red-400">Failed to submit perception check.</p>
      )}
      {skillCheckMutation.isError && (
        <p className="text-xs text-red-400">Failed to submit check. Verify totals.</p>
      )}
      {submitResultMutation.isError && (
        <p className="text-xs text-red-400">Failed to submit roll. Try again.</p>
      )}
      {resultText && (
        <p className="text-xs text-emerald-400">{resultText}</p>
      )}

      <Button
        type="submit"
        className="w-full"
        disabled={
          !firstDieOk
          || !secondDieOk
          || deathSaveMutation.isPending
          || concentrationMutation.isPending
          || perceptionCheckMutation.isPending
          || skillCheckMutation.isPending
          || submitResultMutation.isPending
        }
      >
        {deathSaveMutation.isPending
        || concentrationMutation.isPending
        || perceptionCheckMutation.isPending
        || skillCheckMutation.isPending
        || submitResultMutation.isPending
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
  const { activeDicePrompt, setDicePrompt, activeCampaignId, activeEncounterId, dicePromptAwaitingDm } =
    useDndStore();
  const qc = useQueryClient();
  const activePromptRef = useRef(activeDicePrompt);
  activePromptRef.current = activeDicePrompt;

  function handleClose() {
    // Prevent closing while waiting for the DM to dismiss
    if (dicePromptAwaitingDm) return;

    const pendingId = activePromptRef.current?.meta?.pendingPromptId;
    const cid = campaignIdProp ?? activeCampaignId ?? '';
    if (typeof pendingId === 'string' && pendingId && cid) {
      campaigns.clearPendingDicePrompt(cid, pendingId).catch(() => {});
      qc.invalidateQueries({ queryKey: ['dice-prompts', 'pending', cid] });
    }
    setDicePrompt(null);
  }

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
  const initiativeName =
    activeDicePrompt?.type === 'initiative' && !dicePromptAwaitingDm
      ? initiativeSubjectName(activeDicePrompt, combatants)
      : null;

  function getTitle(): string {
    if (!activeDicePrompt) return '';
    if (dicePromptAwaitingDm) return 'Awaiting DM';
    switch (activeDicePrompt.type) {
      case 'initiative': return 'Roll Initiative';
      case 'attack':     return activeDicePrompt.label || 'Make an Attack';
      case 'save':
        return activeDicePrompt.label || 'Saving throw';
      case 'check':      return activeDicePrompt.label || 'Ability Check';
      case 'custom':     return activeDicePrompt.label || 'Roll Dice';
      default:           return activeDicePrompt.label || 'Roll Dice';
    }
  }

  if (!campaignId) return null;

  return (
    <Sheet open={isOpen} onOpenChange={(open) => { if (!open) handleClose(); }}>
      <SheetContent
        side="bottom"
        className="rounded-t-2xl border-zinc-700 bg-zinc-950 max-h-[90dvh] overflow-y-auto"
      >
        <SheetHeader className="mb-4">
          <SheetTitle className="text-foreground">
            {initiativeName ? (
              <span className="flex flex-col items-center gap-0.5 sm:items-start">
                <span>{initiativeName}</span>
                <span className="text-sm font-medium text-muted-foreground">
                  Roll Initiative
                </span>
              </span>
            ) : (
              getTitle()
            )}
          </SheetTitle>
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
