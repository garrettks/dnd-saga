'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { encounters, characters } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  Swords,
  Footprints,
  Eye,
  Hand,
  Shield,
  Zap,
  SkipForward,
  HelpCircle,
  Target,
  Wand2,
  Skull,
  Sparkles,
} from 'lucide-react';
import type { EncounterCombatant } from '@/components/combat/CombatantCard';
import type { CustomAction } from '@/lib/api';
import { DeathSaveTracker } from '@/components/combat/DeathSaveTracker';
import { describeCustomAction } from '@/components/combat/UseCustomActionDialog';

interface Props {
  campaignId: string;
  encounterId: string;
  combatant: EncounterCombatant;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEndTurn: () => void;
  endingTurn?: boolean;
  /** Shown under the title when this turn follows another combatant you control. */
  turnNote?: string;
  onAttack?: (slot?: 'action' | 'bonus_action' | 'reaction') => void;
  onCastSpell?: (slot?: 'action' | 'bonus_action') => void;
  onUseItem?: () => void;
  /** DM-authored actions from the character profile. */
  onCustomAction?: (action: CustomAction) => void;
}

type ActionSlot = 'action' | 'bonus_action' | 'reaction' | 'movement' | 'free' | 'legendary';

type LucideIcon = React.ComponentType<{ size?: number | string; className?: string }>;

interface ActionDef {
  kind: string;
  label: string;
  description: string;
  slot: ActionSlot;
  icon: LucideIcon;
  // Returns a reason string if this combatant can't perform the action;
  // undefined means "allowed". Used to filter or dim buttons per-combatant.
  requires?: (c: EncounterCombatant) => string | undefined;
  onSelect?: () => void;
}

function requiresSpells(c: EncounterCombatant): string | undefined {
  if (c.capabilities?.canCastSpells) return undefined;
  return 'No spells known';
}

function requiresItems(c: EncounterCombatant): string | undefined {
  if (c.capabilities?.hasUsableItems) return undefined;
  return 'No usable items';
}

// Core 5e action catalog. Attack/Cast a Spell use existing prompts; others
// log the action and let the DM narrate the result.
const ACTION_CATALOG: ActionDef[] = [
  {
    kind: 'attack',
    label: 'Attack',
    description: 'Make one or more melee or ranged attacks.',
    slot: 'action',
    icon: Swords,
  },
  {
    kind: 'cast_spell',
    label: 'Cast a Spell',
    description: 'Use a spell with a casting time of 1 action.',
    slot: 'action',
    icon: Wand2,
    requires: requiresSpells,
  },
  {
    kind: 'dash',
    label: 'Dash',
    description: 'Gain extra movement equal to your speed.',
    slot: 'action',
    icon: Footprints,
  },
  {
    kind: 'disengage',
    label: 'Disengage',
    description: 'Your movement doesn\u2019t provoke opportunity attacks.',
    slot: 'action',
    icon: Shield,
  },
  {
    kind: 'dodge',
    label: 'Dodge',
    description: 'Attacks against you have disadvantage until your next turn.',
    slot: 'action',
    icon: Shield,
  },
  {
    kind: 'help',
    label: 'Help',
    description: 'Give an ally advantage on their next ability check or attack.',
    slot: 'action',
    icon: HelpCircle,
  },
  {
    kind: 'hide',
    label: 'Hide',
    description: 'Make a Stealth check to become hidden.',
    slot: 'action',
    icon: Eye,
  },
  {
    kind: 'ready',
    label: 'Ready',
    description: 'Prepare an action to trigger on a reaction.',
    slot: 'action',
    icon: Target,
  },
  {
    kind: 'search',
    label: 'Search',
    description: 'Devote attention to finding something.',
    slot: 'action',
    icon: Eye,
  },
  {
    kind: 'use_item',
    label: 'Use Item',
    description: 'Drink a potion or consume an item from inventory.',
    slot: 'action',
    icon: Hand,
    requires: requiresItems,
  },
  {
    kind: 'use_object',
    label: 'Use an Object',
    description: 'Interact with a second object or a complex one.',
    slot: 'action',
    icon: Hand,
  },
];

