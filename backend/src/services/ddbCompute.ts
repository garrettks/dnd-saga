type AbilityKey = 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha';

const ABILITY_BY_ID: Record<number, AbilityKey> = {
  1: 'str',
  2: 'dex',
  3: 'con',
  4: 'int',
  5: 'wis',
  6: 'cha',
};

const ABILITY_LONG: Record<AbilityKey, string> = {
  str: 'strength',
  dex: 'dexterity',
  con: 'constitution',
  int: 'intelligence',
  wis: 'wisdom',
  cha: 'charisma',
};

const DAMAGE_TYPES = new Set([
  'acid',
  'bludgeoning',
  'cold',
  'fire',
  'force',
  'lightning',
  'necrotic',
  'piercing',
  'poison',
  'psychic',
  'radiant',
  'slashing',
  'thunder',
]);

const DAMAGE_TYPE_BY_ID: Record<number, string> = {
  1:  'bludgeoning',
  2:  'piercing',
  3:  'slashing',
  4:  'necrotic',
  5:  'radiant',
  6:  'lightning',
  7:  'thunder',
  8:  'fire',
  9:  'cold',
  10: 'poison',
  11: 'psychic',
  12: 'acid',
  13: 'force',
};

export interface DdbModifier {
  type?: string;
  subType?: string;
  value?: number | null;
  friendlySubtypeName?: string;
}

export interface DdbCharacterDataLike {
  stats?: Array<{ id?: number; value?: number | null }>;
  bonusStats?: Array<{ id?: number; value?: number | null }>;
  overrideStats?: Array<{ id?: number; value?: number | null }>;
  modifiers?: Record<string, DdbModifier[] | undefined>;
  classes?: Array<{
    level?: number;
    hitDiceUsed?: number | null;
    definition?: {
      name?: string;
      canCastSpells?: boolean;
      hitDice?: number | null;
      spellCastingAbilityId?: number | null;
      spellRules?: { levelCantripsKnownMaxes?: number[]; levelSpellSlots?: number[][] };
      classFeatures?: Array<{ name?: string }>;
    };
  }>;
  race?: {
    weightSpeeds?: {
      normal?: { walk?: number; fly?: number; swim?: number; climb?: number; burrow?: number };
    };
  };
  customSpeeds?: Array<{ movementId?: number; type?: string; name?: string; value?: number | null }>;
  customSenses?: Array<{ senseId?: number; name?: string; value?: number | null }>;
  inventory?: Array<{
    equipped?: boolean;
    quantity?: number;
    definition?: {
      name?: string;
      slug?: string;
      weight?: number | null;
      filterType?: string;
      armorTypeId?: number | null;
      armorClass?: number | null;
      baseArmorClass?: number | null;
      attackType?: number | null;
      range?: number | null;
      longRange?: number | null;
      properties?: Array<{ name?: string }>;
      damage?: { diceString?: string; diceCount?: number; diceValue?: number; fixedValue?: number; damageType?: string };
      grantedModifiers?: DdbModifier[];
    };
  }>;
  deathSaves?: { successCount?: number | null; failCount?: number | null; isStabilized?: boolean | null } | null;
  spellSlots?: Array<{ level?: number; used?: number; available?: number }>;
  pactMagic?: Array<{ level?: number; used?: number; available?: number }>;
  spells?: Record<string, Array<Record<string, unknown>> | undefined>;
  classSpells?: Array<{ characterClassId?: number; spells?: Array<Record<string, unknown>> }>;
  actions?: Record<string, Array<{
    name?: unknown;
    displayAsAttack?: unknown;
    attackTypeRange?: unknown;
    abilityModifierStatId?: unknown;
    isProficient?: unknown;
    dice?: {
      diceCount?: number | null;
      diceValue?: number | null;
      fixedValue?: number | null;
      diceString?: string | null;
    } | null;
    damageTypeId?: unknown;
    range?: unknown;
    longRange?: unknown;
  }> | undefined>;
  conditions?: Array<{ name?: string } | string> | null;
  inspiration?: boolean | null;
}

export interface SavingThrowComputed {
  mod: number;
  proficient: boolean;
}

export interface SkillComputed {
  mod: number;
  proficient: boolean;
  expertise: boolean;
  ability: AbilityKey;
}

