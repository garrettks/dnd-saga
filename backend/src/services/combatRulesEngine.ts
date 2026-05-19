import { query } from '../db/client';

export type AdvantageState = 'none' | 'advantage' | 'disadvantage';
export type AttackRange = 'melee' | 'ranged';
export type TargetCover = 'none' | 'half' | 'three_quarters' | 'total';
export type RollDiceMode = 'add' | 'subtract';

export interface CombatRuleReason {
  source: 'condition' | 'transient_effect' | 'rule' | 'override';
  label: string;
  detail?: string;
  ruleId?: string;
}

export interface ResolvedAttackOption {
  id: string;
  name: string;
  attackBonus: number;
  damage: string | null;
  damageType: string | null;
  secondaryDamage?: string | null;
  secondaryDamageType?: string | null;
  range: string | null;
  properties: string[];
  source: string;
  isMelee?: boolean;
  isSpell?: boolean;
  saveDc?: number | null;
  saveAbility?: string | null;
  aoeType?: string | null;
  aoeSize?: number | null;
  notes?: string | null;
}

export interface CombatRuleRow {
  id: string;
  name: string;
  trigger: string;
  predicate: Record<string, unknown>;
  effect: Record<string, unknown>;
  priority: number;
  notes: string | null;
}

export interface AttackRuleContext {
  characterId: string;
  campaignId: string;
  attack: ResolvedAttackOption;
  attackRange: AttackRange;
  targetCover?: TargetCover;
  flanking?: boolean;
  rangedInMelee?: boolean;
  attackerConditions: Set<string>;
  targetConditions: Set<string>;
  attackerEffects: string[];
  targetEffects: string[];
  activeFeatures: string[];
  targetId?: string;
}

export interface AttackRuleResolution {
  advantage: AdvantageState;
  advantageReasons: CombatRuleReason[];
  disadvantageReasons: CombatRuleReason[];
  attackBonusDelta: number;
  attackBonusReasons: CombatRuleReason[];
  attackRollDice: Array<{ count: number; faces: number; mode: RollDiceMode; source?: string; ruleId?: string }>;
  attackRollDiceReasons: CombatRuleReason[];
  targetCoverAcBonus: number;
  targetCoverReasons: CombatRuleReason[];
  damageBonus: number;
  damageBonusReasons: CombatRuleReason[];
  extraDice: Array<{ count: number; faces: number; source?: string; ruleId?: string }>;
}

interface CharacterAttackBase {
  str: number | null;
  dex: number | null;
  con: number | null;
  int: number | null;
  wis: number | null;
  cha: number | null;
  proficiencyBonus: number | null;
  attacks: Array<Partial<ResolvedAttackOption>> | null;
}

interface CustomAttackRow {
  id: string;
  name: string;
  abilityModifier: string;
  proficient: boolean;
  attackBonusOverride: number | null;
  damage: string | null;
  damageType: string | null;
  secondaryDamage: string | null;
  secondaryDamageType: string | null;
  isMelee: boolean;
  rangeNormal: number | null;
  rangeLong: number | null;
  aoeType: string | null;
  aoeSize: number | null;
  properties: string[];
  isSpell: boolean;
  saveAbility: string | null;
  saveDcOverride: number | null;
  notes: string | null;
  displayOrder: number;
}

interface CustomWeaponRow {
  id: string;
  name: string;
  category: string | null;
  damage: string | null;
  damageType: string | null;
  rangeNormal: number | null;
  rangeLong: number | null;
  properties: string[];
  notes: string | null;
  source: string;
}

interface AttackProfileRow extends CustomAttackRow {
  weaponId: string | null;
  source: string;
}

const ABILITIES = ['str', 'dex', 'con', 'int', 'wis', 'cha', 'none'] as const;
const MISSING_COLUMN = '42703';
const warnedLegacyCombatSchema = new Set<string>();

function isMissingColumnError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && err.code === MISSING_COLUMN;
}

