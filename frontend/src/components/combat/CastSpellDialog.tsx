'use client';

import { useMemo, useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { characters, encounters, spells as spellsApi } from '@/lib/api';
import type { SpellResolverData, DiceSpec } from '@/lib/api';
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
import { Input } from '@/components/ui/input';
import { Wand2, Sparkles, ChevronRight } from 'lucide-react';
import type { EncounterCombatant } from '@/components/combat/CombatView';

interface Props {
  campaignId: string;
  encounterId: string;
  combatant: EncounterCombatant;
  combatants: EncounterCombatant[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type ClientResolver =
  | {
      kind: 'attack_roll';
      dice: (slot: number, lvl: number) => { count: number; faces: number };
      beams?: (slot: number, lvl: number) => number;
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

// Hand-override registry for spells whose mechanics can't be fully derived
// from the SRD JSON (multi-beam Eldritch Blast, multi-dart Magic Missile, etc.).
// Everything else is resolved from the DB via the /spells/resolver endpoint.
const OVERRIDES: Record<string, ClientResolver> = {
  'eldritch blast': {
    kind: 'attack_roll',
    damageType: 'force',
    dice: () => ({ count: 1, faces: 10 }),
    beams: (_s, lvl) => lvl >= 17 ? 4 : lvl >= 11 ? 3 : lvl >= 5 ? 2 : 1,
  },
  'scorching ray': {
    kind: 'attack_roll',
    damageType: 'fire',
    dice: () => ({ count: 2, faces: 6 }),
    beams: (s) => 3 + Math.max(0, s - 2),
  },
  'magic missile': {
    kind: 'auto_hit',
    damageType: 'force',
    dice: () => ({ count: 1, faces: 4 }),
    perDartBonus: 1,
    darts: (s) => 3 + Math.max(0, s - 1),
  },
};

function diceSpecFn(
  diceBySlot: Record<string, DiceSpec> | undefined,
  diceByCharLevel: Record<string, DiceSpec> | undefined,
): (slot: number, lvl: number) => { count: number; faces: number } {
  return (slot: number, lvl: number) => {
    if (diceByCharLevel && slot === 0) {
      const thresholds = Object.keys(diceByCharLevel).map(Number).sort((a, b) => b - a);
      for (const t of thresholds) {
        if (lvl >= t) return diceByCharLevel[String(t)] ?? { count: 1, faces: 6 };
      }
    }
    if (diceBySlot) {
      const spec = diceBySlot[String(slot)];
      if (spec) return spec;
      const highest = Object.keys(diceBySlot).map(Number).sort((a, b) => b - a)[0];
      return diceBySlot[String(highest)] ?? { count: 1, faces: 6 };
    }
    return { count: 1, faces: 6 };
  };
}

function resolverDataToClient(data: SpellResolverData): ClientResolver | null {
  switch (data.kind) {
    case 'attack_roll':
      return {
        kind: 'attack_roll',
        damageType: data.damageType,
        dice: diceSpecFn(data.diceBySlot, data.diceByCharLevel),
      };
    case 'save_half':
    case 'save_none':
      return {
        kind: data.kind,
        save: data.save as ClientResolver & { kind: 'save_half' } extends { save: infer S } ? S : never,
        damageType: data.damageType,
        dice: diceSpecFn(data.diceBySlot, data.diceByCharLevel),
      };
    case 'heal':
      return {
        kind: 'heal',
        addsSpellMod: data.addsSpellMod,
        dice: diceSpecFn(data.diceBySlot, undefined),
      };
    case 'auto_hit':
      return {
        kind: 'auto_hit',
        damageType: data.damageType,
        dice: () => data.dicePerDart,
        perDartBonus: data.dicePerDart.bonus,
        darts: data.dartsPerSlot
          ? (s: number) => data.dartsPerSlot![String(s)] ?? 1
          : undefined,
      };
    default:
      return null;
  }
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

  // Setup phase state
  const [selectedName, setSelectedName] = useState<string>('');
  const [slotLevel, setSlotLevel] = useState<number>(0);
  const [targetIds, setTargetIds] = useState<string[]>([]);
  const [beamTargets, setBeamTargets] = useState<string[]>([]);
  const [dartAlloc, setDartAlloc] = useState<Record<string, number>>({});

  // Manual resolution state (for spells not in the SRD registry)
  const [manualTargetIds, setManualTargetIds] = useState<string[]>([]);
  const [manualDamageTotal, setManualDamageTotal] = useState<string>('');
  const [manualDamageType, setManualDamageType] = useState<string>('fire');
  const [manualSaveForHalf, setManualSaveForHalf] = useState(false);
  const [manualSavedTargetIds, setManualSavedTargetIds] = useState<string[]>([]);

  // Rolling phase state
  const [phase, setPhase] = useState<'setup' | 'rolling'>('setup');
  // attack_roll: one d20 per beam; damage inputs are count*2 per beam (first count used, second count for crits)
  const [beamD20s, setBeamD20s] = useState<string[]>([]);
  const [beamDmgInputs, setBeamDmgInputs] = useState<string[][]>([]);
  // save/auto_hit/heal: flat array of die values
  const [flatDmgInputs, setFlatDmgInputs] = useState<string[]>([]);

  const sheetSpells: SheetSpell[] = useMemo(() => {
    const list: SheetSpell[] = [];
    for (const raw of (charQ.data?.spells ?? []) as Array<Record<string, unknown>>) {
      const name = typeof raw.name === 'string' ? raw.name : null;
      const lvl = typeof raw.level === 'number' ? raw.level : 0;
      if (name) list.push({ name, level: lvl });
    }
    return list.sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));
  }, [charQ.data]);

  // Fetch resolver data for all spells in the character's book from the DB.
  const spellNames = useMemo(() => sheetSpells.map((s) => s.name), [sheetSpells]);
  const resolverQ = useQuery({
    queryKey: ['spell-resolvers', spellNames],
    queryFn: () => spellsApi.getResolvers(spellNames),
    enabled: open && spellNames.length > 0,
    staleTime: Infinity, // SRD data never changes
  });

  // Build a merged resolver map: OVERRIDES win, DB data fills the rest.
  const resolverMap = useMemo<Record<string, ClientResolver>>(() => {
    const map: Record<string, ClientResolver> = { ...OVERRIDES };
    for (const info of resolverQ.data ?? []) {
      const key = info.name.trim().toLowerCase();
      if (!map[key] && info.resolver.kind !== 'narration_only') {
        const cr = resolverDataToClient(info.resolver);
        if (cr) map[key] = cr;
      }
    }
    return map;
  }, [resolverQ.data]);

  // Also build a castingTime map so we can pass actionSlot to the endpoint.
  const castingTimeMap = useMemo<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const info of resolverQ.data ?? []) {
      map[info.name.trim().toLowerCase()] = info.castingTime;
    }
    return map;
  }, [resolverQ.data]);

  const spells = sheetSpells;
  const selectedSpell = spells.find((s) => s.name === selectedName) ?? null;
  const resolver = selectedSpell ? (resolverMap[selectedSpell.name.trim().toLowerCase()] ?? null) : null;
  const effectiveSlot = selectedSpell
    ? selectedSpell.level === 0
      ? 0
      : Math.max(selectedSpell.level, slotLevel)
    : 0;
  const casterLevel = charQ.data?.level ?? 1;
  const diceShape = resolver && 'dice' in resolver
    ? resolver.dice(effectiveSlot, casterLevel)
    : null;

  const beamCount = resolver?.kind === 'attack_roll'
    ? (resolver.beams ? resolver.beams(effectiveSlot, casterLevel) : 1)
    : 0;
  const dartCount = resolver?.kind === 'auto_hit'
    ? (resolver.darts ? resolver.darts(effectiveSlot) : 1)
    : 0;
  const totalDartsAllocated = Object.values(dartAlloc).reduce((s, v) => s + v, 0);

  const slots = charQ.data?.spellSlots ?? {};
  const slotOptions = selectedSpell && selectedSpell.level > 0
    ? Object.keys(slots)
        .map((k) => parseInt(k, 10))
        .filter((lvl) => lvl >= selectedSpell.level && (slots[String(lvl)] ?? 0) > 0)
        .sort((a, b) => a - b)
    : [];

  const enemyTargets = combatants.filter((c) => !c.isDefeated && c.type === 'enemy');
  const allyTargets = combatants.filter((c) => !c.isDefeated && c.type !== 'enemy');

  // Spellcasting proficiency data from character sheet
  const spellcasting = useMemo(() => (charQ.data?.spellcasting ?? [])[0] ?? null, [charQ.data]);
  const spellAttackBonus = spellcasting?.attackBonus ?? null;
  const spellSaveDc = spellcasting?.saveDc ?? null;
  const spellMod = spellcasting && charQ.data?.proficiencyBonus != null
    ? spellcasting.attackBonus - charQ.data.proficiencyBonus
    : null;

  function resetDiceState() {
    setPhase('setup');
    setBeamD20s([]);
    setBeamDmgInputs([]);
    setFlatDmgInputs([]);
  }

  function resetManualState() {
    setManualTargetIds([]);
    setManualDamageTotal('');
    setManualDamageType('fire');
    setManualSaveForHalf(false);
    setManualSavedTargetIds([]);
  }

  function onSpellChange(name: string) {
    setSelectedName(name);
    setSlotLevel(0);
    setTargetIds([]);
    setBeamTargets([]);
    setDartAlloc({});
    resetManualState();
    resetDiceState();
  }

  function onSlotChange(level: number) {
    setSlotLevel(level);
    setBeamTargets([]);
    setDartAlloc({});
    resetDiceState();
  }

  function toggleTarget(id: string) {
    setTargetIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  function setBeam(index: number, targetId: string) {
    setBeamTargets((prev) => {
      const next = [...prev];
      next[index] = targetId;
      return next;
    });
  }

  function adjustDart(targetId: string, delta: number) {
    setDartAlloc((prev) => {
      const next = Math.max(0, (prev[targetId] ?? 0) + delta);
      if (next === 0) {
        const { [targetId]: _removed, ...rest } = prev;
        return rest;
      }
      return { ...prev, [targetId]: next };
    });
  }

  function handleClose(open: boolean) {
    if (!open) resetDiceState();
    onOpenChange(open);
  }

  function enterRollingPhase() {
    if (!resolver || !diceShape) {
      mutation.mutate();
      return;
    }
    if (resolver.kind === 'attack_roll') {
      const targets = beamTargets.filter(Boolean);
      setBeamD20s(Array(targets.length).fill(''));
      // Allocate count*2 slots per beam; extra slots used for crits
      setBeamDmgInputs(Array(targets.length).fill(null).map(() => Array(diceShape.count * 2).fill('')));
    } else if (resolver.kind === 'save_half' || resolver.kind === 'save_none' || resolver.kind === 'heal') {
      setFlatDmgInputs(Array(diceShape.count).fill(''));
    } else if (resolver.kind === 'auto_hit') {
      const total = Object.values(dartAlloc).reduce((s, v) => s + v, 0);
      setFlatDmgInputs(Array(total).fill(''));
    }
    setPhase('rolling');
  }

  // Validate rolling phase inputs before submitting
  const rollingIsValid = useMemo(() => {
    if (!resolver || !diceShape) return true;
    if (resolver.kind === 'attack_roll') {
      const targets = beamTargets.filter(Boolean);
      return targets.every((_, i) => {
        const d20 = parseInt(beamD20s[i] ?? '', 10);
        if (isNaN(d20) || d20 < 1 || d20 > 20) return false;
        const isCrit = d20 === 20;
        const needed = diceShape.count * (isCrit ? 2 : 1);
        return Array.from({ length: needed }).every((_, j) => {
          const v = parseInt(beamDmgInputs[i]?.[j] ?? '', 10);
          return !isNaN(v) && v >= 1 && v <= diceShape.faces;
        });
      });
    }
    if (resolver.kind === 'save_half' || resolver.kind === 'save_none' || resolver.kind === 'heal') {
      return flatDmgInputs.length === diceShape.count &&
        flatDmgInputs.every((v) => { const n = parseInt(v, 10); return !isNaN(n) && n >= 1; });
    }
    if (resolver.kind === 'auto_hit') {
      const total = Object.values(dartAlloc).reduce((s, v) => s + v, 0);
      return flatDmgInputs.length === total &&
        flatDmgInputs.every((v) => { const n = parseInt(v, 10); return !isNaN(n) && n >= 1; });
    }
    return true;
  }, [resolver, diceShape, beamTargets, beamD20s, beamDmgInputs, flatDmgInputs, dartAlloc]);

  const mutation = useMutation({
    mutationFn: () => {
      if (!selectedSpell) throw new Error('No spell selected');
      const payload: Parameters<typeof encounters.castSpell>[3] = {
        spellName: selectedSpell.name,
        slotLevel: effectiveSlot,
      };

      if (resolver?.kind === 'attack_roll' && diceShape) {
        const targets = beamTargets.filter(Boolean);
        const d20s: number[] = [];
        const dmg: number[] = [];
        for (let i = 0; i < targets.length; i++) {
          const d20 = parseInt(beamD20s[i] ?? '1', 10);
          d20s.push(d20);
          const isCrit = d20 === 20;
          const needed = diceShape.count * (isCrit ? 2 : 1);
          for (let j = 0; j < needed; j++) {
            dmg.push(parseInt(beamDmgInputs[i]?.[j] ?? '1', 10));
          }
        }
        payload.targetIds = targets;
        payload.d20FaceValues = d20s;
        payload.damageDice = dmg;
      } else if (resolver?.kind === 'save_half' || resolver?.kind === 'save_none') {
        payload.targetIds = targetIds.length > 0 ? targetIds : undefined;
        payload.damageDice = flatDmgInputs.map((v) => parseInt(v, 10));
        // Enemy saves are rolled by the GM — auto-generate for now
        payload.targetSaves = targetIds.map((t) => ({
          targetId: t,
          roll: Math.floor(Math.random() * 20) + 1,
          modifier: 0,
        }));
      } else if (resolver?.kind === 'auto_hit' && diceShape) {
        const expandedTargets: string[] = [];
        const dartDice: number[] = [];
        let idx = 0;
        for (const [tgtId, count] of Object.entries(dartAlloc)) {
          for (let i = 0; i < count; i++) {
            expandedTargets.push(tgtId);
            dartDice.push(parseInt(flatDmgInputs[idx++] ?? '1', 10));
          }
        }
        payload.targetIds = expandedTargets;
        payload.damageDice = dartDice;
      } else if (resolver?.kind === 'heal') {
        payload.targetIds = targetIds.length > 0 ? targetIds : undefined;
        if (diceShape) {
          const parsed = flatDmgInputs.map((v) => parseInt(v, 10)).filter((n) => !isNaN(n) && n >= 1);
          if (parsed.length > 0) payload.healingDice = parsed;
        }
      }

      // Manual resolution for non-SRD spells
      if (!resolver && manualDamageTotal) {
        const total = parseInt(manualDamageTotal, 10);
        if (!isNaN(total) && total >= 0 && manualTargetIds.length > 0) {
          payload.targetIds = manualTargetIds;
          payload.manualDamage = {
            total,
            damageType: manualDamageType,
            savedTargetIds: manualSaveForHalf ? manualSavedTargetIds : undefined,
          };
        }
      }

      const ct = castingTimeMap[selectedSpell.name.trim().toLowerCase()] ?? '1 action';
      if (/bonus action/i.test(ct)) payload.actionSlot = 'bonus_action';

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
      setBeamTargets([]);
      setDartAlloc({});
      resetDiceState();
      resetManualState();
      onOpenChange(false);
    },
  });

  // For leveled spells, verify at least one valid slot exists before allowing cast
  const hasSlotAvailable = !selectedSpell || selectedSpell.level === 0 || slotOptions.length > 0;

  const canProceed = !!selectedSpell && !mutation.isPending && hasSlotAvailable && (() => {
    if (!resolver) return true;
    if (resolver.kind === 'attack_roll') return beamTargets.filter(Boolean).length === beamCount;
    if (resolver.kind === 'auto_hit') return dartCount > 0 && totalDartsAllocated === dartCount;
    return targetIds.length > 0;
  })();

  const canCast = !mutation.isPending && rollingIsValid;

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Wand2 size={20} />
            {phase === 'rolling' ? `Roll Dice — ${selectedName}` : 'Cast a Spell'}
          </DialogTitle>
          <DialogDescription>
            {phase === 'rolling'
              ? 'Enter your physical dice rolls below.'
              : 'Consumes a spell slot. Known SRD spells resolve automatically; others burn the slot and fall back to narration.'}
          </DialogDescription>
        </DialogHeader>

        {/* ── Setup phase ─────────────────────────────────────────── */}
        {phase === 'setup' && (
          <>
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
              {/* Spell picker */}
              <div>
                <label className="text-xs uppercase tracking-wide text-muted-foreground">
                  Spell
                </label>
                <select
                  value={selectedName}
                  onChange={(e) => onSpellChange(e.target.value)}
                  className="mt-1 flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                >
                  <option value="">Select…</option>
                  {spells.map((s) => (
                    <option key={`${s.name}-${s.level}`} value={s.name}>
                      {s.level === 0 ? 'Cantrip' : `Lvl ${s.level}`} · {s.name}
                      {resolverMap[s.name.trim().toLowerCase()] ? ' ✓' : ''}
                    </option>
                  ))}
                </select>
                {selectedSpell && resolverQ.isLoading && (
                  <p className="mt-1 text-[11px] text-zinc-500">Loading spell data…</p>
                )}
                {selectedSpell && !resolver && !resolverQ.isLoading && (
                  <p className="mt-1 text-[11px] text-zinc-400">
                    Non-SRD spell — enter damage manually below or cast to log only.
                  </p>
                )}
              </div>

              {/* Slot level picker */}
              {selectedSpell && selectedSpell.level > 0 && (
                <div>
                  <label className="text-xs uppercase tracking-wide text-muted-foreground">
                    Slot level
                  </label>
                  <select
                    value={effectiveSlot}
                    onChange={(e) => onSlotChange(parseInt(e.target.value, 10))}
                    className="mt-1 flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                  >
                    {slotOptions.length === 0 ? (
                      <option value={selectedSpell.level} disabled>
                        Level {selectedSpell.level} — no slots remaining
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

              {/* Manual damage form for non-SRD spells */}
              {selectedSpell && !resolver && !resolverQ.isLoading && (
                <div className="space-y-3 rounded-lg border border-zinc-700 bg-zinc-950/60 p-3">
                  <p className="text-xs font-medium text-zinc-300">Manual damage (optional)</p>

                  {/* Target picker */}
                  <div>
                    <label className="text-xs uppercase tracking-wide text-muted-foreground">Targets</label>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {enemyTargets.map((c) => (
                        <button
                          key={c.combatantId}
                          type="button"
                          onClick={() =>
                            setManualTargetIds((prev) =>
                              prev.includes(c.combatantId)
                                ? prev.filter((id) => id !== c.combatantId)
                                : [...prev, c.combatantId]
                            )
                          }
                          className={`rounded px-2 py-0.5 text-xs border transition-colors ${
                            manualTargetIds.includes(c.combatantId)
                              ? 'border-amber-500 bg-amber-900/40 text-amber-200'
                              : 'border-zinc-700 bg-zinc-800 text-zinc-300'
                          }`}
                        >
                          {c.name}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex gap-2">
                    {/* Damage total */}
                    <div className="flex-1">
                      <label className="text-xs uppercase tracking-wide text-muted-foreground">Total damage</label>
                      <Input
                        type="number"
                        min={0}
                        value={manualDamageTotal}
                        onChange={(e) => setManualDamageTotal(e.target.value)}
                        placeholder="e.g. 14"
                        className="mt-1 h-9 text-sm"
                      />
                    </div>

                    {/* Damage type */}
                    <div className="flex-1">
                      <label className="text-xs uppercase tracking-wide text-muted-foreground">Type</label>
                      <select
                        value={manualDamageType}
                        onChange={(e) => setManualDamageType(e.target.value)}
                        className="mt-1 flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                      >
                        {['acid','bludgeoning','cold','fire','force','lightning','necrotic',
                          'piercing','poison','psychic','radiant','slashing','thunder'].map((t) => (
                          <option key={t} value={t}>{t.charAt(0).toUpperCase() + t.slice(1)}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Save for half */}
                  {manualTargetIds.length > 0 && (
                    <div className="space-y-1.5">
                      <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={manualSaveForHalf}
                          onChange={(e) => { setManualSaveForHalf(e.target.checked); setManualSavedTargetIds([]); }}
                        />
                        Save for half damage
                      </label>
                      {manualSaveForHalf && (
                        <div>
                          <p className="text-[11px] text-zinc-400 mb-1">Who succeeded on the save?</p>
                          <div className="flex flex-wrap gap-1.5">
                            {manualTargetIds.map((id) => {
                              const c = combatants.find((x) => x.combatantId === id);
                              if (!c) return null;
                              return (
                                <button
                                  key={id}
                                  type="button"
                                  onClick={() =>
                                    setManualSavedTargetIds((prev) =>
                                      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
                                    )
                                  }
                                  className={`rounded px-2 py-0.5 text-xs border transition-colors ${
                                    manualSavedTargetIds.includes(id)
                                      ? 'border-sky-500 bg-sky-900/40 text-sky-200'
                                      : 'border-zinc-700 bg-zinc-800 text-zinc-300'
                                  }`}
                                >
                                  {c.name} ✓
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Attack-roll beams: one dropdown per beam */}
              {selectedSpell && resolver?.kind === 'attack_roll' && beamCount > 0 && (
                <div>
                  <label className="text-xs uppercase tracking-wide text-muted-foreground">
                    {beamCount === 1 ? 'Target' : `Targets — ${beamCount} beam${beamCount > 1 ? 's' : ''} (can split)`}
                  </label>
                  <div className="mt-1 space-y-1.5">
                    {Array.from({ length: beamCount }).map((_, i) => (
                      <select
                        key={i}
                        value={beamTargets[i] ?? ''}
                        onChange={(e) => setBeam(i, e.target.value)}
                        className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                      >
                        <option value="">
                          {beamCount > 1 ? `Beam ${i + 1} — select target…` : 'Select target…'}
                        </option>
                        {enemyTargets.map((c) => (
                          <option key={c.combatantId} value={c.combatantId}>
                            {c.name}
                            {c.hpCurrent !== null && c.hpMax !== null
                              ? ` (HP ${c.hpCurrent}/${c.hpMax})`
                              : ''}
                          </option>
                        ))}
                      </select>
                    ))}
                    {enemyTargets.length === 0 && (
                      <p className="text-xs text-muted-foreground">No valid targets.</p>
                    )}
                  </div>
                </div>
              )}

              {/* Auto-hit dart allocator */}
              {selectedSpell && resolver?.kind === 'auto_hit' && dartCount > 0 && (
                <div>
                  <label className="text-xs uppercase tracking-wide text-muted-foreground">
                    Distribute darts — {totalDartsAllocated}/{dartCount} assigned
                  </label>
                  <div className="mt-1 space-y-1.5">
                    {enemyTargets.map((c) => {
                      const count = dartAlloc[c.combatantId] ?? 0;
                      return (
                        <div
                          key={c.combatantId}
                          className="flex items-center justify-between rounded-md border border-border/60 bg-muted/20 px-2 py-1.5"
                        >
                          <div>
                            <p className="text-xs font-medium">{c.name}</p>
                            {c.hpCurrent !== null && c.hpMax !== null && (
                              <p className="text-[10px] text-muted-foreground">
                                HP {c.hpCurrent}/{c.hpMax}
                              </p>
                            )}
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => adjustDart(c.combatantId, -1)}
                              disabled={count === 0}
                              className="flex h-6 w-6 items-center justify-center rounded border border-border/60 text-sm disabled:opacity-30"
                            >
                              −
                            </button>
                            <span className="w-4 text-center text-sm">{count}</span>
                            <button
                              type="button"
                              onClick={() => adjustDart(c.combatantId, 1)}
                              disabled={totalDartsAllocated >= dartCount}
                              className="flex h-6 w-6 items-center justify-center rounded border border-border/60 text-sm disabled:opacity-30"
                            >
                              +
                            </button>
                          </div>
                        </div>
                      );
                    })}
                    {enemyTargets.length === 0 && (
                      <p className="text-xs text-muted-foreground">No valid targets.</p>
                    )}
                  </div>
                </div>
              )}

              {/* Save / heal multi-select toggle grid */}
              {selectedSpell &&
                (resolver?.kind === 'save_half' ||
                  resolver?.kind === 'save_none' ||
                  resolver?.kind === 'heal') && (
                <div>
                  <label className="text-xs uppercase tracking-wide text-muted-foreground">
                    Targets ({resolver.kind === 'heal' ? 'allies' : 'enemies'})
                  </label>
                  <div className="mt-1 grid grid-cols-2 gap-1.5">
                    {(resolver.kind === 'heal' ? allyTargets : enemyTargets).map((c) => {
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
                    {(resolver.kind === 'heal' ? allyTargets : enemyTargets).length === 0 && (
                      <p className="col-span-2 text-xs text-muted-foreground">
                        No valid targets available.
                      </p>
                    )}
                  </div>
                </div>
              )}

              {/* Dice preview */}
              {diceShape && (
                <p className="flex items-center gap-1.5 rounded-md bg-muted/30 px-2 py-1.5 text-[11px] text-muted-foreground">
                  <Sparkles size={12} className="text-violet-300" />
                  {beamCount > 1
                    ? `${beamCount} beams · each ${diceShape.count}d${diceShape.faces}`
                    : resolver?.kind === 'auto_hit' && dartCount > 1
                    ? `${dartCount} darts · each 1d${diceShape.faces}`
                    : `Rolls ${diceShape.count}d${diceShape.faces}`}
                  {resolver && 'damageType' in resolver ? ` ${resolver.damageType}` : ''}
                  {resolver?.kind === 'save_half'
                    ? ' — targets save for half'
                    : resolver?.kind === 'save_none'
                    ? ' — save negates damage'
                    : ''}
                </p>
              )}
            </div>
          </>
        )}

        {/* ── Rolling phase ───────────────────────────────────────── */}
        {phase === 'rolling' && resolver && diceShape && (
          <div className="space-y-4">
            {/* Spell stats banner */}
            <div className="flex items-center gap-3 rounded-md bg-muted/30 px-3 py-2 text-xs">
              {spellAttackBonus !== null && resolver.kind === 'attack_roll' && (
                <span>
                  Attack bonus:{' '}
                  <span className="font-semibold text-sky-400">
                    {spellAttackBonus >= 0 ? '+' : ''}{spellAttackBonus}
                  </span>
                </span>
              )}
              {spellSaveDc !== null && (resolver.kind === 'save_half' || resolver.kind === 'save_none') && (
                <span>
                  Save DC:{' '}
                  <span className="font-semibold text-amber-400">{spellSaveDc}</span>
                  {' '}({resolver.save.toUpperCase()})
                </span>
              )}
              {spellMod !== null && resolver.kind === 'heal' && (
                <span>
                  Spell modifier:{' '}
                  <span className="font-semibold text-green-400">
                    {spellMod >= 0 ? '+' : ''}{spellMod}
                  </span>
                  {' '}added to healing
                </span>
              )}
            </div>

            {/* attack_roll: d20 + damage per beam */}
            {resolver.kind === 'attack_roll' && beamTargets.filter(Boolean).map((targetId, i) => {
              const target = combatants.find((c) => c.combatantId === targetId);
              const d20Val = parseInt(beamD20s[i] ?? '', 10);
              const isCrit = d20Val === 20;
              const total = isNaN(d20Val) ? null : d20Val + (spellAttackBonus ?? 0);
              const hitColor = target?.acVisible && target?.ac !== null && total !== null
                ? total >= target.ac ? 'text-green-400' : 'text-red-400'
                : 'text-foreground';

              return (
                <div key={i} className="rounded-md border border-border/50 bg-muted/10 p-3 space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium">
                      {beamCount > 1 ? `Beam ${i + 1}` : 'Attack'} → {target?.name ?? 'Target'}
                    </span>
                    {target?.acVisible && target?.ac !== null && (
                      <span className="text-muted-foreground">AC {target.ac}</span>
                    )}
                  </div>

                  {/* d20 roll */}
                  <div>
                    <label className="text-[10px] uppercase tracking-wide text-muted-foreground">
                      d20 Attack Roll
                    </label>
                    <div className="mt-1 flex items-center gap-2">
                      <Input
                        type="number"
                        min={1}
                        max={20}
                        placeholder="1–20"
                        value={beamD20s[i] ?? ''}
                        onChange={(e) => {
                          setBeamD20s((prev) => {
                            const next = [...prev];
                            next[i] = e.target.value;
                            return next;
                          });
                        }}
                        className="w-20 text-center font-bold"
                      />
                      {spellAttackBonus !== null && total !== null && (
                        <span className={`text-sm font-medium ${hitColor}`}>
                          + {spellAttackBonus} = {total}
                          {target?.acVisible && target?.ac !== null && (
                            <span className="ml-1 text-xs">
                              {isCrit ? '★ Crit!' : total >= target.ac ? '(Hit)' : '(Miss)'}
                            </span>
                          )}
                        </span>
                      )}
                      {isCrit && (
                        <span className="text-xs font-bold text-yellow-400">★ Critical Hit!</span>
                      )}
                    </div>
                  </div>

                  {/* Damage dice */}
                  <div>
                    <label className="text-[10px] uppercase tracking-wide text-muted-foreground">
                      Damage — {diceShape.count}d{diceShape.faces}
                      {isCrit && ' (double dice — Critical Hit)'}
                    </label>
                    <div className="mt-1 space-y-1">
                      {/* Base dice */}
                      <div className="flex gap-1 flex-wrap">
                        {Array.from({ length: diceShape.count }).map((_, j) => (
                          <Input
                            key={j}
                            type="number"
                            min={1}
                            max={diceShape.faces}
                            placeholder={`d${diceShape.faces}`}
                            value={beamDmgInputs[i]?.[j] ?? ''}
                            onChange={(e) => {
                              setBeamDmgInputs((prev) => {
                                const next = prev.map((a) => [...a]);
                                if (!next[i]) next[i] = Array(diceShape.count * 2).fill('');
                                next[i][j] = e.target.value;
                                return next;
                              });
                            }}
                            className="w-14 text-center"
                          />
                        ))}
                      </div>
                      {/* Extra crit dice */}
                      {isCrit && (
                        <div className="flex gap-1 flex-wrap">
                          <span className="self-center text-[10px] text-yellow-400 mr-1">+crit:</span>
                          {Array.from({ length: diceShape.count }).map((_, j) => (
                            <Input
                              key={j}
                              type="number"
                              min={1}
                              max={diceShape.faces}
                              placeholder={`d${diceShape.faces}`}
                              value={beamDmgInputs[i]?.[diceShape.count + j] ?? ''}
                              onChange={(e) => {
                                setBeamDmgInputs((prev) => {
                                  const next = prev.map((a) => [...a]);
                                  if (!next[i]) next[i] = Array(diceShape.count * 2).fill('');
                                  next[i][diceShape.count + j] = e.target.value;
                                  return next;
                                });
                              }}
                              className="w-14 text-center border-yellow-600/60"
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}

            {/* save_half / save_none: damage dice only */}
            {(resolver.kind === 'save_half' || resolver.kind === 'save_none') && (
              <div className="space-y-2">
                <div>
                  <label className="text-[10px] uppercase tracking-wide text-muted-foreground">
                    Damage — {diceShape.count}d{diceShape.faces}
                  </label>
                  <div className="flex gap-1 flex-wrap mt-1">
                    {flatDmgInputs.map((v, j) => (
                      <Input
                        key={j}
                        type="number"
                        min={1}
                        max={diceShape.faces}
                        placeholder={`d${diceShape.faces}`}
                        value={v}
                        onChange={(e) => {
                          setFlatDmgInputs((prev) => {
                            const next = [...prev];
                            next[j] = e.target.value;
                            return next;
                          });
                        }}
                        className="w-14 text-center"
                      />
                    ))}
                  </div>
                  <p className="mt-1 text-[10px] text-muted-foreground">
                    Targets make {resolver.save.toUpperCase()} saving throws (DC {spellSaveDc ?? '?'}) — handled automatically.
                  </p>
                </div>
              </div>
            )}

            {/* auto_hit: one damage die per dart, grouped by target */}
            {resolver.kind === 'auto_hit' && (() => {
              let offset = 0;
              return (
                <div className="space-y-3">
                  {Object.entries(dartAlloc).map(([tgtId, count]) => {
                    const target = combatants.find((c) => c.combatantId === tgtId);
                    const start = offset;
                    offset += count;
                    return (
                      <div key={tgtId}>
                        <label className="text-[10px] uppercase tracking-wide text-muted-foreground">
                          {target?.name ?? tgtId} — {count} dart{count > 1 ? 's' : ''} (1d{diceShape.faces} each)
                        </label>
                        <div className="flex gap-1 flex-wrap mt-1">
                          {Array.from({ length: count }).map((_, j) => (
                            <Input
                              key={j}
                              type="number"
                              min={1}
                              max={diceShape.faces}
                              placeholder={`d${diceShape.faces}`}
                              value={flatDmgInputs[start + j] ?? ''}
                              onChange={(e) => {
                                setFlatDmgInputs((prev) => {
                                  const next = [...prev];
                                  next[start + j] = e.target.value;
                                  return next;
                                });
                              }}
                              className="w-14 text-center"
                            />
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })()}

            {/* heal: healing dice */}
            {resolver.kind === 'heal' && (
              <div>
                <label className="text-[10px] uppercase tracking-wide text-muted-foreground">
                  Healing — {diceShape.count}d{diceShape.faces}
                  {spellMod !== null && ` + ${spellMod} (spell mod)`}
                </label>
                <div className="flex gap-1 flex-wrap mt-1">
                  {flatDmgInputs.map((v, j) => (
                    <Input
                      key={j}
                      type="number"
                      min={1}
                      max={diceShape.faces}
                      placeholder={`d${diceShape.faces}`}
                      value={v}
                      onChange={(e) => {
                        setFlatDmgInputs((prev) => {
                          const next = [...prev];
                          next[j] = e.target.value;
                          return next;
                        });
                      }}
                      className="w-14 text-center"
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {mutation.isError && (
          <p className="text-xs text-red-400">
            {(mutation.error as Error)?.message ?? 'Failed to cast spell. Check remaining slots and try again.'}
          </p>
        )}

        <DialogFooter>
          {phase === 'setup' ? (
            <>
              <Button variant="outline" onClick={() => handleClose(false)}>
                Cancel
              </Button>
              <Button
                onClick={enterRollingPhase}
                disabled={!canProceed}
              >
                {!resolver || !diceShape
                  ? (mutation.isPending ? 'Casting…' : 'Cast')
                  : (
                    <>
                      Roll Dice <ChevronRight size={14} className="ml-1" />
                    </>
                  )}
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={() => setPhase('setup')}>
                Back
              </Button>
              <Button
                onClick={() => mutation.mutate()}
                disabled={!canCast}
              >
                {mutation.isPending ? 'Casting…' : 'Cast Spell'}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
