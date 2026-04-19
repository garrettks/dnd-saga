// Shared D&D Beyond character parsing utilities.
// Used by both the live sync endpoint (characters.ts) and the
// DM JSON import endpoint (members.ts).
import { computeDdbSnapshot } from './ddbCompute';

export interface DdbAbilityScore { value: number }
export interface DdbModifier {
  type?: string;
  subType: string;
  value?: number;
  friendlySubtypeName?: string;
  friendlyTypeName?: string;
}
export interface DdbSpell {
  definition: {
    name: string; level: number; concentration: boolean;
    spellGroups?: Array<{ slug?: string }>;
  };
  prepared: boolean;
}
export interface DdbItem {
  definition: { name: string; slug?: string; weight?: number; };
  quantity: number; equipped: boolean;
}

// Class / subclass / racial / feat / background features share this shape
// in the DDB v5 payload.
export interface DdbFeatureDefinition {
  id?: number;
  name: string;
  description?: string | null;
  snippet?: string | null;
  requiredLevel?: number | null;
}

export interface DdbClass {
  level: number;
  definition: {
    name: string;
    classFeatures?: DdbFeatureDefinition[];
  };
  subclassDefinition?: {
    name: string;
    classFeatures?: DdbFeatureDefinition[];
  };
}

export interface DdbRace {
  fullName: string;
  weightSpeeds?: {
    normal?: { walk?: number; fly?: number; swim?: number; climb?: number; burrow?: number };
  };
  racialTraits?: Array<{ definition: DdbFeatureDefinition }>;
}

export interface DdbBackground {
  definition?: {
    name?: string | null;
    description?: string | null;
    featureName?: string | null;
    featureDescription?: string | null;
  } | null;
}

export interface DdbFeat {
  definition: DdbFeatureDefinition;
}

export interface DdbTraits {
  personalityTraits?: string | null;
  ideals?: string | null;
  bonds?: string | null;
  flaws?: string | null;
  appearance?: string | null;
}

export interface DdbCharacterData {
  id: number;
  name: string;
  baseHitPoints: number;
  bonusHitPoints: number | null;
  overrideHitPoints: number | null;
  removedHitPoints: number;
  temporaryHitPoints: number | null;
  armorClass?: number | null;
  initiative?: number | null;
  speed?: { walk?: number };
  race: DdbRace;
  background: DdbBackground | null;
  stats: Array<DdbAbilityScore & { id?: number }>;
  bonusStats: Array<DdbAbilityScore & { id?: number }>;
  overrideStats: Array<DdbAbilityScore & { id?: number }>;
  modifiers: {
    class?: DdbModifier[];
    race?: DdbModifier[];
    background?: DdbModifier[];
    feat?: DdbModifier[];
    item?: DdbModifier[];
    condition?: DdbModifier[];
  };
  classes: DdbClass[];
  feats?: DdbFeat[];
  alignmentId?: number | null;
  traits?: DdbTraits | null;
  currencies: { cp: number; sp: number; ep: number; gp: number; pp: number };
  spells: { class?: DdbSpell[]; known?: DdbSpell[]; race?: DdbSpell[]; feat?: DdbSpell[]; item?: DdbSpell[]; background?: DdbSpell[] };
  inventory: DdbItem[];
  classSpells?: Array<{ spells: DdbSpell[] }>;
  spellSlots?: Array<{ level?: number; used?: number; available?: number }>;
  pactMagic?: Array<{ level?: number; used?: number; available?: number }>;
  customSenses?: Array<{ name?: string; value?: number | null }>;
  customSpeeds?: Array<{ name?: string; value?: number | null }>;
  deathSaves?: { successCount?: number | null; failCount?: number | null; isStabilized?: boolean | null } | null;
  conditions?: Array<{ name?: string } | string> | null;
  inspiration?: boolean | null;
  actions?: Record<string, Array<Record<string, unknown>> | undefined>;
}

function resolveAbility(
  base: DdbAbilityScore[],
  bonus: DdbAbilityScore[],
  override: DdbAbilityScore[],
  idx: number
): number {
  if (override[idx]?.value) return override[idx].value;
  return (base[idx]?.value ?? 10) + (bonus[idx]?.value ?? 0);
}