export interface SpellcastingComputed {
  className: string;
  ability: AbilityKey;
  saveDc: number;
  attackBonus: number;
  cantripsKnown: number | null;
  slots: Record<string, number>;
  slotsMax: Record<string, number>;
}

export interface AttackComputed {
  id?: string;                    // UUID — present only on custom attacks
  name: string;
  attackBonus: number;
  damage: string | null;
  damageType: string | null;
  secondaryDamage?: string | null;
  secondaryDamageType?: string | null;
  range: string | null;
  properties: string[];
  source: string;                 // 'weapon' | 'action' | 'custom'
  isMelee?: boolean;
  isSpell?: boolean;
  saveDc?: number | null;
  saveAbility?: string | null;
  aoeType?: string | null;
  aoeSize?: number | null;
  notes?: string | null;
}

export interface DdbComputedSnapshot {
  abilities: Record<AbilityKey, number>;
  speeds: { walk: number; fly: number; swim: number; climb: number; burrow: number };
  ac: number | null;
  initiativeBonus: number;
  proficiencyBonus: number;
  savingThrows: Record<AbilityKey, SavingThrowComputed>;
  skills: Record<string, SkillComputed>;
  passiveScores: { perception: number; insight: number; investigation: number };
  senses: { darkvision: number; blindsight: number; tremorsense: number; truesight: number };
  hitDice: Array<{ class: string; die: string; total: number; remaining: number }>;
  deathSaves: { successes: number; failures: number; stabilized: boolean };
  damageResistances: string[];
  damageImmunities: string[];
  damageVulnerabilities: string[];
  conditionImmunities: string[];
  spellcasting: SpellcastingComputed[];
  attacks: AttackComputed[];
  spells: Array<Record<string, unknown>>;
  inspiration: boolean;
  activeConditions: string[];
}

function flattenModifiers(modifiers: DdbCharacterDataLike['modifiers']): DdbModifier[] {
  if (!modifiers) return [];
  return Object.values(modifiers).flatMap((bucket) => bucket ?? []);
}

function lower(value: string | undefined | null): string {
  return (value ?? '').toLowerCase();
}

function abilityMod(score: number): number {
  return Math.floor((score - 10) / 2);
}

function scoreFromList(
  list: DdbCharacterDataLike['stats'] | DdbCharacterDataLike['bonusStats'] | DdbCharacterDataLike['overrideStats'],
  abilityId: number
): number | null {
  const found = list?.find((entry) => entry.id === abilityId);
  return typeof found?.value === 'number' ? found.value : null;
}

function sumModifierValues(mods: DdbModifier[], predicate: (mod: DdbModifier) => boolean): number {
  return mods.reduce((sum, mod) => (predicate(mod) ? sum + (typeof mod.value === 'number' ? mod.value : 0) : sum), 0);
}

function toTitle(value: string): string {
  return value
    .replace(/[-_]+/g, ' ')
    .trim()
    .replace(/\b\w/g, (m) => m.toUpperCase());
}

export function computeAbilityScores(d: DdbCharacterDataLike): Record<AbilityKey, number> {
  const mods = flattenModifiers(d.modifiers);
  const out = {} as Record<AbilityKey, number>;
  for (const [idText, key] of Object.entries(ABILITY_BY_ID)) {
    const id = Number(idText);
    const override = scoreFromList(d.overrideStats, id);
    const base = scoreFromList(d.stats, id) ?? 10;
    const bonus = scoreFromList(d.bonusStats, id) ?? 0;
    const scoreBonus = sumModifierValues(
      mods,
      (mod) =>
        lower(mod.type) === 'bonus'
        && (lower(mod.subType) === `${key}-score` || lower(mod.subType) === `${ABILITY_LONG[key]}-score`)
    );
    out[key] = (override ?? base) + bonus + scoreBonus;
  }
  return out;
}

export function computeProficiencyBonus(totalLevel: number): number {
  return Math.ceil(1 + totalLevel / 4);
}

