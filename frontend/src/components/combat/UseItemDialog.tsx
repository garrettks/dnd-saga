'use client';

import { useMemo, useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { characters, encounters, partyInventory } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Package, Heart } from 'lucide-react';
import type { EncounterCombatant } from '@/components/combat/CombatView';

interface Props {
  campaignId: string;
  encounterId: string;
  combatant: EncounterCombatant;
  combatants: EncounterCombatant[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface UsableItem {
  source: 'party' | 'character';
  itemId?: string;
  name: string;
  quantity: number;
  description?: string | null;
  isHealing: boolean;
  healingDice?: { count: number; sides: number; bonus: number } | null;
}

const HEALING_PATTERNS = [/potion of healing/i, /healing potion/i, /health potion/i];
const HEALING_DICE_BY_GRADE: Record<string, { count: number; sides: number; bonus: number }> = {
  'potion of healing': { count: 2, sides: 4, bonus: 2 },
  'potion of greater healing': { count: 4, sides: 4, bonus: 4 },
  'potion of superior healing': { count: 8, sides: 4, bonus: 8 },
  'potion of supreme healing': { count: 10, sides: 4, bonus: 20 },
};

function classifyItem(name: string, description?: string | null): {
  isHealing: boolean;
  dice: { count: number; sides: number; bonus: number } | null;
} {
  const lower = name.toLowerCase();
  const known = HEALING_DICE_BY_GRADE[lower];
  if (known) return { isHealing: true, dice: known };
  const text = `${name} ${description ?? ''}`;
  if (HEALING_PATTERNS.some((p) => p.test(text))) {
    return { isHealing: true, dice: HEALING_DICE_BY_GRADE['potion of healing'] };
  }
  return { isHealing: false, dice: null };
}

function rollDice(count: number, sides: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) {
    out.push(1 + Math.floor(Math.random() * sides));
  }
  return out;
}

// Combat-only dialog for the active combatant to use a consumable item.
// Merges the party stash with the character's personal inventory so players
// can one-tap "Potion of Healing" and have it auto-decrement + auto-heal.
export function UseItemDialog({
  campaignId,
  encounterId,
  combatant,
  combatants,
  open,
  onOpenChange,
}: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [targetId, setTargetId] = useState<string>(combatant.combatantId);

  const partyQ = useQuery({
    queryKey: ['partyInventory', campaignId],
    queryFn: () => partyInventory.list(campaignId),
    enabled: open,
  });

  const charQ = useQuery({
    queryKey: ['characterInventory', campaignId, combatant.characterId],
    queryFn: () =>
      combatant.characterId
        ? characters.getInventory(campaignId, combatant.characterId)
        : Promise.resolve([]),
    enabled: open && !!combatant.characterId,
  });

  const items: UsableItem[] = useMemo(() => {
    const out: UsableItem[] = [];
    for (const row of partyQ.data ?? []) {
      const { isHealing, dice } = classifyItem(row.name, row.description);
      out.push({
        source: 'party',
        itemId: row.itemId,
        name: row.name,
        quantity: row.quantity,
        description: row.description,
        isHealing,
        healingDice: dice,
      });
    }
    for (const row of charQ.data ?? []) {
      const { isHealing, dice } = classifyItem(row.name, row.description);
      out.push({
        source: 'character',
        itemId: row.itemId,
        name: row.name,
        quantity: row.quantity,
        description: row.description,
        isHealing,
        healingDice: dice,
      });
    }
    return out.filter((it) => it.quantity > 0);
  }, [partyQ.data, charQ.data]);

  const selected = items.find(
    (it) => `${it.source}:${it.itemId ?? it.name}` === selectedId
  );

  const mutation = useMutation({
    mutationFn: () => {
      if (!selected) throw new Error('No item selected');
      const payload: Parameters<typeof encounters.useItem>[3] = {
        isHealing: selected.isHealing,
        targetCombatantId: targetId,
      };
      if (selected.source === 'party' && selected.itemId) {
        payload.partyItemId = selected.itemId;
      } else {
        payload.characterItemName = selected.name;
      }
      if (selected.isHealing && selected.healingDice) {
        const rolls = rollDice(
          selected.healingDice.count,
          selected.healingDice.sides
        );
        if (selected.healingDice.bonus) rolls.push(selected.healingDice.bonus);
        payload.healingDice = rolls;
      }
      return encounters.useItem(
        campaignId,
        encounterId,
        combatant.combatantId,
        payload
      );
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
      queryClient.invalidateQueries({ queryKey: ['partyInventory', campaignId] });
      if (combatant.characterId) {
        queryClient.invalidateQueries({
          queryKey: ['characterInventory', campaignId, combatant.characterId],
        });
      }
      setSelectedId(null);
      onOpenChange(false);
    },
  });

  const alliesOrSelf = combatants.filter(
    (c) => !c.isDefeated && c.type !== 'enemy'
  );

  const loading = partyQ.isLoading || charQ.isLoading;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Package size={20} />
            Use Item
          </DialogTitle>
          <DialogDescription>
            Consumes the selected item. Healing potions automatically restore
            HP to the chosen target.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
          {loading && (
            <p className="text-sm text-muted-foreground">Loading inventory…</p>
          )}
          {!loading && items.length === 0 && (
            <p className="text-sm text-muted-foreground">
              No usable items on you or in the party stash.
            </p>
          )}
          {items.map((it) => {
            const id = `${it.source}:${it.itemId ?? it.name}`;
            const active = id === selectedId;
            return (
              <button
                key={id}
                onClick={() => setSelectedId(id)}
                className={[
                  'flex w-full items-center gap-3 rounded-md border px-3 py-2 text-left transition-colors',
                  active
                    ? 'border-amber-500 bg-amber-950/30'
                    : 'border-border/60 bg-muted/20 hover:border-amber-700',
                ].join(' ')}
              >
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    {it.isHealing && <Heart size={12} className="text-emerald-400" />}
                    {it.name}
                    {it.source === 'party' ? (
                      <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] uppercase text-sky-300">
                        Party
                      </span>
                    ) : (
                      <span className="rounded bg-purple-500/20 px-1.5 py-0.5 text-[10px] uppercase text-purple-300">
                        Carried
                      </span>
                    )}
                  </p>
                  {it.description && (
                    <p className="line-clamp-1 text-xs text-muted-foreground">
                      {it.description}
                    </p>
                  )}
                </div>
                <span className="text-xs font-mono tabular-nums text-muted-foreground">
                  x{it.quantity}
                </span>
              </button>
            );
          })}
        </div>

        {selected?.isHealing && (
          <div className="space-y-1.5">
            <label className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Heal target
            </label>
            <select
              className="w-full rounded-md border border-border/60 bg-background px-3 py-2 text-sm"
              value={targetId}
              onChange={(e) => setTargetId(e.target.value)}
            >
              {alliesOrSelf.map((c) => (
                <option key={c.combatantId} value={c.combatantId}>
                  {c.combatantId === combatant.combatantId ? `${c.name} (self)` : c.name}
                </option>
              ))}
            </select>
            {selected.healingDice && (
              <p className="text-[11px] text-muted-foreground">
                Rolls {selected.healingDice.count}d{selected.healingDice.sides}
                {selected.healingDice.bonus
                  ? ` + ${selected.healingDice.bonus}`
                  : ''}
              </p>
            )}
          </div>
        )}

        {mutation.isError && (
          <p className="text-xs text-red-400">Failed to use item.</p>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={() => mutation.mutate()}
            disabled={!selected || mutation.isPending}
          >
            {mutation.isPending ? 'Using…' : selected ? `Use ${selected.name}` : 'Use'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