const BONUS_ACTIONS: ActionDef[] = [
  {
    kind: 'bonus_attack',
    label: 'Off-hand Attack',
    description: 'Two-weapon fighting bonus attack.',
    slot: 'bonus_action',
    icon: Swords,
  },
  {
    kind: 'bonus_spell',
    label: 'Bonus Spell',
    description: 'A spell with casting time 1 bonus action.',
    slot: 'bonus_action',
    icon: Wand2,
    requires: requiresSpells,
  },
];

function SlotPill({
  label,
  used,
  className = '',
}: {
  label: string;
  used: boolean;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] uppercase tracking-wide border ${
        used
          ? 'border-zinc-700 bg-zinc-900 text-zinc-500 line-through'
          : 'border-emerald-700 bg-emerald-950 text-emerald-300'
      } ${className}`}
    >
      {label}
    </span>
  );
}

function CustomActionButton({
  action,
  slotUsed,
  busy,
  spellSlots,
  onSelect,
}: {
  action: CustomAction;
  slotUsed: boolean;
  busy: boolean;
  spellSlots: Record<string, number> | null;
  onSelect: () => void;
}) {
  const usesLeft = action.usesMax != null ? action.usesRemaining ?? 0 : null;
  const spellLevel = action.spellName ? action.spellLevel ?? 0 : 0;
  const hasSlot =
    spellLevel === 0 ||
    Object.entries(spellSlots ?? {}).some(
      ([level, count]) => Number(level) >= spellLevel && (count ?? 0) > 0
    );
  const reason = usesLeft === 0 ? 'No uses left' : !hasSlot ? 'No spell slots' : null;
  const disabled = slotUsed || busy || !!reason;
  const summary = describeCustomAction(action);
  const accent = action.actionSlot === 'bonus_action' ? 'hover:border-sky-500' : 'hover:border-amber-500';
  return (
    <button
      disabled={disabled}
      onClick={onSelect}
      className={`text-left rounded-lg border p-2 transition-colors ${
        disabled
          ? 'border-zinc-800 bg-zinc-900/40 text-zinc-600 cursor-not-allowed'
          : `border-sky-900/70 bg-sky-950/20 text-foreground ${accent}`
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium text-sm min-w-0">
          <Sparkles size={14} className="shrink-0" />
          <span className="truncate">{action.name}</span>
        </div>
        {usesLeft !== null && (
          <span className="text-[11px] text-sky-300 shrink-0">
            {usesLeft}/{action.usesMax}
          </span>
        )}
      </div>
      <p className="text-[11px] text-zinc-400 mt-0.5 line-clamp-2">
        {reason ?? (summary || action.description || 'Custom action')}
      </p>
    </button>
  );
}