// Sums HP-granting modifiers across all sources (race/class/background/feat/item/condition).
// DDB encodes feats like Tough (+2/level) and Hill Dwarf's Dwarven Toughness (+1/level)
// as modifiers with subType "hit-points-per-level". Flat HP bonuses use "hit-points".
function computeHpFromModifiers(
  modifiers: DdbCharacterData['modifiers'],
  level: number
): number {
  const buckets = [
    modifiers?.race,
    modifiers?.class,
    modifiers?.background,
    modifiers?.feat,
    modifiers?.item,
    modifiers?.condition,
  ];
  let total = 0;
  for (const bucket of buckets) {
    if (!bucket) continue;
    for (const mod of bucket) {
      if (mod.subType === 'hit-points-per-level') {
        total += (mod.value ?? 0) * level;
      } else if (mod.subType === 'hit-points') {
        total += mod.value ?? 0;
      }
    }
  }
  return total;
}

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

// Feature definitions in DDB sometimes contain HTML and/or embedded JSON
// references. We flatten aggressively — the advisor doesn't need markup,
// just readable prose.
function cleanFeatureText(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export interface CharacterTrait {
  source: 'class' | 'subclass' | 'race' | 'feat' | 'background';
  className?: string;   // populated for class/subclass traits
  subclass?: string;    // populated for subclass traits
  name: string;
  slug: string;
  description: string;
  level?: number | null;
}

// Collect every feature/trait the character currently has access to,
// flattened into a single catalog the advisor + embeddings can consume.
//
// Class/subclass features respect `requiredLevel` against the *per-class*
// level (important for multiclassers). Racial traits, feats, and the
// background feature always apply if present.
function collectTraits(d: DdbCharacterData): CharacterTrait[] {
  const traits: CharacterTrait[] = [];

  for (const klass of d.classes ?? []) {
    const className = klass.definition?.name ?? 'Unknown';
    const classLevel = klass.level ?? 0;
    const subclassName = klass.subclassDefinition?.name;

    for (const feat of klass.definition?.classFeatures ?? []) {
      if ((feat.requiredLevel ?? 0) > classLevel) continue;
      const desc = cleanFeatureText(feat.description ?? feat.snippet);
      if (!feat.name) continue;
      traits.push({
        source: 'class',
        className,
        name: feat.name,
        slug: `class-${slugify(className)}-${slugify(feat.name)}`,
        description: desc,
        level: feat.requiredLevel ?? null,
      });
    }

    if (klass.subclassDefinition) {
      for (const feat of klass.subclassDefinition.classFeatures ?? []) {
        if ((feat.requiredLevel ?? 0) > classLevel) continue;
        const desc = cleanFeatureText(feat.description ?? feat.snippet);
        if (!feat.name) continue;
        traits.push({
          source: 'subclass',
          className,
          subclass: subclassName,
          name: feat.name,
          slug: `subclass-${slugify(subclassName ?? 'unknown')}-${slugify(feat.name)}`,
          description: desc,
          level: feat.requiredLevel ?? null,
        });
      }
    }
  }

  for (const rt of d.race?.racialTraits ?? []) {
    const def = rt.definition;
    if (!def?.name) continue;
    traits.push({
      source: 'race',
      name: def.name,
      slug: `race-${slugify(def.name)}`,
      description: cleanFeatureText(def.description ?? def.snippet),
      level: def.requiredLevel ?? null,
    });
  }

  for (const f of d.feats ?? []) {
    const def = f.definition;
    if (!def?.name) continue;
    traits.push({
      source: 'feat',
      name: def.name,
      slug: `feat-${slugify(def.name)}`,
      description: cleanFeatureText(def.description ?? def.snippet),
    });
  }

  const bgDef = d.background?.definition;
  if (bgDef?.featureName) {
    traits.push({
      source: 'background',
      name: bgDef.featureName,
      slug: `background-${slugify(bgDef.featureName)}`,
      description: cleanFeatureText(bgDef.featureDescription ?? bgDef.description),
    });
  }

  return traits;
}

export interface CharacterProficiencies {
  skills: string[];
  savingThrows: string[];
  languages: string[];
  armor: string[];
  weapons: string[];
  tools: string[];
  expertise: string[];
}

// DDB represents proficiencies as `modifiers` with type='proficiency' and a
// subType/friendlySubtypeName describing what. We group them heuristically
// by subType suffix; anything unrecognised falls into `tools` as a catchall.
function collectProficiencies(
  modifiers: DdbCharacterData['modifiers']
): CharacterProficiencies {
  const skills = new Set<string>();
  const savingThrows = new Set<string>();
  const languages = new Set<string>();
  const armor = new Set<string>();
  const weapons = new Set<string>();
  const tools = new Set<string>();
  const expertise = new Set<string>();

  const buckets = [
    modifiers?.class, modifiers?.race, modifiers?.background,
    modifiers?.feat, modifiers?.item, modifiers?.condition,
  ];

  for (const bucket of buckets) {
    if (!bucket) continue;
    for (const mod of bucket) {
      const label = mod.friendlySubtypeName?.trim();
      if (!label) continue;
      const sub = mod.subType ?? '';
      const type = mod.type ?? '';

      if (type === 'expertise') {
        expertise.add(label);
      } else if (type === 'language') {
        languages.add(label);
      } else if (type === 'proficiency') {
        if (sub.endsWith('-saving-throws')) savingThrows.add(label);
        else if (sub.startsWith('light-armor') || sub.startsWith('medium-armor') ||
                 sub.startsWith('heavy-armor') || sub === 'shields') armor.add(label);
        else if (sub.startsWith('simple-weapons') || sub.startsWith('martial-weapons') ||
                 sub.endsWith('-weapon') || sub.endsWith('-weapons')) weapons.add(label);
        else if (sub === 'common' || sub === 'dwarvish' || sub === 'elvish' ||
                 sub === 'giant' || sub === 'gnomish' || sub === 'goblin' ||
                 sub === 'halfling' || sub === 'orc' || sub === 'abyssal' ||
                 sub === 'celestial' || sub === 'draconic' || sub === 'deep-speech' ||
                 sub === 'infernal' || sub === 'primordial' || sub === 'sylvan' ||
                 sub === 'undercommon') languages.add(label);
        else if (sub.includes('tools') || sub.includes('-kit') ||
                 sub.includes('supplies') || sub.includes('instrument')) tools.add(label);
        else skills.add(label);
      }
    }
  }

  return {
    skills: [...skills].sort(),
    savingThrows: [...savingThrows].sort(),
    languages: [...languages].sort(),
    armor: [...armor].sort(),
    weapons: [...weapons].sort(),
    tools: [...tools].sort(),
    expertise: [...expertise].sort(),
  };
}

// https://www.dndbeyond.com/ lookup table — stable over the life of 5e.
const ALIGNMENT_BY_ID: Record<number, string> = {
  1: 'Lawful Good', 2: 'Neutral Good', 3: 'Chaotic Good',
  4: 'Lawful Neutral', 5: 'Neutral', 6: 'Chaotic Neutral',
  7: 'Lawful Evil', 8: 'Neutral Evil', 9: 'Chaotic Evil',
  10: 'Unaligned',
};

function collectPersonality(d: DdbCharacterData): {
  alignment: string | null;
  personalityTraits: string | null;
  ideals: string | null;
  bonds: string | null;
  flaws: string | null;
} {
  return {
    alignment: d.alignmentId ? (ALIGNMENT_BY_ID[d.alignmentId] ?? null) : null,
    personalityTraits: d.traits?.personalityTraits?.trim() || null,
    ideals: d.traits?.ideals?.trim() || null,
    bonds: d.traits?.bonds?.trim() || null,
    flaws: d.traits?.flaws?.trim() || null,
  };
}

export interface MulticlassEntry {
  class: string;
  subclass: string | null;
  level: number;
}

function collectMulticlass(classes: DdbClass[]): MulticlassEntry[] {
  return (classes ?? []).map((c) => ({
    class: c.definition?.name ?? 'Unknown',
    subclass: c.subclassDefinition?.name ?? null,
    level: c.level ?? 0,
  }));
}

export function mapDdbToCharacter(d: DdbCharacterData) {
  const primaryClass = d.classes?.[0];
  const level = d.classes?.reduce((sum, c) => sum + c.level, 0) ?? 1;
  const cls = primaryClass?.definition.name ?? 'Unknown';
  const subclass = primaryClass?.subclassDefinition?.name ?? null;
  const computed = computeDdbSnapshot(d as any, level);
  const str = computed.abilities.str;
  const dex = computed.abilities.dex;
  const con = computed.abilities.con;
  const int = computed.abilities.int;
  const wis = computed.abilities.wis;
  const cha = computed.abilities.cha;

  // If the user set an override, DDB uses it verbatim and ignores base/bonus/modifiers.
  // Otherwise, sum base HP + user bonus HP + modifier-granted HP (Tough, Dwarven Toughness, etc.).
  const hpMax = d.overrideHitPoints
    ?? (d.baseHitPoints + (d.bonusHitPoints ?? 0) + computeHpFromModifiers(d.modifiers, level));
  const hpCurrent = Math.max(0, hpMax - (d.removedHitPoints ?? 0));
  const hpTemp = d.temporaryHitPoints ?? 0;
  const ac = computed.ac;
  const speed = computed.speeds.walk || null;
  const initiativeMod = computed.initiativeBonus;
  const proficiencyBonus = computed.proficiencyBonus;
  const spells = computed.spells;
  const spellSlots: Record<string, number> = {};
  const spellSlotsMax: Record<string, number> = {};
  for (const casting of computed.spellcasting) {
    for (const [slotLevel, count] of Object.entries(casting.slots)) {
      spellSlots[slotLevel] = Math.max(spellSlots[slotLevel] ?? 0, count);
    }
    for (const [slotLevel, count] of Object.entries(casting.slotsMax)) {
      spellSlotsMax[slotLevel] = Math.max(spellSlotsMax[slotLevel] ?? 0, count);
    }
  }

  const inventory = (d.inventory ?? []).map((it) => ({
    itemId: crypto.randomUUID(),
    name: it.definition.name,
    slug: it.definition.slug ?? null,
    quantity: it.quantity,
    weight: it.definition.weight ?? null,
    equipped: it.equipped,
  }));

  const currency = d.currencies ?? { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 };

  // New: richer profile data for the advisor / embeddings.
  const traits = collectTraits(d);
  const proficiencies = collectProficiencies(d.modifiers ?? {});
  const multiclass = collectMulticlass(d.classes ?? []);
  const personality = collectPersonality(d);

  return {
    name: d.name,
    class: cls,
    subclass,
    level,
    race: d.race?.fullName ?? null,
    background: d.background?.definition?.name ?? null,
    str, dex, con, int: int, wis, cha,
    hpCurrent, hpMax, hpTemp, ac, speed,
    initiative_modifier: initiativeMod,
    proficiency_bonus: proficiencyBonus,
    speeds: JSON.stringify(computed.speeds),
    senses: JSON.stringify(computed.senses),
    passive_perception: computed.passiveScores.perception,
    passive_insight: computed.passiveScores.insight,
    passive_investigation: computed.passiveScores.investigation,
    hit_dice: JSON.stringify(computed.hitDice),
    death_save_successes: computed.deathSaves.successes,
    death_save_failures: computed.deathSaves.failures,
    damage_resistances: computed.damageResistances,
    damage_immunities: computed.damageImmunities,
    damage_vulnerabilities: computed.damageVulnerabilities,
    condition_immunities: computed.conditionImmunities,
    active_conditions: computed.activeConditions,
    inspiration: computed.inspiration,
    spellcasting: JSON.stringify(computed.spellcasting),
    attacks: JSON.stringify(computed.attacks),
    spell_slots: JSON.stringify(spellSlots),
    spell_slots_max: JSON.stringify(spellSlotsMax),
    spells: JSON.stringify(spells),
    inventory: JSON.stringify(inventory),
    saving_throws: JSON.stringify(computed.savingThrows),
    skills: JSON.stringify(computed.skills),
    currency: JSON.stringify(currency),
    traits: JSON.stringify(traits),
    proficiencies: JSON.stringify(proficiencies),
    multiclass: JSON.stringify(multiclass),
    personality: JSON.stringify(personality),
    // Raw objects are handy for callers that want to feed the embeddings
    // pipeline directly without re-parsing JSON.
    _traits: traits,
    _proficiencies: proficiencies,
    _multiclass: multiclass,
    _personality: personality,
  };
}

// Accept either { data: DdbCharacterData } or DdbCharacterData directly
export function extractDdbData(raw: unknown): DdbCharacterData {
  const obj = raw as Record<string, unknown>;
  if (obj.data && typeof obj.data === 'object') {
    return obj.data as DdbCharacterData;
  }
  return obj as unknown as DdbCharacterData;
}