export function computeSpeeds(d: DdbCharacterDataLike): DdbComputedSnapshot['speeds'] {
  const base = d.race?.weightSpeeds?.normal ?? {};
  const out = {
    walk: base.walk ?? 0,
    fly: base.fly ?? 0,
    swim: base.swim ?? 0,
    climb: base.climb ?? 0,
    burrow: base.burrow ?? 0,
  };
  const mods = flattenModifiers(d.modifiers);
  for (const mod of mods) {
    const sub = lower(mod.subType);
    const isSet = lower(mod.type) === 'set';
    const value = typeof mod.value === 'number' ? mod.value : 0;
    if (!value) continue;
    if (sub === 'set-base-speed' || (isSet && sub.includes('speed-walking'))) { out.walk = Math.max(out.walk, value); continue; }
    if (sub.includes('speed-walking') || sub === 'unarmored-movement') out.walk += value;
    if (isSet && sub.includes('speed-flying')) { out.fly = Math.max(out.fly, value); continue; }
    if (sub.includes('speed-flying')) out.fly += value;
    if (isSet && sub.includes('speed-swimming')) { out.swim = Math.max(out.swim, value); continue; }
    if (sub.includes('speed-swimming')) out.swim += value;
    if (isSet && sub.includes('speed-climbing')) { out.climb = Math.max(out.climb, value); continue; }
    if (sub.includes('speed-climbing')) out.climb += value;
    if (isSet && sub.includes('speed-burrowing')) { out.burrow = Math.max(out.burrow, value); continue; }
    if (sub.includes('speed-burrowing')) out.burrow += value;
  }
  for (const custom of d.customSpeeds ?? []) {
    const name = lower(custom.name ?? custom.type);
    const value = typeof custom.value === 'number' ? custom.value : null;
    if (value == null) continue;
    if (name.includes('walk')) out.walk = value;
    else if (name.includes('fly')) out.fly = value;
    else if (name.includes('swim')) out.swim = value;
    else if (name.includes('climb')) out.climb = value;
    else if (name.includes('burrow')) out.burrow = value;
  }
  return out;
}

function collectClassNames(d: DdbCharacterDataLike): string[] {
  return (d.classes ?? []).map((klass) => lower(klass.definition?.name));
}

function computeUnarmoredBaseAc(classes: string[], abilities: Record<AbilityKey, number>): number {
  const dex = abilityMod(abilities.dex);
  const wis = abilityMod(abilities.wis);
  const con = abilityMod(abilities.con);
  if (classes.includes('monk')) return 10 + dex + wis;
  if (classes.includes('barbarian')) return 10 + dex + con;
  return 10 + dex;
}

export function computeArmorClass(d: DdbCharacterDataLike, abilities: Record<AbilityKey, number>): number | null {
  const dexMod = abilityMod(abilities.dex);
  const classes = collectClassNames(d);
  const equipped = (d.inventory ?? []).filter((it) => it.equipped);
  const armorItems = equipped.filter((it) => lower(it.definition?.filterType) === 'armor');

  const bodyArmor = armorItems.find((it) => {
    const armorType = it.definition?.armorTypeId ?? 0;
    return armorType >= 1 && armorType <= 3;
  });
  const shieldItems = armorItems.filter((it) => it.definition?.armorTypeId === 4);

  let ac = computeUnarmoredBaseAc(classes, abilities);
  if (bodyArmor?.definition) {
    const def = bodyArmor.definition;
    const armorType = def.armorTypeId ?? 1;
    const base = def.armorClass ?? def.baseArmorClass ?? 10;
    if (armorType === 1) ac = base + dexMod;
    if (armorType === 2) ac = base + Math.min(2, dexMod);
    if (armorType === 3) ac = base;
  }
  const shieldBonus = shieldItems.reduce((sum, item) => {
    const val = item.definition?.armorClass ?? item.definition?.baseArmorClass ?? 2;
    return sum + val;
  }, 0);
  ac += shieldBonus;

  for (const item of equipped) {
    for (const mod of item.definition?.grantedModifiers ?? []) {
      const sub = lower(mod.subType);
      if (
        (sub === 'armor-class' || sub === 'armored-armor-class' || sub === 'unarmored-armor-class' || sub === 'natural-armor')
        && typeof mod.value === 'number'
      ) {
        ac += mod.value;
      }
    }
  }

  const mods = flattenModifiers(d.modifiers);
  ac += sumModifierValues(
    mods,
    (mod) =>
      lower(mod.type) === 'bonus'
      && ['armor-class', 'armored-armor-class', 'unarmored-armor-class', 'natural-armor'].includes(lower(mod.subType))
  );
  return Number.isFinite(ac) ? ac : null;
}