function warnLegacyCombatSchema(tableName: string): void {
  if (warnedLegacyCombatSchema.has(tableName)) return;
  warnedLegacyCombatSchema.add(tableName);
  console.warn(
    `[combatRulesEngine] ${tableName}.source is missing; defaulting attack source to manual. Run migration 041_character_combat_rules.sql.`,
  );
}

function slug(input: string): string {
  return input.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'attack';
}

function abilityMod(score: number | null | undefined): number {
  return Math.floor(((score ?? 10) - 10) / 2);
}

function abilityMods(row: CharacterAttackBase): Record<string, number> {
  return {
    str: abilityMod(row.str),
    dex: abilityMod(row.dex),
    con: abilityMod(row.con),
    int: abilityMod(row.int),
    wis: abilityMod(row.wis),
    cha: abilityMod(row.cha),
    none: 0,
  };
}

function rangeLabel(rangeNormal: number | null, rangeLong: number | null, isMelee: boolean): string | null {
  if (rangeNormal) return rangeLong ? `${rangeNormal}/${rangeLong} ft` : `${rangeNormal} ft`;
  return isMelee ? '5 ft' : null;
}

function computeAttackBonus(
  row: Pick<CustomAttackRow, 'abilityModifier' | 'proficient' | 'attackBonusOverride'>,
  mods: Record<string, number>,
  proficiencyBonus: number,
): number {
  if (row.attackBonusOverride !== null && row.attackBonusOverride !== undefined) {
    return row.attackBonusOverride;
  }
  const ability = ABILITIES.includes(row.abilityModifier as (typeof ABILITIES)[number])
    ? row.abilityModifier
    : 'str';
  return (mods[ability] ?? 0) + (row.proficient ? proficiencyBonus : 0);
}

function mapCustomAttack(
  row: CustomAttackRow,
  mods: Record<string, number>,
  proficiencyBonus: number,
  source = 'custom',
): ResolvedAttackOption {
  return {
    id: row.id,
    name: row.name,
    attackBonus: computeAttackBonus(row, mods, proficiencyBonus),
    damage: row.damage,
    damageType: row.damageType,
    secondaryDamage: row.secondaryDamage,
    secondaryDamageType: row.secondaryDamageType,
    range: rangeLabel(row.rangeNormal, row.rangeLong, row.isMelee),
    properties: row.properties ?? [],
    source,
    isMelee: row.isMelee,
    isSpell: row.isSpell,
    saveDc: row.saveDcOverride,
    saveAbility: row.saveAbility,
    aoeType: row.aoeType,
    aoeSize: row.aoeSize,
    notes: row.notes,
  };
}

function mergeProfileWithWeapon(profile: AttackProfileRow, weapon: CustomWeaponRow | undefined): AttackProfileRow {
  if (!weapon) return profile;
  return {
    ...profile,
    damage: profile.damage ?? weapon.damage,
    damageType: profile.damageType ?? weapon.damageType,
    rangeNormal: profile.rangeNormal ?? weapon.rangeNormal,
    rangeLong: profile.rangeLong ?? weapon.rangeLong,
    properties: profile.properties.length > 0 ? profile.properties : weapon.properties,
    notes: profile.notes ?? weapon.notes,
  };
}

function mapWeaponAsAttack(
  row: CustomWeaponRow,
  mods: Record<string, number>,
  proficiencyBonus: number,
): ResolvedAttackOption {
  const isMelee = !row.rangeNormal || row.rangeNormal <= 5;
  const finesse = row.properties.some((p) => p.toLowerCase() === 'finesse');
  const thrownOrRanged = row.properties.some((p) => ['thrown', 'ammunition'].includes(p.toLowerCase()));
  const ability = finesse ? Math.max(mods.str ?? 0, mods.dex ?? 0) : thrownOrRanged && !isMelee ? mods.dex ?? 0 : mods.str ?? 0;
  return {
    id: row.id,
    name: row.name,
    attackBonus: ability + proficiencyBonus,
    damage: row.damage,
    damageType: row.damageType,
    range: rangeLabel(row.rangeNormal, row.rangeLong, isMelee),
    properties: row.properties ?? [],
    source: 'custom_weapon',
    isMelee,
    isSpell: false,
    notes: row.notes,
  };
}

