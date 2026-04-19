'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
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
} from 'lucide-react';
import type { EncounterCombatant } from '@/components/combat/CombatantCard';

interface Props {
  campaignId: string;
  encounterId: string;
  combatant: EncounterCombatant;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEndTurn: () => void;
  endingTurn?: boolean;
  onAttack?: () => void;
  onCastSpell?: () => void;
  onUseItem?: () => void;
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
  {
    kind: 'bonus_other',
    label: 'Class Feature',
    description: 'Rage, Second Wind, Cunning Action, Patient Defense, etc.',
    slot: 'bonus_action',
    icon: Zap,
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

export function TurnActionSheet({
  campaignId,
  encounterId,
  combatant,
  open,
  onOpenChange,
  onEndTurn,
  endingTurn,
  onAttack,
  onCastSpell,
  onUseItem,
}: Props) {
  const [movementFt, setMovementFt] = useState('');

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

  function selectAction(def: ActionDef) {
    if (def.kind === 'attack' && onAttack) {
      onAttack();
      // Action slot is consumed by CharacterAttackDialog once the player
      // actually commits an attack (to-hit roll succeeds). Opening the
      // dialog and closing it without rolling must not burn the action.
      return;
    }
    if (def.kind === 'cast_spell' && onCastSpell) {
      onCastSpell();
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
        className="rounded-t-2xl border-zinc-700 bg-zinc-950 max-h-[90vh] overflow-y-auto"
      >
        <SheetHeader className="mb-3">
          <SheetTitle className="text-foreground">
            {combatant.name}&apos;s Turn
          </SheetTitle>
        </SheetHeader>

        <div className="space-y-4">
          {/* Action economy summary */}
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/50 p-2">
            <SlotPill label="Action" used={actionUsed} />
            <SlotPill label="Bonus" used={bonusUsed} />
            <SlotPill label="Reaction" used={reactionUsed} />
            <span className="ml-auto text-xs text-zinc-400">
              Move {movementRemaining}/{speedFt}ft
            </span>
          </div>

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
            </div>
          </section>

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
            {endingTurn ? 'Ending…' : 'End Turn'}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