export function computeInitiativeBonus(d: DdbCharacterDataLike, abilities: Record<AbilityKey, number>): number {
  const dex = abilityMod(abilities.dex);
  const mods = flattenModifiers(d.modifiers);
  const initBonus = sumModifierValues(mods, (mod) => lower(mod.subType) === 'initiative');
  return dex + initBonus;
}

export function computeSavingThrows(
  d: DdbCharacterDataLike,
  abilities: Record<AbilityKey, number>,
  proficiencyBonus: number
): Record<AbilityKey, SavingThrowComputed> {
  const mods = flattenModifiers(d.modifiers);
  const out = {} as Record<AbilityKey, SavingThrowComputed>;
  for (const key of Object.values(ABILITY_BY_ID)) {
    const sub = `${ABILITY_LONG[key]}-saving-throws`;
    const proficient = mods.some(
      (mod) => lower(mod.subType) === sub && (lower(mod.type) === 'proficiency' || lower(mod.type) === 'expertise')
    );
    const bonus = sumModifierValues(mods, (mod) => lower(mod.subType) === sub && lower(mod.type) === 'bonus');
    out[key] = {
      mod: abilityMod(abilities[key]) + (proficient ? proficiencyBonus : 0) + bonus,
      proficient,
    };
  }
  return out;
}

const SKILL_TO_ABILITY: Record<string, AbilityKey> = {
  acrobatics: 'dex',
  'animal-handling': 'wis',
  arcana: 'int',
  athletics: 'str',
  deception: 'cha',
  history: 'int',
  insight: 'wis',
  intimidation: 'cha',
  investigation: 'int',
  medicine: 'wis',
  nature: 'int',
  perception: 'wis',
  performance: 'cha',
  persuasion: 'cha',
  religion: 'int',
  'sleight-of-hand': 'dex',
  stealth: 'dex',
  survival: 'wis',
};

export function computeSkills(
  d: DdbCharacterDataLike,
  abilities: Record<AbilityKey, number>,
  proficiencyBonus: number
): Record<string, SkillComputed> {
  const mods = flattenModifiers(d.modifiers);
  const hasHalf = mods.some((mod) => lower(mod.type) === 'half-proficiency');
  const out: Record<string, SkillComputed> = {};
  for (const [skill, ability] of Object.entries(SKILL_TO_ABILITY)) {
    const proficient = mods.some((mod) => lower(mod.type) === 'proficiency' && lower(mod.subType) === skill);
    const expertise = mods.some((mod) => lower(mod.type) === 'expertise' && lower(mod.subType) === skill);
    const bonus = sumModifierValues(mods, (mod) => lower(mod.type) === 'bonus' && lower(mod.subType) === skill);
    const profValue = expertise ? proficiencyBonus * 2 : proficient ? proficiencyBonus : hasHalf ? Math.floor(proficiencyBonus / 2) : 0;
    out[skill] = {
      ability,
      proficient: proficient || expertise,
      expertise,
      mod: abilityMod(abilities[ability]) + profValue + bonus,
    };
  }
  return out;
}

export function computePassiveScores(d: DdbCharacterDataLike, skills: Record<string, SkillComputed>) {
  const mods = flattenModifiers(d.modifiers);
  const passiveBonus = (subType: string) =>
    sumModifierValues(mods, (mod) => lower(mod.type) === 'bonus' && lower(mod.subType) === subType);
  return {
    perception: 10 + (skills.perception?.mod ?? 0) + passiveBonus('passive-perception'),
    insight: 10 + (skills.insight?.mod ?? 0) + passiveBonus('passive-insight'),
    investigation: 10 + (skills.investigation?.mod ?? 0) + passiveBonus('passive-investigation'),
  };
}

