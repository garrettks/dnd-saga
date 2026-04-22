// Class feature effects registry.
//
// Each entry defines the mechanical effects of a limited-use class feature.
// The activation endpoint dispatches against this table to validate the slug,
// determine activation type, and compute instant effects (heals, flags).
// Damage bonuses and resistances are resolved at damage-calculation time by
// querying combatant_active_features and calling the helpers below.
//
// Features not in this registry can still be "activated" (charge decremented,
// row inserted) but yield no automatic mechanical effects — the DM narrates.
//
// Slugs are lowercase-hyphenated. DDB slugs like "class-barbarian-rage" are
// normalised to "rage" by stripping the "class-<class>-" prefix on lookup.

export type FeatureActivationType = 'sustained' | 'instant';

export interface FeatureDamageBonus {
  flatBonus?: (characterLevel: number) => number;
  extraDice?: { count: number; faces: number };
  // Only apply bonus when damage type is in this list (undefined = always)
  damageTypes?: string[];
  // Only apply when attacker's metadata.markedTargetId matches the target (Hunter's Mark)
  requiresMetadataTargetMatch?: boolean;
}

export interface FeatureEffect {
  slug: string;
  name: string;
  activationType: FeatureActivationType;
  actionSlot: 'action' | 'bonus_action' | 'free';
  durationRounds?: number;
  grantsResistances?: string[];
  damageBonus?: FeatureDamageBonus;
  // One-off flags set on activation response (e.g. 'extra_action' for Action Surge)
  flags?: string[];
  // If true, deactivates any active concentration spell on the combatant
  breaksConcentration?: boolean;
  // For instant healing features: given rolled dice face values, returns HP recovered
  instantHeal?: (characterLevel: number, dice: number[]) => number;
}

// ─── Registry ────────────────────────────────────────────────────────────────

const REGISTRY: Record<string, FeatureEffect> = {
  rage: {
    slug: 'rage',
    name: 'Rage',
    activationType: 'sustained',
    actionSlot: 'bonus_action',
    durationRounds: 10,
    grantsResistances: ['bludgeoning', 'piercing', 'slashing'],
    damageBonus: {
      // PHB Rage Damage: +2 at lvl 1, +3 at lvl 9, +4 at lvl 16
      flatBonus: (level) => (level >= 16 ? 4 : level >= 9 ? 3 : 2),
      // Rage bonus only applies to weapon attacks that use STR — approximated
      // here as non-spell bludgeoning/piercing/slashing damage
      damageTypes: ['bludgeoning', 'piercing', 'slashing'],
    },
    breaksConcentration: true,
  },

  'action-surge': {
    slug: 'action-surge',
    name: 'Action Surge',
    activationType: 'instant',
    actionSlot: 'free',
    flags: ['extra_action'],
  },

  'second-wind': {
    slug: 'second-wind',
    name: 'Second Wind',
    activationType: 'instant',
    actionSlot: 'bonus_action',
    instantHeal: (level, dice) => dice[0] + level,
  },

  'hunters-mark': {
    slug: 'hunters-mark',
    name: "Hunter's Mark",
    activationType: 'sustained',
    actionSlot: 'bonus_action',
    damageBonus: {
      extraDice: { count: 1, faces: 6 },
      requiresMetadataTargetMatch: true,
    },
    breaksConcentration: true,
  },
};

// ─── Lookup ───────────────────────────────────────────────────────────────────

// Normalises DDB slugs ("class-barbarian-rage") to registry keys ("rage").
function normaliseSlug(raw: string): string {
  // Strip leading "class-<word>-" prefix if present
  const stripped = raw.trim().toLowerCase().replace(/^class-[a-z]+-/, '');
  return stripped;
}

export function resolveFeature(slug: string): FeatureEffect | null {
  return REGISTRY[normaliseSlug(slug)] ?? null;
}

// ─── Damage-time helpers ──────────────────────────────────────────────────────

export interface ActiveFeatureRef {
  slug: string;
  metadata: Record<string, unknown>;
}

/** Returns all damage resistances granted by a set of active feature slugs. */
export function collectFeatureResistances(slugs: string[]): string[] {
  const result = new Set<string>();
  for (const slug of slugs) {
    const fx = resolveFeature(slug);
    if (fx?.grantsResistances) {
      for (const r of fx.grantsResistances) result.add(r);
    }
  }
  return [...result];
}

/**
 * Returns the total flat damage bonus from the attacker's active features.
 * `targetCombatantId` is used for requiresMetadataTargetMatch (Hunter's Mark).
 */
export function computeFeatureDamageBonus(
  activeFeatures: ActiveFeatureRef[],
  damageType: string,
  characterLevel: number,
  targetCombatantId?: string,
): number {
  let total = 0;
  const dtype = damageType.toLowerCase();
  for (const af of activeFeatures) {
    const fx = resolveFeature(af.slug);
    if (!fx?.damageBonus?.flatBonus) continue;
    const { flatBonus, damageTypes, requiresMetadataTargetMatch } = fx.damageBonus;
    if (damageTypes && !damageTypes.includes(dtype)) continue;
    if (requiresMetadataTargetMatch) {
      if (!targetCombatantId || af.metadata['markedTargetId'] !== targetCombatantId) continue;
    }
    total += flatBonus(characterLevel);
  }
  return total;
}

/**
 * Returns extra damage dice from active features (e.g. Hunter's Mark 1d6).
 * These are returned to the client so the player can roll the additional dice.
 */
export function collectFeatureExtraDice(
  activeFeatures: ActiveFeatureRef[],
  damageType: string,
  targetCombatantId?: string,
): Array<{ count: number; faces: number }> {
  const result: Array<{ count: number; faces: number }> = [];
  const dtype = damageType.toLowerCase();
  for (const af of activeFeatures) {
    const fx = resolveFeature(af.slug);
    if (!fx?.damageBonus?.extraDice) continue;
    const { damageTypes, requiresMetadataTargetMatch, extraDice } = fx.damageBonus;
    if (damageTypes && !damageTypes.includes(dtype)) continue;
    if (requiresMetadataTargetMatch) {
      if (!targetCombatantId || af.metadata['markedTargetId'] !== targetCombatantId) continue;
    }
    result.push(extraDice);
  }
  return result;
}
