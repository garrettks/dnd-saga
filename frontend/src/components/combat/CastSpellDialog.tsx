'use client';

import { useMemo, useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { characters, encounters } from '@/lib/api';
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
import { Wand2, Sparkles } from 'lucide-react';
import type { EncounterCombatant } from '@/components/combat/CombatView';

interface Props {
  campaignId: string;
  encounterId: string;
  combatant: EncounterCombatant;
  combatants: EncounterCombatant[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

// Client-side mirror of backend/src/services/spellResolvers.ts. Keep in sync
// with the server registry whenever new spells are added — the server is the
// source of truth for mechanics; this table just tells the UI how many dice
// to pre-roll and what kind of target/save form to show.
type ClientResolver =
  | {
      kind: 'attack_roll';
      dice: (slot: number, lvl: number) => { count: number; faces: number };
      damageType: string;
    }
  | {
      kind: 'save_half' | 'save_none';
      save: 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha';
      dice: (slot: number, lvl: number) => { count: number; faces: number };
      damageType: string;
    }
  | {
      kind: 'auto_hit';
      dice: (slot: number, lvl: number) => { count: number; faces: number };
      darts?: (slot: number) => number;
      perDartBonus?: number;
      damageType: string;
    }
  | {
      kind: 'heal';
      dice: (slot: number, lvl: number) => { count: number; faces: number };
      addsSpellMod: boolean;
    };

const cantrip = (base: number) => (slot: number, lvl: number) => {
  if (slot > 0) return { count: base, faces: 10 };
  const steps = lvl >= 17 ? 3 : lvl >= 11 ? 2 : lvl >= 5 ? 1 : 0;
  return { count: base + steps, faces: 10 };
};

const CLIENT_REGISTRY: Record<string, ClientResolver> = {
  'fire bolt': { kind: 'attack_roll', damageType: 'fire', dice: cantrip(1) },
  'eldritch blast': {
    kind: 'attack_roll',
    damageType: 'force',
    dice: (_s, lvl) => ({ count: lvl >= 17 ? 4 : lvl >= 11 ? 3 : lvl >= 5 ? 2 : 1, faces: 10 }),
  },
  'ray of frost': {
    kind: 'attack_roll',
    damageType: 'cold',
    dice: (s, lvl) => ({ count: s > 0 ? 1 : lvl >= 17 ? 4 : lvl >= 11 ? 3 : lvl >= 5 ? 2 : 1, faces: 8 }),
  },
  'sacred flame': {
    kind: 'save_none',
    save: 'dex',
    damageType: 'radiant',
    dice: (s, lvl) => ({ count: s > 0 ? 1 : lvl >= 17 ? 4 : lvl >= 11 ? 3 : lvl >= 5 ? 2 : 1, faces: 8 }),
  },
  'guiding bolt': {
    kind: 'attack_roll',
    damageType: 'radiant',
    dice: (s) => ({ count: 4 + Math.max(0, s - 1), faces: 6 }),
  },
  'magic missile': {
    kind: 'auto_hit',
    damageType: 'force',
    dice: () => ({ count: 1, faces: 4 }),
    perDartBonus: 1,
    darts: (s) => 3 + Math.max(0, s - 1),
  },
  'burning hands': {
    kind: 'save_half',
    save: 'dex',
    damageType: 'fire',
    dice: (s) => ({ count: 3 + Math.max(0, s - 1), faces: 6 }),
  },
  thunderwave: {
    kind: 'save_half',
    save: 'con',
    damageType: 'thunder',
    dice: (s) => ({ count: 2 + Math.max(0, s - 1), faces: 8 }),
  },
  shatter: {
    kind: 'save_half',
    save: 'con',
    damageType: 'thunder',
    dice: (s) => ({ count: 3 + Math.max(0, s - 2), faces: 8 }),
  },
  fireball: {
    kind: 'save_half',
    save: 'dex',
    damageType: 'fire',
    dice: (s) => ({ count: 8 + Math.max(0, s - 3), faces: 6 }),
  },
  'lightning bolt': {
    kind: 'save_half',
    save: 'dex',
    damageType: 'lightning',
    dice: (s) => ({ count: 8 + Math.max(0, s - 3), faces: 6 }),
  },
  'cure wounds': {
    kind: 'heal',
    addsSpellMod: true,
    dice: (s) => ({ count: s, faces: 8 }),
  },
  'healing word': {
    kind: 'heal',
    addsSpellMod: true,
    dice: (s) => ({ count: s, faces: 4 }),
  },
  'mass healing word': {
    kind: 'heal',
    addsSpellMod: true,
    dice: (s) => ({ count: 1 + Math.max(0, s - 3), faces: 4 }),
  },
  'spiritual weapon': {
    kind: 'attack_roll',
    damageType: 'force',
    dice: (s) => ({ count: 1 + Math.floor(Math.max(0, s - 2) / 2), faces: 8 }),
  },
  'inflict wounds': {
    kind: 'attack_roll',
    damageType: 'necrotic',
    dice: (s) => ({ count: 3 + Math.max(0, s - 1), faces: 10 }),
  },
};

function resolveClient(name: string): ClientResolver | null {
  return CLIENT_REGISTRY[name.trim().toLowerCase()] ?? null;
}

function roll(count: number, faces: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) out.push(1 + Math.floor(Math.random() * faces));
  return out;
}

interface SheetSpell {
  name: string;
  level: number;
}

export function CastSpellDialog({
  campaignId,
  encounterId,
  combatant,
  combatants,
  open,
  onOpenChange,
}: Props) {
  const charQ = useQuery({
    queryKey: queryKeys.characters.detail(campaignId, combatant.characterId ?? ''),
    queryFn: () => characters.get(campaignId, combatant.characterId!),
    enabled: open && !!combatant.characterId,
  });

  const [selectedName, setSelectedName] = useState<string>('');
  const [slotLevel, setSlotLevel] = useState<number>(0);
  const [targetIds, setTargetIds] = useState<string[]>([]);

  const spells: SheetSpell[] = useMemo(() => {
    const list: SheetSpell[] = [];
    for (const raw of (charQ.data?.spells ?? []) as Array<Record<string, unknown>>) {
      const name = typeof raw.name === 'string' ? raw.name : null;
      const lvl = typeof raw.level === 'number' ? raw.level : 0;
      if (name) list.push({ name, level: lvl });
    }
    return list.sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));
  }, [charQ.data]);

  const selectedSpell = spells.find((s) => s.name === selectedName) ?? null;
  const resolver = selectedSpell ? resolveClient(selectedSpell.name) : null;
  const effectiveSlot = selectedSpell
    ? selectedSpell.level === 0
      ? 0
      : Math.max(selectedSpell.level, slotLevel)
    : 0;
  const casterLevel = charQ.data?.level ?? 1;
  const diceShape = resolver && 'dice' in resolver
    ? resolver.dice(effectiveSlot, casterLevel)
    : null;
  const isSingleTarget = resolver?.kind === 'attack_roll';
  const isMultiTarget =
    resolver?.kind === 'save_half' ||
    resolver?.kind === 'save_none' ||
    resolver?.kind === 'auto_hit' ||
    resolver?.kind === 'heal';

  const slots = charQ.data?.spellSlots ?? {};
  const slotOptions = selectedSpell && selectedSpell.level > 0
    ? Object.keys(slots)
        .map((k) => parseInt(k, 10))
        .filter((lvl) => lvl >= selectedSpell.level && (slots[String(lvl)] ?? 0) > 0)
        .sort((a, b) => a - b)
    : [];

  const enemyTargets = combatants.filter((c) => !c.isDefeated && c.type === 'enemy');
  const allyTargets = combatants.filter((c) => !c.isDefeated && c.type !== 'enemy');
  const availableTargets = resolver?.kind === 'heal' ? allyTargets : enemyTargets;

  function toggleTarget(id: string) {
    setTargetIds((prev) =>
      prev.includes(id)
        ? prev.filter((x) => x !== id)
        : isSingleTarget
        ? [id]
        : [...prev, id]
    );
  }

  const mutation = useMutation({
    mutationFn: () => {
      if (!selectedSpell) throw new Error('No spell selected');
      const payload: Parameters<typeof encounters.castSpell>[3] = {
        spellName: selectedSpell.name,
        slotLevel: effectiveSlot,
        targetIds: targetIds.length > 0 ? targetIds : undefined,
      };
      if (resolver && diceShape) {
        if (resolver.kind === 'attack_roll') {
          const d20s: number[] = [];
          const dmg: number[] = [];
          for (const _tgt of targetIds) {
            const r = roll(1, 20)[0];
            d20s.push(r);
            const crit = r === 20;
            dmg.push(...roll(diceShape.count * (crit ? 2 : 1), diceShape.faces));
          }
          payload.d20FaceValues = d20s;
          payload.damageDice = dmg;
        } else if (resolver.kind === 'save_half' || resolver.kind === 'save_none') {
          payload.damageDice = roll(diceShape.count, diceShape.faces);
          payload.targetSaves = targetIds.map((t) => ({
            targetId: t,
            roll: roll(1, 20)[0],
            modifier: 0,
          }));
        } else if (resolver.kind === 'auto_hit') {
          const dartCount = resolver.darts ? resolver.darts(effectiveSlot) : 1;
          payload.damageDice = roll(dartCount, diceShape.faces);
        } else if (resolver.kind === 'heal') {
          payload.healingDice = roll(diceShape.count, diceShape.faces);
        }
      }
      return encounters.castSpell(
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
      if (combatant.characterId) {
        queryClient.invalidateQueries({
          queryKey: queryKeys.characters.detail(campaignId, combatant.characterId),
        });
      }
      setSelectedName('');
      setTargetIds([]);
      onOpenChange(false);
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Wand2 size={20} />
            Cast a Spell
          </DialogTitle>
          <DialogDescription>
            Consumes a spell slot. Known SRD spells resolve automatically; others
            burn the slot and fall back to narration.
          </DialogDescription>
        </DialogHeader>

        {charQ.isLoading && (
          <p className="text-sm text-muted-foreground">Loading spell list…</p>
        )}
        {!charQ.isLoading && spells.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No spells found on this character sheet. Sync from D&amp;D Beyond to
            populate the list.
          </p>
        )}

        <div className="space-y-3">
          <div>
            <label className="text-xs uppercase tracking-wide text-muted-foreground">
              Spell
            </label>
            <select
              value={selectedName}
              onChange={(e) => {
                setSelectedName(e.target.value);
                setSlotLevel(0);
                setTargetIds([]);
              }}
              className="mt-1 flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="">Select…</option>
              {spells.map((s) => (
                <option key={`${s.name}-${s.level}`} value={s.name}>
                  {s.level === 0 ? 'Cantrip' : `Lvl ${s.level}`} · {s.name}
                  {resolveClient(s.name) ? ' ✓' : ''}
                </option>
              ))}
            </select>
            {selectedSpell && !resolver && (
              <p className="mt-1 text-[11px] text-amber-300">
                Not in the auto-resolve registry — will consume slot and log only.
              </p>
            )}
          </div>

          {selectedSpell && selectedSpell.level > 0 && (
            <div>
              <label className="text-xs uppercase tracking-wide text-muted-foreground">
                Slot level
              </label>
              <select
                value={effectiveSlot}
                onChange={(e) => setSlotLevel(parseInt(e.target.value, 10))}
                className="mt-1 flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                {slotOptions.length === 0 ? (
                  <option value={selectedSpell.level}>
                    Level {selectedSpell.level} (no slots remaining)
                  </option>
                ) : (
                  slotOptions.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      Level {lvl} — {slots[String(lvl)]} remaining
                    </option>
                  ))
                )}
              </select>
            </div>
          )}

          {selectedSpell && (isSingleTarget || isMultiTarget) && (
            <div>
              <label className="text-xs uppercase tracking-wide text-muted-foreground">
                {isSingleTarget ? 'Target' : 'Targets'} (
                {resolver?.kind === 'heal' ? 'allies' : 'enemies'})
              </label>
              <div className="mt-1 grid grid-cols-2 gap-1.5">
                {availableTargets.map((c) => {
                  const active = targetIds.includes(c.combatantId);
                  return (
                    <button
                      key={c.combatantId}
                      type="button"
                      onClick={() => toggleTarget(c.combatantId)}
                      className={[
                        'rounded-md border px-2 py-1.5 text-left text-xs transition-colors',
                        active
                          ? 'border-violet-500 bg-violet-950/40 text-violet-100'
                          : 'border-border/60 bg-muted/20 hover:border-violet-700',
                      ].join(' ')}
                    >
                      <p className="truncate font-medium">{c.name}</p>
                      {c.hpCurrent !== null && c.hpMax !== null && (
                        <p className="text-[10px] text-muted-foreground">
                          HP {c.hpCurrent}/{c.hpMax}
                        </p>
                      )}
                    </button>
                  );
                })}
                {availableTargets.length === 0 && (
                  <p className="col-span-2 text-xs text-muted-foreground">
                    No valid targets available.
                  </p>
                )}
              </div>
            </div>
          )}

          {diceShape && (
            <p className="flex items-center gap-1.5 rounded-md bg-muted/30 px-2 py-1.5 text-[11px] text-muted-foreground">
              <Sparkles size={12} className="text-violet-300" />
              Rolls {diceShape.count}d{diceShape.faces}
              {resolver && 'damageType' in resolver ? ` ${resolver.damageType}` : ''}
              {resolver?.kind === 'save_half'
                ? ' — targets save for half'
                : resolver?.kind === 'save_none'
                ? ' — save negates damage'
                : ''}
            </p>
          )}
        </div>

        {mutation.isError && (
          <p className="text-xs text-red-400">
            Failed to cast spell. Check remaining slots and try again.
          </p>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={() => mutation.mutate()}
            disabled={!selectedSpell || mutation.isPending}
          >
            {mutation.isPending ? 'Casting…' : 'Cast'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