export function computeSenses(d: DdbCharacterDataLike): DdbComputedSnapshot['senses'] {
  const out = { darkvision: 0, blindsight: 0, tremorsense: 0, truesight: 0 };
  const mods = flattenModifiers(d.modifiers);
  for (const mod of mods) {
    if (lower(mod.type) !== 'sense') continue;
    const sub = lower(mod.subType);
    const value = typeof mod.value === 'number' ? mod.value : 0;
    if (sub === 'darkvision') out.darkvision = Math.max(out.darkvision, value);
    if (sub === 'blindsight') out.blindsight = Math.max(out.blindsight, value);
    if (sub === 'tremorsense') out.tremorsense = Math.max(out.tremorsense, value);
    if (sub === 'truesight') out.truesight = Math.max(out.truesight, value);
  }
  for (const sense of d.customSenses ?? []) {
    const name = lower(sense.name);
    const value = typeof sense.value === 'number' ? sense.value : 0;
    if (name.includes('darkvision')) out.darkvision = Math.max(out.darkvision, value);
    if (name.includes('blindsight')) out.blindsight = Math.max(out.blindsight, value);
    if (name.includes('tremorsense')) out.tremorsense = Math.max(out.tremorsense, value);
    if (name.includes('truesight')) out.truesight = Math.max(out.truesight, value);
  }
  return out;
}

export function computeHitDice(d: DdbCharacterDataLike): DdbComputedSnapshot['hitDice'] {
  return (d.classes ?? []).map((klass) => {
    const className = klass.definition?.name ?? 'Unknown';
    const total = klass.level ?? 0;
    const used = klass.hitDiceUsed ?? 0;
    const dieValue = klass.definition?.hitDice ?? 0;
    return {
      class: className,
      die: dieValue ? `d${dieValue}` : 'd0',
      total,
      remaining: Math.max(0, total - used),
    };
  });
}

export function computeDeathSaves(d: DdbCharacterDataLike) {
  return {
    successes: d.deathSaves?.successCount ?? 0,
    failures: d.deathSaves?.failCount ?? 0,
    stabilized: Boolean(d.deathSaves?.isStabilized),
  };
}

export function computeDamageMods(d: DdbCharacterDataLike) {
  const mods = flattenModifiers(d.modifiers);
  const resistances = new Set<string>();
  const immunities = new Set<string>();
  const vulnerabilities = new Set<string>();
  const conditionImmunities = new Set<string>();
  for (const mod of mods) {
    const label = mod.friendlySubtypeName ?? toTitle(mod.subType ?? '');
    if (!label) continue;
    const type = lower(mod.type);
    const sub = lower(mod.subType);
    if (type === 'resistance') resistances.add(label);
    if (type === 'vulnerability') vulnerabilities.add(label);
    if (type === 'immunity') {
      if (DAMAGE_TYPES.has(sub)) immunities.add(label);
      else conditionImmunities.add(label);
    }
  }
  return {
    damageResistances: [...resistances].sort(),
    damageImmunities: [...immunities].sort(),
    damageVulnerabilities: [...vulnerabilities].sort(),
    conditionImmunities: [...conditionImmunities].sort(),
  };
}

function mapAbilityId(id: number | null | undefined): AbilityKey {
  return ABILITY_BY_ID[id ?? 0] ?? 'int';
}

function reduceSlots(rows: Array<{ level?: number; used?: number; available?: number }> | undefined) {
  const slots: Record<string, number> = {};
  const slotsMax: Record<string, number> = {};
  for (const row of rows ?? []) {
    const level = row.level ?? 0;
    if (!level) continue;
    const used = row.used ?? 0;
    const available = row.available ?? 0;
    const max = used + available;
    slots[String(level)] = available;
    slotsMax[String(level)] = max;
  }
  return { slots, slotsMax };
}