async function loadCustomWeaponRows(characterId: string, campaignId: string): Promise<CustomWeaponRow[]> {
  try {
    const { rows } = await query<CustomWeaponRow>(
      `SELECT id, name, category, damage,
              damage_type AS "damageType",
              range_normal AS "rangeNormal",
              range_long AS "rangeLong",
              properties,
              source,
              notes
         FROM character_weapons
        WHERE character_id = $1 AND campaign_id = $2
        ORDER BY display_order, created_at`,
      [characterId, campaignId],
    );
    return rows;
  } catch (err) {
    if (!isMissingColumnError(err)) throw err;
    warnLegacyCombatSchema('character_weapons');
    const { rows } = await query<Omit<CustomWeaponRow, 'source'>>(
      `SELECT id, name, category, damage,
              damage_type AS "damageType",
              range_normal AS "rangeNormal",
              range_long AS "rangeLong",
              properties,
              notes
         FROM character_weapons
        WHERE character_id = $1 AND campaign_id = $2
        ORDER BY display_order, created_at`,
      [characterId, campaignId],
    );
    return rows.map((row) => ({ ...row, source: 'manual' }));
  }
}

async function loadAttackProfileRows(characterId: string, campaignId: string): Promise<AttackProfileRow[]> {
  try {
    const { rows } = await query<AttackProfileRow>(
      `SELECT id, weapon_id AS "weaponId", name,
              ability_modifier AS "abilityModifier",
              proficient,
              attack_bonus_override AS "attackBonusOverride",
              damage,
              damage_type AS "damageType",
              secondary_damage AS "secondaryDamage",
              secondary_damage_type AS "secondaryDamageType",
              is_melee AS "isMelee",
              range_normal AS "rangeNormal",
              range_long AS "rangeLong",
              aoe_type AS "aoeType",
              aoe_size AS "aoeSize",
              properties,
              is_spell AS "isSpell",
              save_ability AS "saveAbility",
              save_dc_override AS "saveDcOverride",
              notes,
              source,
              display_order AS "displayOrder"
         FROM character_attack_profiles
        WHERE character_id = $1 AND campaign_id = $2
        ORDER BY display_order, created_at`,
      [characterId, campaignId],
    );
    return rows;
  } catch (err) {
    if (!isMissingColumnError(err)) throw err;
    warnLegacyCombatSchema('character_attack_profiles');
    const { rows } = await query<Omit<AttackProfileRow, 'source'>>(
      `SELECT id, weapon_id AS "weaponId", name,
              ability_modifier AS "abilityModifier",
              proficient,
              attack_bonus_override AS "attackBonusOverride",
              damage,
              damage_type AS "damageType",
              secondary_damage AS "secondaryDamage",
              secondary_damage_type AS "secondaryDamageType",
              is_melee AS "isMelee",
              range_normal AS "rangeNormal",
              range_long AS "rangeLong",
              aoe_type AS "aoeType",
              aoe_size AS "aoeSize",
              properties,
              is_spell AS "isSpell",
              save_ability AS "saveAbility",
              save_dc_override AS "saveDcOverride",
              notes,
              display_order AS "displayOrder"
         FROM character_attack_profiles
        WHERE character_id = $1 AND campaign_id = $2
        ORDER BY display_order, created_at`,
      [characterId, campaignId],
    );
    return rows.map((row) => ({ ...row, source: 'manual' }));
  }
}