export function TurnActionSheet({
  campaignId,
  encounterId,
  combatant,
  open,
  onOpenChange,
  onEndTurn,
  endingTurn,
  turnNote,
  onAttack,
  onCastSpell,
  onUseItem,
  onCustomAction,
}: Props) {
  const [movementFt, setMovementFt] = useState('');
  const { setDicePrompt } = useDndStore();

  const isDowned =
    combatant.hpCurrent !== null && combatant.hpCurrent <= 0 && !combatant.isDefeated;
  const isStabilized = isDowned && combatant.deathSaves.successes >= 3;

  const logAction = useMutation({
    mutationFn: (data: Parameters<typeof encounters.logTurnAction>[3]) =>
      encounters.logTurnAction(campaignId, encounterId, combatant.combatantId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
    },
  });

  const actionUsed = combatant.actionUsed ?? false;
  const bonusUsed = combatant.bonusActionUsed ?? false;
  const reactionUsed = combatant.reactionUsed ?? false;
  const speedFt = combatant.speedFt ?? 30;
  const movementUsed = combatant.movementUsedFt ?? 0;
  const movementRemaining = Math.max(0, speedFt - movementUsed);

  const charQ = useQuery({
    queryKey: queryKeys.characters.detail(campaignId, combatant.characterId ?? ''),
    queryFn: () => characters.get(campaignId, combatant.characterId!),
    enabled: !!combatant.characterId,
    staleTime: 10_000,
  });
  const spellSlots = charQ.data?.spellSlots ?? null;
  const spellSlotsMax = charQ.data?.spellSlotsMax ?? null;
  const customActions = onCustomAction ? charQ.data?.customActions ?? [] : [];
  const customMainActions = customActions.filter((a) => a.actionSlot === 'action');
  const customBonusActions = customActions.filter((a) => a.actionSlot === 'bonus_action');

  // Features with uses remaining that have a known slug (registered in the registry)
  const activatableFeatures = (charQ.data?.features ?? []).filter(
    (f) => f.slug && (f.usesRemaining ?? 0) > 0
  );

  const activateFeature = useMutation({
    mutationFn: (data: { featureSlug: string; healingDice?: number[] }) =>
      encounters.activateFeature(campaignId, encounterId, combatant.combatantId, {
        featureSlug: data.featureSlug,
        healingDice: data.healingDice,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
      queryClient.invalidateQueries({
        queryKey: queryKeys.characters.detail(campaignId, combatant.characterId ?? ''),
      });
    },
  });
  const hasSpellSlots = spellSlotsMax != null &&
    Object.values(spellSlotsMax).some((v) => (v as number) > 0);

  function selectAction(def: ActionDef) {
    if ((def.kind === 'attack' || def.kind === 'bonus_attack') && onAttack) {
      onAttack(def.slot as 'action' | 'bonus_action' | 'reaction');
      // Action slot is consumed by CharacterAttackDialog once the attack
      // finishes (damage applied, or Finish Attack on all misses). Opening
      // the dialog and closing mid-flow must not burn the action.
      return;
    }
    if ((def.kind === 'cast_spell' || def.kind === 'bonus_spell') && onCastSpell) {
      onCastSpell(def.slot as 'action' | 'bonus_action');
      // Slot consumption is tracked on the cast-spell endpoint; skip the
      // generic turn-action log so we don't double-count the Action.
      return;
    }
    if (def.kind === 'use_item' && onUseItem) {
      onUseItem();
      // use-item endpoint handles its own side effects; skip generic log.
      return;
    }
    logAction.mutate({ actionSlot: def.slot, actionKind: def.kind });
  }

  function logMovement() {
    const amount = parseInt(movementFt, 10);
    if (isNaN(amount) || amount <= 0) return;
    logAction.mutate({
      actionSlot: 'movement',
      actionKind: 'move',
      movementFt: amount,
    });
    setMovementFt('');
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className="rounded-t-2xl border-zinc-700 bg-zinc-950 max-h-[90dvh] overflow-y-auto"
      >
        <SheetHeader className="mb-3">
          <SheetTitle className="text-foreground">
            {combatant.name}&apos;s Turn
          </SheetTitle>
          {turnNote && (
            <p className="text-sm text-emerald-200/90">{turnNote}</p>
          )}
        </SheetHeader>

        <div className="space-y-4">
          {isDowned ? (
            <>
              {/* Death saving throw panel */}
              <div className="rounded-lg border border-red-900 bg-red-950/30 p-4 space-y-4">
                <div className="flex items-center gap-2 text-red-400">
                  <Skull size={16} />
                  <span className="text-sm font-semibold">
                    {isStabilized ? 'Stabilized' : 'Unconscious — Death Saving Throw'}
                  </span>
                </div>
                <DeathSaveTracker deathSaves={combatant.deathSaves} />
                {!isStabilized && (
                  <Button
                    className="w-full bg-red-700 hover:bg-red-600 text-white font-semibold"
                    onClick={() =>
                      setDicePrompt({
                        type: 'save',
                        label: 'Death Saving Throw',
                        dice: '1d20',
                        advantage: 'none',
                        encounterId,
                        combatantId: combatant.combatantId,
                      })
                    }
                  >
                    Roll Death Save (d20)
                  </Button>
                )}
              </div>

              {/* End turn */}
              <Button
                className="w-full bg-amber-600 hover:bg-amber-500 text-white font-semibold"
                onClick={onEndTurn}
                disabled={endingTurn}
              >
                <SkipForward size={14} className="mr-1.5" />
                {endingTurn ? 'Ending…' : `End ${combatant.name}'s turn`}
              </Button>
            </>
          ) : (
            <>
              {/* Action economy summary */}
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/50 p-2">
                <SlotPill label="Action" used={actionUsed} />
                <SlotPill label="Bonus" used={bonusUsed} />
                <SlotPill label="Reaction" used={reactionUsed} />
                <span className="ml-auto text-xs text-zinc-400">
                  Move {movementRemaining}/{speedFt}ft
                </span>
              </div>

              {/* Spell slot summary */}
              {hasSpellSlots && spellSlots && spellSlotsMax && (
                <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-violet-400 mb-1.5">
                    Spell Slots
                  </p>
                  <div className="flex flex-wrap gap-x-3 gap-y-1">
                    {Object.entries(spellSlotsMax)
                      .filter(([, max]) => (max as number) > 0)
                      .sort(([a], [b]) => parseInt(a) - parseInt(b))
                      .map(([level, max]) => {
                        const current = spellSlots[level] ?? 0;
                        const empty = current === 0;
                        return (
                          <span
                            key={level}
                            className={`text-xs ${empty ? 'text-zinc-600 line-through' : 'text-violet-300'}`}
                          >
                            {level === '1' ? '1st' : level === '2' ? '2nd' : level === '3' ? '3rd' : `${level}th`}: {current}/{max as number}
                          </span>
                        );
                      })}
                  </div>
                </div>
              )}

              {/* Actions */}
              <section>
                <p className={`text-xs font-semibold uppercase tracking-wide mb-2 ${actionUsed ? 'text-zinc-500' : 'text-amber-300'}`}>
                  Action {actionUsed && '(used)'}
                </p>
                <div className="grid grid-cols-2 gap-2">
                  {ACTION_CATALOG.filter(
                    (def) => !def.requires || def.requires(combatant) === undefined
                  ).map((def) => {
                    const Icon = def.icon;
                    const disabled = actionUsed || logAction.isPending;
                    return (
                      <button
                        key={def.kind}
                        disabled={disabled}
                        onClick={() => selectAction(def)}
                        className={`text-left rounded-lg border p-2 transition-colors ${
                          disabled
                            ? 'border-zinc-800 bg-zinc-900/40 text-zinc-600 cursor-not-allowed'
                            : 'border-zinc-700 bg-zinc-900 text-foreground hover:border-amber-500'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 font-medium text-sm">
                          <Icon size={14} />
                          {def.label}
                        </div>
                        <p className="text-[11px] text-zinc-400 mt-0.5 line-clamp-2">
                          {def.description}
                        </p>
                      </button>
                    );
                  })}
                  {customMainActions.map((action) => (
                    <CustomActionButton
                      key={action.id}
                      action={action}
                      slotUsed={actionUsed}
                      busy={logAction.isPending}
                      spellSlots={spellSlots}
                      onSelect={() => onCustomAction?.(action)}
                    />
                  ))}
                </div>
              </section>

              {/* Bonus actions */}
              <section>
                <p className={`text-xs font-semibold uppercase tracking-wide mb-2 ${bonusUsed ? 'text-zinc-500' : 'text-sky-300'}`}>
                  Bonus Action {bonusUsed && '(used)'}
                </p>
                <div className="grid grid-cols-1 gap-2">
                  {BONUS_ACTIONS.filter(
                    (def) => !def.requires || def.requires(combatant) === undefined
                  ).map((def) => {
                    const Icon = def.icon;
                    const disabled = bonusUsed || logAction.isPending;
                    return (
                      <button
                        key={def.kind}
                        disabled={disabled}
                        onClick={() => selectAction(def)}
                        className={`text-left rounded-lg border p-2 transition-colors ${
                          disabled
                            ? 'border-zinc-800 bg-zinc-900/40 text-zinc-600 cursor-not-allowed'
                            : 'border-zinc-700 bg-zinc-900 text-foreground hover:border-sky-500'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 font-medium text-sm">
                          <Icon size={14} />
                          {def.label}
                        </div>
                        <p className="text-[11px] text-zinc-400 mt-0.5">{def.description}</p>
                      </button>
                    );
                  })}
                  {customBonusActions.map((action) => (
                    <CustomActionButton
                      key={action.id}
                      action={action}
                      slotUsed={bonusUsed}
                      busy={logAction.isPending}
                      spellSlots={spellSlots}
                      onSelect={() => onCustomAction?.(action)}
                    />
                  ))}
                </div>
              </section>

              {/* Class Features (dynamic, from character sheet) */}
              {activatableFeatures.length > 0 && (
                <section>
                  <p className={`text-xs font-semibold uppercase tracking-wide mb-2 ${bonusUsed ? 'text-zinc-500' : 'text-amber-400'}`}>
                    Class Features {bonusUsed && '(bonus used)'}
                  </p>
                  <div className="grid grid-cols-1 gap-2">
                    {activatableFeatures.map((f) => {
                      const isSecondWind = f.slug === 'second-wind';
                      const disabled = bonusUsed || activateFeature.isPending || logAction.isPending;
                      return (
                        <button
                          key={f.slug}
                          disabled={disabled}
                          onClick={() => {
                            if (isSecondWind) {
                              setDicePrompt({
                                type: 'custom',
                                label: `Second Wind — roll 1d10`,
                                dice: '1d10',
                                advantage: 'none',
                                meta: { kind: 'second_wind', featureSlug: 'second-wind', combatantId: combatant.combatantId },
                              });
                            } else {
                              activateFeature.mutate({ featureSlug: f.slug! });
                              logAction.mutate({ actionSlot: 'bonus_action', actionKind: `use_${f.slug}` });
                            }
                          }}
                          className={`text-left rounded-lg border p-2 transition-colors ${
                            disabled
                              ? 'border-zinc-800 bg-zinc-900/40 text-zinc-600 cursor-not-allowed'
                              : 'border-amber-800 bg-amber-950/40 text-amber-200 hover:border-amber-500'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-1.5 font-medium text-sm">
                              <Zap size={14} />
                              {f.name ?? f.slug}
                            </div>
                            <span className="text-[11px] text-amber-500">{f.usesRemaining}/{f.usesMax}</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Movement */}
              <section>
                <p className="text-xs font-semibold uppercase tracking-wide mb-2 text-emerald-300">
                  Movement ({movementRemaining}/{speedFt}ft remaining)
                </p>
                <div className="flex gap-2">
                  <Input
                    type="number"
                    min={0}
                    max={speedFt}
                    value={movementFt}
                    onChange={(e) => setMovementFt(e.target.value)}
                    placeholder="feet"
                    className="h-9"
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={logMovement}
                    disabled={!movementFt || logAction.isPending || movementRemaining === 0}
                  >
                    <Footprints size={14} className="mr-1" />
                    Log Move
                  </Button>
                </div>
              </section>

              {/* End turn */}
              <Button
                className="w-full bg-amber-600 hover:bg-amber-500 text-white font-semibold"
                onClick={onEndTurn}
                disabled={endingTurn}
              >
                <SkipForward size={14} className="mr-1.5" />
                {endingTurn ? 'Ending…' : `End ${combatant.name}'s turn`}
              </Button>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