export function computeSpellcasting(
  d: DdbCharacterDataLike,
  abilities: Record<AbilityKey, number>,
  proficiencyBonus: number
): SpellcastingComputed[] {
  const globalSlots = reduceSlots(d.spellSlots);
  const pactSlots = reduceSlots(d.pactMagic);
  return (d.classes ?? [])
    .filter((klass) => Boolean(klass.definition?.canCastSpells || klass.definition?.spellCastingAbilityId))
    .map((klass) => {
      const className = klass.definition?.name ?? 'Unknown';
      const classLevel = klass.level ?? 1;
      const ability = mapAbilityId(klass.definition?.spellCastingAbilityId);
      const attackBonus = proficiencyBonus + abilityMod(abilities[ability]);
      const saveDc = 8 + attackBonus;
      const cantripsKnown = klass.definition?.spellRules?.levelCantripsKnownMaxes?.[classLevel] ?? null;

      // Use levelSpellSlots table as authoritative max (tracking array max = used+available
      // is unreliable when a character hasn't started tracking slots yet, showing 0/0).
      const tableRow = klass.definition?.spellRules?.levelSpellSlots?.[classLevel] ?? [];
      const slotsMax: Record<string, number> = { ...globalSlots.slotsMax, ...pactSlots.slotsMax };
      tableRow.forEach((count, idx) => {
        const lvl = String(idx + 1);
        if (count > 0) slotsMax[lvl] = Math.max(slotsMax[lvl] ?? 0, count);
      });

      // For current slots: use the tracking array. If a level's tracked max is 0 but the
      // class table gives it slots, the tracking is uninitialized — default to full.
      const trackingMax = { ...globalSlots.slotsMax, ...pactSlots.slotsMax };
      const trackingCurrent = { ...globalSlots.slots, ...pactSlots.slots };
      const slots: Record<string, number> = {};
      for (const [lvl, max] of Object.entries(slotsMax)) {
        const hasTracking = (trackingMax[lvl] ?? 0) > 0;
        slots[lvl] = hasTracking ? (trackingCurrent[lvl] ?? max) : max;
      }

      return { className, ability, attackBonus, saveDc, cantripsKnown, slots, slotsMax };
    });
}

function ddbActivationText(activation: Record<string, unknown> | null | undefined): string | null {
  if (!activation) return null;
  const type = activation.activationType as number;
  const time = (activation.activationTime as number) ?? 1;
  switch (type) {
    case 1: return time === 1 ? '1 action' : `${time} actions`;
    case 2: return 'No action required';
    case 3: return time === 1 ? '1 bonus action' : `${time} bonus actions`;
    case 4: return '1 reaction';
    case 6: return time === 1 ? '1 minute' : `${time} minutes`;
    case 7: return time === 1 ? '1 hour' : `${time} hours`;
    default: return null;
  }
}

function ddbRangeText(range: Record<string, unknown> | null | undefined): string | null {
  if (!range) return null;
  const origin = range.origin as string | undefined;
  const value = range.rangeValue as number | null | undefined;
  const aoeType = range.aoeType as string | null | undefined;
  const aoeSize = range.aoeSize as number | null | undefined;
  switch (origin) {
    case 'Ranged': return value ? `${value} feet` : 'Ranged';
    case 'Self': return (aoeType && aoeSize) ? `Self (${aoeSize}-foot ${aoeType.toLowerCase()})` : 'Self';
    case 'Touch': return 'Touch';
    case 'Sight': return 'Sight';
    case 'Unlimited': return 'Unlimited';
    case 'Special': return 'Special';
    default: return origin ?? null;
  }
}

function ddbDurationText(duration: Record<string, unknown> | null | undefined): string | null {
  if (!duration) return null;
  const type = duration.durationType as string | undefined;
  const interval = duration.durationInterval as number | null | undefined;
  const unit = duration.durationUnit as string | null | undefined;
  if (type === 'Instantaneous') return 'Instantaneous';
  if ((type === 'Time' || type === 'Concentration') && interval && unit) {
    return `${interval} ${unit}${interval > 1 ? 's' : ''}`;
  }
  return type ?? null;
}

function ddbComponentsList(components: Record<string, unknown> | null | undefined): string[] {
  if (!components) return [];
  const out: string[] = [];
  if (components.verbal) out.push('V');
  if (components.somatic) out.push('S');
  if (components.material) out.push('M');
  return out;
}

function ddbSchoolName(school: unknown): string | null {
  if (typeof school === 'string') return school.charAt(0).toUpperCase() + school.slice(1);
  if (school && typeof school === 'object') {
    const name = (school as Record<string, unknown>).name;
    if (typeof name === 'string') return name;
  }
  return null;
}

function stripHtmlTags(html: string | null | undefined): string {
  if (!html) return '';
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ').trim();
}

