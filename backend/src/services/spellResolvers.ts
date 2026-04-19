// Minimal SRD spell resolver registry.
//
// Each entry knows how a spell translates into mechanics (attack roll, save
// for half, auto-hit, pure heal, or narrate-only). The encounter cast-spell
// endpoint dispatches against this table; spells not in the registry still
// cast (and consume a slot) but skip mechanical resolution — the DM narrates
// the effect manually.
//
// Damage dice are expressed as individual d-faces so the client (which rolls
// physical dice and enters face values) maps 1:1 with the resolver's expected
// count. We keep the list small on purpose — additive expansion is cheap.

export type DamageType =
  | 'acid' | 'bludgeoning' | 'cold' | 'fire' | 'force' | 'lightning'
  | 'necrotic' | 'piercing' | 'poison' | 'psychic' | 'radiant' | 'slashing'
  | 'thunder';

export type SpellResolverKind = 'attack_roll' | 'save_half' | 'save_none' | 'auto_hit' | 'heal' | 'narration_only';

export interface SpellAttackRoll {
  kind: 'attack_roll';
  damageType: DamageType;
  dice: (slotLevel: number, casterLevel: number) => { count: number; faces: number };
}
export interface SpellSaveHalf {
  kind: 'save_half';
  save: 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha';
  damageType: DamageType;
  dice: (slotLevel: number) => { count: number; faces: number };
}
export interface SpellSaveNone {
  kind: 'save_none';
  save: 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha';
  damageType: DamageType;
  dice: (slotLevel: number, casterLevel: number) => { count: number; faces: number };
}
export interface SpellAutoHit {
  kind: 'auto_hit';
  damageType: DamageType;
  dice: (slotLevel: number) => { count: number; faces: number };
  perDartBonus?: number;
  darts?: (slotLevel: number) => number;
}
export interface SpellHeal {
  kind: 'heal';
  dice: (slotLevel: number) => { count: number; faces: number };
  addsSpellMod: boolean;
}
export interface SpellNarration {
  kind: 'narration_only';
  notes: string;
}
export type SpellResolver = SpellAttackRoll | SpellSaveHalf | SpellSaveNone | SpellAutoHit | SpellHeal | SpellNarration;

const cantripScaling = (baseCount: number) => (slotLevel: number, casterLevel: number) => {
  if (slotLevel > 0) return { count: baseCount, faces: 10 };
  const steps = (casterLevel >= 17 ? 3 : casterLevel >= 11 ? 2 : casterLevel >= 5 ? 1 : 0);
  return { count: baseCount + steps, faces: 10 };
};

// Keyed by lowercase spell name.
const REGISTRY: Record<string, SpellResolver> = {
  'fire bolt': {
    kind: 'attack_roll',
    damageType: 'fire',
    dice: cantripScaling(1),
  },
  'eldritch blast': {
    kind: 'attack_roll',
    damageType: 'force',
    dice: (_slot, casterLevel) => ({
      count: casterLevel >= 17 ? 4 : casterLevel >= 11 ? 3 : casterLevel >= 5 ? 2 : 1,
      faces: 10,
    }),
  },
  'ray of frost': {
    kind: 'attack_roll',
    damageType: 'cold',
    dice: (slot, casterLevel) => ({
      count: slot > 0 ? 1 : casterLevel >= 17 ? 4 : casterLevel >= 11 ? 3 : casterLevel >= 5 ? 2 : 1,
      faces: 8,
    }),
  },
  'sacred flame': {
    kind: 'save_none',
    save: 'dex',
    damageType: 'radiant',
    dice: (slot, casterLevel) => ({
      count: slot > 0 ? 1 : casterLevel >= 17 ? 4 : casterLevel >= 11 ? 3 : casterLevel >= 5 ? 2 : 1,
      faces: 8,
    }),
  },
  'guiding bolt': {
    kind: 'attack_roll',
    damageType: 'radiant',
    dice: (slot) => ({ count: 4 + Math.max(0, slot - 1), faces: 6 }),
  },
  'magic missile': {
    kind: 'auto_hit',
    damageType: 'force',
    dice: () => ({ count: 1, faces: 4 }),
    perDartBonus: 1,
    darts: (slot) => 3 + Math.max(0, slot - 1),
  },
  'burning hands': {
    kind: 'save_half',
    save: 'dex',
    damageType: 'fire',
    dice: (slot) => ({ count: 3 + Math.max(0, slot - 1), faces: 6 }),
  },
  'thunderwave': {
    kind: 'save_half',
    save: 'con',
    damageType: 'thunder',
    dice: (slot) => ({ count: 2 + Math.max(0, slot - 1), faces: 8 }),
  },
  'shatter': {
    kind: 'save_half',
    save: 'con',
    damageType: 'thunder',
    dice: (slot) => ({ count: 3 + Math.max(0, slot - 2), faces: 8 }),
  },
  'fireball': {
    kind: 'save_half',
    save: 'dex',
    damageType: 'fire',
    dice: (slot) => ({ count: 8 + Math.max(0, slot - 3), faces: 6 }),
  },
  'lightning bolt': {
    kind: 'save_half',
    save: 'dex',
    damageType: 'lightning',
    dice: (slot) => ({ count: 8 + Math.max(0, slot - 3), faces: 6 }),
  },
  'cure wounds': {
    kind: 'heal',
    dice: (slot) => ({ count: slot, faces: 8 }),
    addsSpellMod: true,
  },
  'healing word': {
    kind: 'heal',
    dice: (slot) => ({ count: slot, faces: 4 }),
    addsSpellMod: true,
  },
  'mass healing word': {
    kind: 'heal',
    dice: (slot) => ({ count: 1 + Math.max(0, slot - 3), faces: 4 }),
    addsSpellMod: true,
  },
  'spiritual weapon': {
    kind: 'attack_roll',
    damageType: 'force',
    dice: (slot) => ({ count: 1 + Math.floor(Math.max(0, slot - 2) / 2), faces: 8 }),
  },
  'inflict wounds': {
    kind: 'attack_roll',
    damageType: 'necrotic',
    dice: (slot) => ({ count: 3 + Math.max(0, slot - 1), faces: 10 }),
  },
};

export function resolveSpell(spellName: string): SpellResolver | null {
  return REGISTRY[spellName.trim().toLowerCase()] ?? null;
}
