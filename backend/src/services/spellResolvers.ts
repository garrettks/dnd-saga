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
  /** Per-projectile damage dice. For multi-beam spells each beam rolls this independently. */
  dice: (slotLevel: number, casterLevel: number) => { count: number; faces: number };
  /** Number of independent beams/rays. Each can target any creature. Defaults to 1. */
  beams?: (slotLevel: number, casterLevel: number) => number;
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
    dice: () => ({ count: 1, faces: 10 }),
    beams: (_slot, casterLevel) =>
      casterLevel >= 17 ? 4 : casterLevel >= 11 ? 3 : casterLevel >= 5 ? 2 : 1,
  },
  'scorching ray': {
    kind: 'attack_roll',
    damageType: 'fire',
    dice: () => ({ count: 2, faces: 6 }),
    beams: (slot) => 3 + Math.max(0, slot - 2),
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

// ---------------------------------------------------------------------------
// Serializable resolver shape — safe to JSON-encode and send to the frontend.
// Function fields from SpellResolver are converted to lookup tables.
// ---------------------------------------------------------------------------

export interface DiceSpec {
  count: number;
  faces: number;
  bonus?: number;
  addsSpellMod?: boolean;
}

export type SpellResolverData =
  | { kind: 'narration_only' }
  | {
      kind: 'attack_roll';
      damageType: string;
      diceBySlot?: Record<string, DiceSpec>;
      diceByCharLevel?: Record<string, DiceSpec>;
    }
  | {
      kind: 'save_half' | 'save_none';
      save: string;
      damageType: string;
      diceBySlot?: Record<string, DiceSpec>;
      diceByCharLevel?: Record<string, DiceSpec>;
    }
  | {
      kind: 'auto_hit';
      damageType: string;
      dicePerDart: DiceSpec;
      dartsPerSlot?: Record<string, number>;
    }
  | {
      kind: 'heal';
      diceBySlot: Record<string, DiceSpec>;
      addsSpellMod: boolean;
    };

export interface SpellInfo {
  name: string;
  index: string;
  castingTime: string;
  concentration: boolean;
  resolver: SpellResolverData;
}

// ---------------------------------------------------------------------------
// Raw API shape (only the fields we consume)
// ---------------------------------------------------------------------------

interface SrdDamageBlock {
  damage_type?: { index: string };
  damage_at_slot_level?: Record<string, string>;
  damage_at_character_level?: Record<string, string>;
}

interface SrdDcBlock {
  dc_type: { index: string };
  dc_success: string; // "half" | "none" | "other"
}

interface SrdSpellData {
  index: string;
  name: string;
  level: number;
  casting_time: string;
  concentration: boolean;
  damage?: SrdDamageBlock;
  dc?: SrdDcBlock;
  heal_at_slot_level?: Record<string, string>;
  attack_type?: string;
}

// ---------------------------------------------------------------------------
// Dice string parser: "8d6", "1d4 + 1", "1d8 + MOD"
// ---------------------------------------------------------------------------

function parseDiceString(s: string): DiceSpec {
  const addsSpellMod = /MOD/i.test(s);
  const cleaned = s.replace(/\+?\s*MOD/i, '').trim().replace(/\+$/, '').trim();
  const match = cleaned.match(/^(\d+)d(\d+)(?:\s*\+\s*(\d+))?$/i);
  if (!match) return { count: 1, faces: 6 };
  return {
    count: parseInt(match[1], 10),
    faces: parseInt(match[2], 10),
    ...(match[3] ? { bonus: parseInt(match[3], 10) } : {}),
    ...(addsSpellMod ? { addsSpellMod: true } : {}),
  };
}

function parseSlotTable(raw: Record<string, string>): Record<string, DiceSpec> {
  const out: Record<string, DiceSpec> = {};
  for (const [k, v] of Object.entries(raw)) out[k] = parseDiceString(v);
  return out;
}

// ---------------------------------------------------------------------------
// Derive a serializable resolver from raw SRD data
// ---------------------------------------------------------------------------

export function deriveResolverFromSrd(data: SrdSpellData): SpellResolverData {
  const dmg = data.damage;
  const dc = data.dc;
  const heal = data.heal_at_slot_level;

  if (data.attack_type && dmg?.damage_type) {
    return {
      kind: 'attack_roll',
      damageType: dmg.damage_type.index,
      ...(dmg.damage_at_slot_level ? { diceBySlot: parseSlotTable(dmg.damage_at_slot_level) } : {}),
      ...(dmg.damage_at_character_level ? { diceByCharLevel: parseSlotTable(dmg.damage_at_character_level) } : {}),
    };
  }

  if (dc && dmg?.damage_type) {
    return {
      kind: dc.dc_success === 'half' ? 'save_half' : 'save_none',
      save: dc.dc_type.index,
      damageType: dmg.damage_type.index,
      ...(dmg.damage_at_slot_level ? { diceBySlot: parseSlotTable(dmg.damage_at_slot_level) } : {}),
      ...(dmg.damage_at_character_level ? { diceByCharLevel: parseSlotTable(dmg.damage_at_character_level) } : {}),
    };
  }

  if (heal) {
    const diceBySlot = parseSlotTable(heal);
    const addsSpellMod = Object.values(heal).some((v) => /MOD/i.test(v));
    return { kind: 'heal', diceBySlot, addsSpellMod };
  }

  // Damage with no attack roll and no save (e.g. Magic Missile — but that
  // is overridden in the hand registry with dart counts; here we treat it
  // as a single-target auto-hit which is correct for other similar spells).
  if (dmg?.damage_type) {
    const slotEntries = dmg.damage_at_slot_level ?? dmg.damage_at_character_level ?? {};
    const firstDice = Object.values(slotEntries)[0] ?? '1d6';
    return {
      kind: 'auto_hit',
      damageType: dmg.damage_type.index,
      dicePerDart: parseDiceString(firstDice),
    };
  }

  return { kind: 'narration_only' };
}

// ---------------------------------------------------------------------------
// Convert serializable resolver data back to a function-based SpellResolver
// so the encounter endpoint can use it for mechanics without changes.
// ---------------------------------------------------------------------------

function diceSpecToFn(
  diceBySlot: Record<string, DiceSpec> | undefined,
  diceByCharLevel: Record<string, DiceSpec> | undefined,
): ((slot: number, charLevel: number) => { count: number; faces: number }) {
  return (slot: number, charLevel: number) => {
    if (diceByCharLevel && slot === 0) {
      const thresholds = Object.keys(diceByCharLevel).map(Number).sort((a, b) => b - a);
      for (const t of thresholds) {
        if (charLevel >= t) return diceByCharLevel[String(t)] ?? { count: 1, faces: 6 };
      }
    }
    if (diceBySlot) {
      const spec = diceBySlot[String(slot)];
      if (spec) return spec;
      // Fall back to highest available slot
      const highest = Object.keys(diceBySlot).map(Number).sort((a, b) => b - a)[0];
      return diceBySlot[String(highest)] ?? { count: 1, faces: 6 };
    }
    return { count: 1, faces: 6 };
  };
}

function resolverDataToSpellResolver(data: SpellResolverData): SpellResolver {
  switch (data.kind) {
    case 'attack_roll':
      return {
        kind: 'attack_roll',
        damageType: data.damageType as DamageType,
        dice: diceSpecToFn(data.diceBySlot, data.diceByCharLevel),
      };
    case 'save_half':
      return {
        kind: 'save_half',
        save: data.save as 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha',
        damageType: data.damageType as DamageType,
        dice: (slot: number) => diceSpecToFn(data.diceBySlot, data.diceByCharLevel)(slot, 1),
      };
    case 'save_none':
      return {
        kind: 'save_none',
        save: data.save as 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha',
        damageType: data.damageType as DamageType,
        dice: diceSpecToFn(data.diceBySlot, data.diceByCharLevel),
      };
    case 'heal': {
      const fn = diceSpecToFn(data.diceBySlot, undefined);
      return {
        kind: 'heal',
        addsSpellMod: data.addsSpellMod,
        dice: (slot: number) => fn(slot, 1),
      };
    }
    case 'auto_hit':
      return {
        kind: 'auto_hit',
        damageType: data.damageType as DamageType,
        dice: () => data.dicePerDart,
        perDartBonus: data.dicePerDart.bonus,
        darts: data.dartsPerSlot
          ? (slot: number) => data.dartsPerSlot![String(slot)] ?? 1
          : undefined,
      };
    default:
      return { kind: 'narration_only', notes: '' };
  }
}

// ---------------------------------------------------------------------------
// Async DB lookup — called as fallback when hand registry has no entry.
// Requires a pg Pool or PoolClient with a .query() method.
// ---------------------------------------------------------------------------

interface Queryable {
  query<T extends Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<{ rows: T[] }>;
}

export async function resolveSpellFromDb(
  spellName: string,
  db: Queryable,
): Promise<SpellResolver | null> {
  const { rows } = await db.query<{ data: SrdSpellData }>(
    `SELECT data FROM srd_spells WHERE lower(name) = lower($1) LIMIT 1`,
    [spellName.trim()]
  );
  if (!rows[0]) return null;
  const resolverData = deriveResolverFromSrd(rows[0].data);
  if (resolverData.kind === 'narration_only') return null;
  return resolverDataToSpellResolver(resolverData);
}

export async function getSpellInfoFromDb(
  names: string[],
  db: Queryable,
): Promise<SpellInfo[]> {
  if (names.length === 0) return [];
  const { rows } = await db.query<{
    index: string;
    name: string;
    casting_time: string;
    concentration: boolean;
    data: SrdSpellData;
  }>(
    `SELECT index, name, casting_time, concentration, data
       FROM srd_spells
      WHERE lower(name) = ANY($1::text[])`,
    [names.map((n) => n.trim().toLowerCase())]
  );
  return rows.map((row) => ({
    index: row.index,
    name: row.name,
    castingTime: row.casting_time ?? '1 action',
    concentration: row.concentration,
    resolver: deriveResolverFromSrd(row.data),
  }));
}