export function collectSpells(d: DdbCharacterDataLike): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  const pushSpell = (rawSpell: Record<string, unknown>, source: string) => {
    const definition = (rawSpell.definition ?? {}) as Record<string, unknown>;
    const name = typeof definition.name === 'string' ? definition.name : null;
    if (!name) return;
    const level = typeof definition.level === 'number' ? definition.level : 0;
    const dedupeKey = `${name}|${level}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    out.push({
      name,
      slug:
        (definition.spellGroups as Array<{ slug?: string }> | undefined)?.[0]?.slug
        ?? name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      level: typeof definition.level === 'number' ? definition.level : 0,
      school: ddbSchoolName(definition.school),
      prepared: Boolean(rawSpell.prepared),
      alwaysPrepared: Boolean(rawSpell.alwaysPrepared),
      concentration: Boolean(definition.concentration),
      ritual: Boolean(definition.ritual),
      castAtLevel: rawSpell.castAtLevel ?? null,
      usesSpellSlot: Boolean(rawSpell.usesSpellSlot),
      attackType: definition.attackType ?? null,
      requiresSavingThrow: Boolean(definition.requiresSavingThrow),
      saveDcAbilityId: definition.saveDcAbilityId ?? null,
      castingTime: ddbActivationText(definition.activation as Record<string, unknown> | null),
      range: ddbRangeText(definition.range as Record<string, unknown> | null),
      duration: ddbDurationText(definition.duration as Record<string, unknown> | null),
      components: ddbComponentsList(definition.components as Record<string, unknown> | null),
      material: typeof definition.componentsDescription === 'string' ? definition.componentsDescription : null,
      description: stripHtmlTags(definition.description as string | null),
      higherLevelDescription: typeof definition.higherLevelDescription === 'string' ? definition.higherLevelDescription : null,
      source,
    });
  };
  for (const classSpellGroup of d.classSpells ?? []) {
    for (const spell of classSpellGroup.spells ?? []) pushSpell(spell, 'classSpells');
  }
  const spellBuckets = d.spells ?? {};
  for (const [bucket, values] of Object.entries(spellBuckets)) {
    for (const spell of values ?? []) pushSpell(spell, bucket);
  }
  return out;
}

function collectWeaponProficiencies(d: DdbCharacterDataLike): Set<string> {
  const mods = flattenModifiers(d.modifiers);
  const set = new Set<string>();
  for (const mod of mods) {
    if (lower(mod.type) !== 'proficiency') continue;
    const sub = lower(mod.subType);
    if (sub.includes('weapon')) set.add(sub);
    if (sub === 'simple-weapons') set.add('simple-weapons');
    if (sub === 'martial-weapons') set.add('martial-weapons');
  }
  return set;
}

export function computeAttacks(
  d: DdbCharacterDataLike,
  abilities: Record<AbilityKey, number>,
  proficiencyBonus: number
): AttackComputed[] {
  const out: AttackComputed[] = [];
  const profs = collectWeaponProficiencies(d);
  for (const item of d.inventory ?? []) {
    if (!item.equipped) continue;
    const def = item.definition;
    if (!def || lower(def.filterType) !== 'weapon') continue;
    const finesse = (def.properties ?? []).some((p) => lower(p.name) === 'finesse');
    const strMod = abilityMod(abilities.str);
    const dexMod = abilityMod(abilities.dex);
    const abilityBonus = finesse ? Math.max(strMod, dexMod) : strMod;
    const proficient = profs.has('simple-weapons') || profs.has('martial-weapons');
    const attackBonus = abilityBonus + (proficient ? proficiencyBonus : 0);
    const dmg = def.damage;
    const damage = dmg?.diceString ?? (dmg?.diceCount && dmg?.diceValue ? `${dmg.diceCount}d${dmg.diceValue}` : null);
    const damageType = typeof dmg?.damageType === 'string' ? dmg.damageType : null;
    out.push({
      name: def.name ?? 'Weapon Attack',
      attackBonus,
      damage,
      damageType,
      range: def.range ? `${def.range}${def.longRange ? `/${def.longRange}` : ''} ft` : null,
      properties: (def.properties ?? []).map((p) => p.name).filter((name): name is string => Boolean(name)),
      source: 'weapon',
    });
  }
  for (const bucket of Object.values(d.actions ?? {})) {
    for (const action of bucket ?? []) {
      const name = typeof action.name === 'string' ? action.name : null;
      if (!name) continue;
      if (!action.displayAsAttack && !action.attackTypeRange) continue;

      // Derive attack bonus from the action's ability stat + proficiency
      const abilityStatId = typeof action.abilityModifierStatId === 'number' ? action.abilityModifierStatId : null;
      const abilityKey = abilityStatId ? (ABILITY_BY_ID[abilityStatId] ?? null) : null;
      const abilityBonus = abilityKey ? abilityMod(abilities[abilityKey]) : 0;
      const isProficient = action.isProficient === true;
      const attackBonus = abilityBonus + (isProficient ? proficiencyBonus : 0);

      // Build damage string from dice info
      const dice = action.dice ?? null;
      let damage: string | null = null;
      if (dice) {
        if (typeof dice.diceString === 'string' && dice.diceString) {
          damage = dice.diceString;
        } else if (dice.diceCount && dice.diceValue) {
          const bonusSuffix = abilityBonus > 0 ? `+${abilityBonus}` : abilityBonus < 0 ? `${abilityBonus}` : '';
          damage = `${dice.diceCount}d${dice.diceValue}${bonusSuffix}`;
        } else if (typeof dice.fixedValue === 'number' && dice.fixedValue !== null) {
          // Flat damage (e.g. Unarmed Strike = 1 + STR mod)
          const total = dice.fixedValue + abilityBonus;
          if (total > 0) damage = `+${total}`;
        }
      }

      // Map numeric damage type ID to a name string
      const damageTypeId = typeof action.damageTypeId === 'number' ? action.damageTypeId : null;
      const damageType = damageTypeId ? (DAMAGE_TYPE_BY_ID[damageTypeId] ?? null) : null;

      // Derive range label from attackTypeRange (1 = melee, 2 = ranged)
      const attackTypeRange = typeof action.attackTypeRange === 'number' ? action.attackTypeRange : null;
      const rangeVal = typeof action.range === 'number' ? action.range : null;
      const longRangeVal = typeof action.longRange === 'number' ? action.longRange : null;
      const range = attackTypeRange === 2 && rangeVal
        ? `${rangeVal}${longRangeVal ? `/${longRangeVal}` : ''} ft`
        : null;

      out.push({
        name,
        attackBonus,
        damage,
        damageType,
        range,
        properties: [],
        source: 'action',
      });
    }
  }
  return out;
}

export function computeConditions(d: DdbCharacterDataLike): string[] {
  return (d.conditions ?? []).map((condition) => (typeof condition === 'string' ? condition : condition.name ?? '')).filter(Boolean);
}

export function computeInspiration(d: DdbCharacterDataLike): boolean {
  return Boolean(d.inspiration);
}

export function computeDdbSnapshot(d: DdbCharacterDataLike, totalLevel: number): DdbComputedSnapshot {
  const abilities = computeAbilityScores(d);
  const proficiencyBonus = computeProficiencyBonus(totalLevel);
  const skills = computeSkills(d, abilities, proficiencyBonus);
  const damage = computeDamageMods(d);
  return {
    abilities,
    speeds: computeSpeeds(d),
    ac: computeArmorClass(d, abilities),
    initiativeBonus: computeInitiativeBonus(d, abilities),
    proficiencyBonus,
    savingThrows: computeSavingThrows(d, abilities, proficiencyBonus),
    skills,
    passiveScores: computePassiveScores(d, skills),
    senses: computeSenses(d),
    hitDice: computeHitDice(d),
    deathSaves: computeDeathSaves(d),
    damageResistances: damage.damageResistances,
    damageImmunities: damage.damageImmunities,
    damageVulnerabilities: damage.damageVulnerabilities,
    conditionImmunities: damage.conditionImmunities,
    spellcasting: computeSpellcasting(d, abilities, proficiencyBonus),
    attacks: computeAttacks(d, abilities, proficiencyBonus),
    spells: collectSpells(d),
    inspiration: computeInspiration(d),
    activeConditions: computeConditions(d),
  };
}
