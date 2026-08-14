// Shared D&D Beyond character parsing utilities.
// Used by both the live sync endpoint (characters.ts) and the
// DM JSON import endpoint (members.ts).
import type { QueryResult, QueryResultRow } from 'pg';
import { computeDdbSnapshot } from './ddbCompute';
import { query } from '../db/client';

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

export interface DdbNotes {
  backstory?: string | null;
  allies?: string | null;
  enemies?: string | null;
  treasures?: string | null;
  personalPossessions?: string | null;
  otherHoldings?: string | null;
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
  notes?: DdbNotes | null;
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
  // Otherwise: baseHitPoints is rolled/fixed hit dice only; DDB applies CON mod per level
  // separately. bonusHitPoints is the Manage HP "Max HP Modifier"; feat/racial HP (Tough,
  // Dwarven Toughness, etc.) live in modifiers.
  const conMod = Math.floor((con - 10) / 2);
  const hpMax = d.overrideHitPoints
    ?? (d.baseHitPoints + (d.bonusHitPoints ?? 0) + level * conMod + computeHpFromModifiers(d.modifiers, level));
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
    backstory: d.notes?.backstory?.trim() || null,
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

interface CombatSyncRunner {
  query<T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
}
const defaultCombatSyncRunner: CombatSyncRunner = { query };

interface DdbWeaponSyncRow {
  sourceRef: string;
  name: string;
  category: string | null;
  damage: string | null;
  damageType: string | null;
  rangeNormal: number | null;
  rangeLong: number | null;
  properties: string[];
  sourceData: Record<string, unknown>;
  displayOrder: number;
  equipped: boolean;
  abilityModifier: 'str' | 'dex';
  proficient: boolean;
}

interface DdbActionSyncRow {
  sourceRef: string;
  name: string;
  abilityModifier: 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha' | 'none';
  proficient: boolean;
  damage: string | null;
  damageType: string | null;
  isMelee: boolean;
  rangeNormal: number | null;
  rangeLong: number | null;
  properties: string[];
  isSpell: boolean;
  sourceData: Record<string, unknown>;
  displayOrder: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function ddbSlug(input: string): string {
  return input.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'item';
}

function abilityByStatId(value: unknown): DdbActionSyncRow['abilityModifier'] {
  switch (value) {
    case 1: return 'str';
    case 2: return 'dex';
    case 3: return 'con';
    case 4: return 'int';
    case 5: return 'wis';
    case 6: return 'cha';
    default: return 'none';
  }
}

function damageTypeById(value: unknown): string | null {
  switch (value) {
    case 1: return 'bludgeoning';
    case 2: return 'piercing';
    case 3: return 'slashing';
    case 4: return 'necrotic';
    case 5: return 'radiant';
    case 6: return 'lightning';
    case 7: return 'thunder';
    case 8: return 'fire';
    case 9: return 'cold';
    case 10: return 'poison';
    case 11: return 'psychic';
    case 12: return 'acid';
    case 13: return 'force';
    default: return null;
  }
}

function extractProperties(def: Record<string, unknown>): string[] {
  const props = Array.isArray(def.properties) ? def.properties : [];
  return props
    .map((p) => asRecord(p)?.name)
    .filter((name): name is string => typeof name === 'string' && name.trim().length > 0);
}

function extractDdbWeapons(d: DdbCharacterData): DdbWeaponSyncRow[] {
  const out: DdbWeaponSyncRow[] = [];
  let displayOrder = 0;

  for (const item of d.inventory ?? []) {
    const rawItem = item as unknown as Record<string, unknown>;
    const def = asRecord(rawItem.definition);
    if (!def || asString(def.filterType)?.toLowerCase() !== 'weapon') continue;

    const name = asString(def.name) ?? 'Weapon';
    const damage = asRecord(def.damage);
    const properties = extractProperties(def);
    const attackType = asNumber(def.attackType);
    const rangeNormal = asNumber(def.range);
    const rangeLong = asNumber(def.longRange);
    const sourceId =
      asString(rawItem.id) ??
      asString(rawItem.entityId) ??
      asString(def.id) ??
      asString(def.slug) ??
      `${ddbSlug(name)}-${displayOrder}`;

    const isRanged = attackType === 2;
    const finesse = properties.some((p) => p.toLowerCase() === 'finesse');

    out.push({
      sourceRef: `inventory:${sourceId}`,
      name,
      category: asString(def.type) ?? asString(def.category) ?? null,
      damage: asString(damage?.diceString)
        ?? (asNumber(damage?.diceCount) && asNumber(damage?.diceValue)
          ? `${asNumber(damage?.diceCount)}d${asNumber(damage?.diceValue)}`
          : null),
      damageType: asString(damage?.damageType)?.toLowerCase() ?? null,
      rangeNormal,
      rangeLong,
      properties,
      sourceData: { item: rawItem },
      displayOrder: displayOrder++,
      equipped: Boolean(rawItem.equipped),
      abilityModifier: isRanged && !finesse ? 'dex' : 'str',
      proficient: true,
    });
  }

  return out;
}

function extractDdbActions(d: DdbCharacterData): DdbActionSyncRow[] {
  const out: DdbActionSyncRow[] = [];
  let displayOrder = 1000;

  for (const [bucketName, bucket] of Object.entries(d.actions ?? {})) {
    for (const action of bucket ?? []) {
      const raw = action as Record<string, unknown>;
      const name = asString(raw.name);
      if (!name) continue;
      if (!raw.displayAsAttack && !raw.attackTypeRange) continue;

      const dice = asRecord(raw.dice);
      const diceString = asString(dice?.diceString)
        ?? (asNumber(dice?.diceCount) && asNumber(dice?.diceValue)
          ? `${asNumber(dice?.diceCount)}d${asNumber(dice?.diceValue)}`
          : null);
      const range = asRecord(raw.range);
      const attackTypeRange = asNumber(raw.attackTypeRange);
      const sourceId =
        asString(raw.id) ??
        asString(raw.componentId) ??
        `${bucketName}:${ddbSlug(name)}:${displayOrder}`;

      out.push({
        sourceRef: `action:${sourceId}`,
        name,
        abilityModifier: abilityByStatId(raw.abilityModifierStatId),
        proficient: raw.isProficient === true,
        damage: diceString,
        damageType: damageTypeById(raw.damageTypeId),
        isMelee: attackTypeRange !== 2,
        rangeNormal: asNumber(range?.range) ?? asNumber(raw.range),
        rangeLong: asNumber(range?.longRange) ?? asNumber(raw.longRange),
        properties: [],
        isSpell: bucketName === 'spell',
        sourceData: { bucket: bucketName, action: raw },
        displayOrder: displayOrder++,
      });
    }
  }

  return out;
}

async function upsertDdbWeapon(
  runner: CombatSyncRunner,
  characterId: string,
  campaignId: string,
  weapon: DdbWeaponSyncRow,
): Promise<string> {
  const { rows: [row] } = await runner.query<{ id: string }>(
    `INSERT INTO character_weapons (
       character_id, campaign_id, name, category, damage, damage_type,
       range_normal, range_long, properties, notes, display_order,
       source, source_ref, source_synced_at, source_data, is_customized
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8, $9, NULL, $10,
       'ddb', $11, NOW(), $12::jsonb, FALSE
     )
     ON CONFLICT (character_id, campaign_id, source, source_ref)
       WHERE source_ref IS NOT NULL
     DO UPDATE SET
       source_synced_at = NOW(),
       source_data = EXCLUDED.source_data,
       name = CASE WHEN character_weapons.is_customized THEN character_weapons.name ELSE EXCLUDED.name END,
       category = CASE WHEN character_weapons.is_customized THEN character_weapons.category ELSE EXCLUDED.category END,
       damage = CASE WHEN character_weapons.is_customized THEN character_weapons.damage ELSE EXCLUDED.damage END,
       damage_type = CASE WHEN character_weapons.is_customized THEN character_weapons.damage_type ELSE EXCLUDED.damage_type END,
       range_normal = CASE WHEN character_weapons.is_customized THEN character_weapons.range_normal ELSE EXCLUDED.range_normal END,
       range_long = CASE WHEN character_weapons.is_customized THEN character_weapons.range_long ELSE EXCLUDED.range_long END,
       properties = CASE WHEN character_weapons.is_customized THEN character_weapons.properties ELSE EXCLUDED.properties END,
       display_order = CASE WHEN character_weapons.is_customized THEN character_weapons.display_order ELSE EXCLUDED.display_order END,
       updated_at = NOW()
     RETURNING id`,
    [
      characterId, campaignId, weapon.name, weapon.category, weapon.damage, weapon.damageType,
      weapon.rangeNormal, weapon.rangeLong, weapon.properties, weapon.displayOrder,
      weapon.sourceRef, JSON.stringify(weapon.sourceData),
    ],
  );
  return row.id;
}

async function upsertDdbAttackProfile(
  runner: CombatSyncRunner,
  characterId: string,
  campaignId: string,
  input: {
    sourceRef: string;
    weaponId: string | null;
    name: string;
    abilityModifier: DdbActionSyncRow['abilityModifier'];
    proficient: boolean;
    damage: string | null;
    damageType: string | null;
    isMelee: boolean;
    rangeNormal: number | null;
    rangeLong: number | null;
    properties: string[];
    isSpell: boolean;
    sourceData: Record<string, unknown>;
    displayOrder: number;
  },
): Promise<void> {
  await runner.query(
    `INSERT INTO character_attack_profiles (
       character_id, campaign_id, weapon_id, name,
       ability_modifier, proficient, attack_bonus_override,
       damage, damage_type, secondary_damage, secondary_damage_type,
       is_melee, range_normal, range_long, aoe_type, aoe_size,
       properties, is_spell, save_ability, save_dc_override, notes,
       display_order, source, source_ref, source_synced_at, source_data, is_customized
     ) VALUES (
       $1, $2, $3, $4, $5, $6, NULL, $7, $8, NULL, NULL,
       $9, $10, $11, NULL, NULL, $12, $13, NULL, NULL, NULL,
       $14, 'ddb', $15, NOW(), $16::jsonb, FALSE
     )
     ON CONFLICT (character_id, campaign_id, source, source_ref)
       WHERE source_ref IS NOT NULL
     DO UPDATE SET
       source_synced_at = NOW(),
       source_data = EXCLUDED.source_data,
       weapon_id = CASE WHEN character_attack_profiles.is_customized THEN character_attack_profiles.weapon_id ELSE EXCLUDED.weapon_id END,
       name = CASE WHEN character_attack_profiles.is_customized THEN character_attack_profiles.name ELSE EXCLUDED.name END,
       ability_modifier = CASE WHEN character_attack_profiles.is_customized THEN character_attack_profiles.ability_modifier ELSE EXCLUDED.ability_modifier END,
       proficient = CASE WHEN character_attack_profiles.is_customized THEN character_attack_profiles.proficient ELSE EXCLUDED.proficient END,
       damage = CASE WHEN character_attack_profiles.is_customized THEN character_attack_profiles.damage ELSE EXCLUDED.damage END,
       damage_type = CASE WHEN character_attack_profiles.is_customized THEN character_attack_profiles.damage_type ELSE EXCLUDED.damage_type END,
       is_melee = CASE WHEN character_attack_profiles.is_customized THEN character_attack_profiles.is_melee ELSE EXCLUDED.is_melee END,
       range_normal = CASE WHEN character_attack_profiles.is_customized THEN character_attack_profiles.range_normal ELSE EXCLUDED.range_normal END,
       range_long = CASE WHEN character_attack_profiles.is_customized THEN character_attack_profiles.range_long ELSE EXCLUDED.range_long END,
       properties = CASE WHEN character_attack_profiles.is_customized THEN character_attack_profiles.properties ELSE EXCLUDED.properties END,
       is_spell = CASE WHEN character_attack_profiles.is_customized THEN character_attack_profiles.is_spell ELSE EXCLUDED.is_spell END,
       display_order = CASE WHEN character_attack_profiles.is_customized THEN character_attack_profiles.display_order ELSE EXCLUDED.display_order END,
       updated_at = NOW()`,
    [
      characterId, campaignId, input.weaponId, input.name, input.abilityModifier, input.proficient,
      input.damage, input.damageType, input.isMelee, input.rangeNormal, input.rangeLong,
      input.properties, input.isSpell, input.displayOrder, input.sourceRef,
      JSON.stringify(input.sourceData),
    ],
  );
}

export async function syncDdbCombatConfig(
  characterId: string,
  campaignId: string,
  ddbRaw: DdbCharacterData,
  runner: CombatSyncRunner = defaultCombatSyncRunner,
): Promise<{ weapons: number; attackProfiles: number }> {
  const weapons = extractDdbWeapons(ddbRaw);
  const weaponIdsBySourceRef = new Map<string, string>();

  for (const weapon of weapons) {
    const id = await upsertDdbWeapon(runner, characterId, campaignId, weapon);
    weaponIdsBySourceRef.set(weapon.sourceRef, id);
    if (weapon.equipped) {
      await upsertDdbAttackProfile(runner, characterId, campaignId, {
        sourceRef: `weapon-attack:${weapon.sourceRef}`,
        weaponId: id,
        name: weapon.name,
        abilityModifier: weapon.abilityModifier,
        proficient: weapon.proficient,
        damage: null,
        damageType: null,
        isMelee: !weapon.rangeNormal || weapon.rangeNormal <= 5,
        rangeNormal: null,
        rangeLong: null,
        properties: [],
        isSpell: false,
        sourceData: weapon.sourceData,
        displayOrder: weapon.displayOrder,
      });
    }
  }

  const actions = extractDdbActions(ddbRaw);
  for (const action of actions) {
    await upsertDdbAttackProfile(runner, characterId, campaignId, {
      ...action,
      weaponId: null,
    });
  }

  return {
    weapons: weapons.length,
    attackProfiles: weapons.filter((w) => w.equipped).length + actions.length,
  };
}