export async function loadCharacterAttackOptions(
  characterId: string,
  campaignId: string,
): Promise<ResolvedAttackOption[]> {
  const { rows: [character] } = await query<CharacterAttackBase>(
    `SELECT str, dex, con, int, wis, cha,
            proficiency_bonus AS "proficiencyBonus",
            attacks
       FROM characters
      WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId],
  );
  if (!character) return [];

  const mods = abilityMods(character);
  const prof = character.proficiencyBonus ?? 2;

  const ddbAttacks = (Array.isArray(character.attacks) ? character.attacks : []).map((attack, idx) => {
    const name = String(attack.name ?? `Attack ${idx + 1}`);
    const damage = typeof attack.damage === 'string' ? attack.damage : null;
    const attackBonus = typeof attack.attackBonus === 'number' ? attack.attackBonus : 0;
    const existingId = typeof attack.id === 'string' && attack.id.length > 0 ? attack.id : null;
    return {
      id: existingId ?? `ddb:${idx}:${slug(`${name}-${damage ?? ''}-${attackBonus}`)}`,
      name,
      attackBonus,
      damage,
      damageType: typeof attack.damageType === 'string' ? attack.damageType : null,
      secondaryDamage: typeof attack.secondaryDamage === 'string' ? attack.secondaryDamage : null,
      secondaryDamageType: typeof attack.secondaryDamageType === 'string' ? attack.secondaryDamageType : null,
      range: typeof attack.range === 'string' ? attack.range : null,
      properties: Array.isArray(attack.properties) ? attack.properties.filter((p): p is string => typeof p === 'string') : [],
      source: typeof attack.source === 'string' ? attack.source : 'ddb',
      isMelee: typeof attack.isMelee === 'boolean' ? attack.isMelee : undefined,
      isSpell: typeof attack.isSpell === 'boolean' ? attack.isSpell : undefined,
      saveDc: typeof attack.saveDc === 'number' ? attack.saveDc : null,
      saveAbility: typeof attack.saveAbility === 'string' ? attack.saveAbility : null,
      aoeType: typeof attack.aoeType === 'string' ? attack.aoeType : null,
      aoeSize: typeof attack.aoeSize === 'number' ? attack.aoeSize : null,
      notes: typeof attack.notes === 'string' ? attack.notes : null,
    } satisfies ResolvedAttackOption;
  });

  const { rows: customRows } = await query<CustomAttackRow>(
    `SELECT id, name,
            ability_modifier AS "abilityModifier",
            proficient,
            attack_bonus_override AS "attackBonusOverride",
            damage,
            damage_type AS "damageType",
            secondary_damage AS "secondaryDamage",
            secondary_damage_type AS "secondaryDamageType",
            is_melee AS "isMelee",
            range_normal AS "rangeNormal",
            range_long AS "rangeLong",
            aoe_type AS "aoeType",
            aoe_size AS "aoeSize",
            properties,
            is_spell AS "isSpell",
            save_ability AS "saveAbility",
            save_dc_override AS "saveDcOverride",
            notes,
            display_order AS "displayOrder"
       FROM character_custom_attacks
      WHERE character_id = $1 AND campaign_id = $2
      ORDER BY display_order, created_at`,
    [characterId, campaignId],
  );

  const weaponRows = await loadCustomWeaponRows(characterId, campaignId);
  const weaponsById = new Map(weaponRows.map((w) => [w.id, w]));

  const profileRows = await loadAttackProfileRows(characterId, campaignId);

  const profileWeaponIds = new Set(profileRows.map((p) => p.weaponId).filter((id): id is string => Boolean(id)));

  const hasDdbSyncedProfiles = profileRows.some((row) => row.source === 'ddb');

  return [
    ...(hasDdbSyncedProfiles ? [] : ddbAttacks),
    ...customRows.map((row) => mapCustomAttack(row, mods, prof)),
    ...profileRows.map((row) => mapCustomAttack(mergeProfileWithWeapon(row, row.weaponId ? weaponsById.get(row.weaponId) : undefined), mods, prof, 'profile')),
    ...weaponRows.filter((row) => !profileWeaponIds.has(row.id)).map((row) => mapWeaponAsAttack(row, mods, prof)),
  ];
}

export async function loadCombatRules(
  characterId: string,
  campaignId: string,
): Promise<CombatRuleRow[]> {
  const { rows } = await query<CombatRuleRow>(
    `SELECT id, name, trigger, predicate, effect, priority, notes
       FROM character_combat_rules
      WHERE character_id = $1 AND campaign_id = $2 AND active = TRUE
      ORDER BY priority DESC, created_at`,
    [characterId, campaignId],
  );
  return rows.map((row) => ({
    ...row,
    predicate: (row.predicate ?? {}) as Record<string, unknown>,
    effect: (row.effect ?? {}) as Record<string, unknown>,
  }));
}

function toStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function setHasAny(set: Set<string>, values: string[]): boolean {
  return values.some((v) => set.has(v.toLowerCase()));
}

function setHasAll(set: Set<string>, values: string[]): boolean {
  return values.every((v) => set.has(v.toLowerCase()));
}

function hasAny(values: string[], expected: string[]): boolean {
  return expected.some((v) => values.includes(v.toLowerCase()));
}

function hasAll(values: string[], expected: string[]): boolean {
  return expected.every((v) => values.includes(v.toLowerCase()));
}

function matchesRule(rule: CombatRuleRow, ctx: AttackRuleContext, trigger: string): boolean {
  if (rule.trigger !== trigger) return false;
  const p = rule.predicate ?? {};

  const attackIds = toStringArray(p.attackIds);
  if (attackIds.length > 0 && !attackIds.includes(ctx.attack.id)) return false;

  const attackNames = toStringArray(p.attackNames).map((n) => n.toLowerCase());
  if (attackNames.length > 0 && !attackNames.includes(ctx.attack.name.toLowerCase())) return false;

  const attackSources = toStringArray(p.attackSources).map((s) => s.toLowerCase());
  if (attackSources.length > 0 && !attackSources.includes(ctx.attack.source.toLowerCase())) return false;

  const damageTypes = toStringArray(p.damageTypes).map((s) => s.toLowerCase());
  if (damageTypes.length > 0 && !damageTypes.includes((ctx.attack.damageType ?? '').toLowerCase())) return false;

  if (typeof p.attackRange === 'string' && p.attackRange !== ctx.attackRange) return false;

  const attackProperties = (ctx.attack.properties ?? []).map((prop) => prop.toLowerCase());
  const propertiesAny = toStringArray(p.attackPropertiesAny).map((prop) => prop.toLowerCase());
  if (propertiesAny.length > 0 && !hasAny(attackProperties, propertiesAny)) return false;
  const propertiesAll = toStringArray(p.attackPropertiesAll).map((prop) => prop.toLowerCase());
  if (propertiesAll.length > 0 && !hasAll(attackProperties, propertiesAll)) return false;
  const propertiesNone = toStringArray(p.attackPropertiesNone).map((prop) => prop.toLowerCase());
  if (propertiesNone.length > 0 && hasAny(attackProperties, propertiesNone)) return false;

  if (typeof p.isSpellAttack === 'boolean' && Boolean(ctx.attack.isSpell) !== p.isSpellAttack) return false;
  if (typeof p.isWeaponAttack === 'boolean' && Boolean(ctx.attack.isSpell) === p.isWeaponAttack) return false;
  if (typeof p.targetCover === 'string' && p.targetCover !== (ctx.targetCover ?? 'none')) return false;
  if (typeof p.flanking === 'boolean' && Boolean(ctx.flanking) !== p.flanking) return false;
  if (typeof p.rangedInMelee === 'boolean' && Boolean(ctx.rangedInMelee) !== p.rangedInMelee) return false;

  if (toStringArray(p.attackerConditionsAny).length > 0 && !setHasAny(ctx.attackerConditions, toStringArray(p.attackerConditionsAny))) return false;
  if (toStringArray(p.attackerConditionsAll).length > 0 && !setHasAll(ctx.attackerConditions, toStringArray(p.attackerConditionsAll))) return false;
  if (toStringArray(p.attackerConditionsNone).length > 0 && setHasAny(ctx.attackerConditions, toStringArray(p.attackerConditionsNone))) return false;

  if (toStringArray(p.targetConditionsAny).length > 0 && !setHasAny(ctx.targetConditions, toStringArray(p.targetConditionsAny))) return false;
  if (toStringArray(p.targetConditionsAll).length > 0 && !setHasAll(ctx.targetConditions, toStringArray(p.targetConditionsAll))) return false;
  if (toStringArray(p.targetConditionsNone).length > 0 && setHasAny(ctx.targetConditions, toStringArray(p.targetConditionsNone))) return false;

  const activeFeatures = ctx.activeFeatures.map((f) => f.toLowerCase());
  const featureAny = toStringArray(p.activeFeaturesAny).map((f) => f.toLowerCase());
  if (featureAny.length > 0 && !featureAny.some((f) => activeFeatures.includes(f))) return false;
  const featureAll = toStringArray(p.activeFeaturesAll).map((f) => f.toLowerCase());
  if (featureAll.length > 0 && !featureAll.every((f) => activeFeatures.includes(f))) return false;
  const featureNone = toStringArray(p.activeFeaturesNone).map((f) => f.toLowerCase());
  if (featureNone.length > 0 && featureNone.some((f) => activeFeatures.includes(f))) return false;

  const targetIds = toStringArray(p.targetIds);
  if (targetIds.length > 0 && (!ctx.targetId || !targetIds.includes(ctx.targetId))) return false;

  return true;
}

function numericEffect(effect: Record<string, unknown>, key: string): number {
  return typeof effect[key] === 'number' && Number.isFinite(effect[key]) ? effect[key] as number : 0;
}

function diceEffect(effect: Record<string, unknown>, key = 'extraDice'): { count: number; faces: number } | null {
  const raw = effect[key];
  if (!raw || typeof raw !== 'object') return null;
  const dice = raw as Record<string, unknown>;
  const count = typeof dice.count === 'number' ? dice.count : 0;
  const faces = typeof dice.faces === 'number' ? dice.faces : 0;
  if (!Number.isInteger(count) || !Number.isInteger(faces) || count <= 0 || faces <= 0) return null;
  return { count, faces };
}

function attackRollDiceEffect(
  effect: Record<string, unknown>,
): { count: number; faces: number; mode: RollDiceMode } | null {
  const dice = diceEffect(effect, 'attackRollDice');
  if (!dice) return null;
  const raw = effect.attackRollDice as Record<string, unknown>;
  const mode = raw.mode === 'subtract' ? 'subtract' : raw.mode === 'add' ? 'add' : null;
  if (!mode) return null;
  return { ...dice, mode };
}

export function resolveAttackRules(
  ctx: AttackRuleContext,
  rules: CombatRuleRow[],
  override?: AdvantageState,
): AttackRuleResolution {
  const advantageReasons: CombatRuleReason[] = [];
  const disadvantageReasons: CombatRuleReason[] = [];
  const attackBonusReasons: CombatRuleReason[] = [];
  const attackRollDiceReasons: CombatRuleReason[] = [];
  const targetCoverReasons: CombatRuleReason[] = [];
  const damageBonusReasons: CombatRuleReason[] = [];
  const attackRollDice: AttackRuleResolution['attackRollDice'] = [];
  const extraDice: AttackRuleResolution['extraDice'] = [];
  let attackBonusDelta = 0;
  let targetCoverAcBonus = 0;
  let damageBonus = 0;

  function addAdv(label: string, source: CombatRuleReason['source'], detail?: string, ruleId?: string) {
    advantageReasons.push({ source, label, detail, ruleId });
  }
  function addDis(label: string, source: CombatRuleReason['source'], detail?: string, ruleId?: string) {
    disadvantageReasons.push({ source, label, detail, ruleId });
  }

  if (ctx.attackerConditions.has('invisible') || ctx.attackerConditions.has('hidden')) addAdv('Attacker unseen', 'condition');
  if (ctx.attackerConditions.has('blinded')) addDis('Attacker blinded', 'condition');
  if (ctx.attackerConditions.has('frightened')) addDis('Attacker frightened', 'condition');
  if (ctx.attackerConditions.has('poisoned')) addDis('Attacker poisoned', 'condition');
  if (ctx.attackerConditions.has('prone')) addDis('Attacker prone', 'condition');
  if (ctx.attackerConditions.has('restrained')) addDis('Attacker restrained', 'condition');
  if (ctx.attackerEffects.includes('hidden')) addAdv('Hidden attacker', 'transient_effect');
  if (ctx.attackerEffects.includes('advantage_next_attack')) addAdv('Help action', 'transient_effect');

  if (ctx.targetConditions.has('invisible') || ctx.targetConditions.has('hidden')) addDis('Target unseen', 'condition');
  if (ctx.targetConditions.has('blinded')) addAdv('Target blinded', 'condition');
  if (ctx.targetConditions.has('paralyzed') || ctx.targetConditions.has('stunned') || ctx.targetConditions.has('unconscious')) {
    addAdv('Target incapacitated', 'condition');
  }
  if (ctx.targetConditions.has('restrained')) addAdv('Target restrained', 'condition');
  if (ctx.targetConditions.has('prone')) {
    if (ctx.attackRange === 'melee') addAdv('Melee attack against prone target', 'condition');
    else addDis('Ranged attack against prone target', 'condition');
  }
  if (ctx.targetEffects.includes('dodging')) addDis('Target dodging', 'transient_effect');

  for (const rule of rules) {
    const matchesAttack = matchesRule(rule, ctx, 'attack_roll');
    const matchesDamage = matchesRule(rule, ctx, 'damage_roll');
    if (!matchesAttack && !matchesDamage) continue;
    const reason: CombatRuleReason = {
      source: 'rule',
      label: rule.name,
      detail: typeof rule.effect.reason === 'string' ? rule.effect.reason : rule.notes ?? undefined,
      ruleId: rule.id,
    };

    if (matchesAttack) {
      if (rule.effect.advantage === 'advantage') advantageReasons.push(reason);
      if (rule.effect.advantage === 'disadvantage') disadvantageReasons.push(reason);
      const attackBonus = numericEffect(rule.effect, 'attackBonus');
      if (attackBonus !== 0) {
        attackBonusDelta += attackBonus;
        attackBonusReasons.push(reason);
      }
      const attackDice = attackRollDiceEffect(rule.effect);
      if (attackDice) {
        attackRollDice.push({ ...attackDice, source: rule.name, ruleId: rule.id });
        attackRollDiceReasons.push(reason);
      }
      const coverBonus = numericEffect(rule.effect, 'targetCoverAcBonus');
      if (coverBonus !== 0) {
        targetCoverAcBonus = Math.max(targetCoverAcBonus, coverBonus);
        targetCoverReasons.push(reason);
      }
    }

    if (matchesDamage || matchesAttack) {
      const bonus = numericEffect(rule.effect, 'damageBonus');
      if (bonus !== 0) {
        damageBonus += bonus;
        damageBonusReasons.push(reason);
      }
      const dice = diceEffect(rule.effect);
      if (dice) extraDice.push({ ...dice, source: rule.name, ruleId: rule.id });
    }
  }

  let advantage: AdvantageState = 'none';
  if (advantageReasons.length > 0 && disadvantageReasons.length === 0) advantage = 'advantage';
  else if (disadvantageReasons.length > 0 && advantageReasons.length === 0) advantage = 'disadvantage';

  if (override) {
    advantage = override;
    if (override === 'advantage') advantageReasons.push({ source: 'override', label: 'Manual advantage' });
    else if (override === 'disadvantage') disadvantageReasons.push({ source: 'override', label: 'Manual disadvantage' });
  }

  return {
    advantage,
    advantageReasons,
    disadvantageReasons,
    attackBonusDelta,
    attackBonusReasons,
    attackRollDice,
    attackRollDiceReasons,
    targetCoverAcBonus,
    targetCoverReasons,
    damageBonus,
    damageBonusReasons,
    extraDice,
  };
}

export function pickAttack(
  attacks: ResolvedAttackOption[],
  params: { attackId?: string; attackName?: string },
): ResolvedAttackOption | null {
  if (params.attackId) {
    const byId = attacks.find((a) => a.id === params.attackId);
    if (byId) return byId;
  }
  if (params.attackName) {
    return attacks.find((a) => a.name.toLowerCase() === params.attackName!.toLowerCase()) ?? null;
  }
  return null;
}
