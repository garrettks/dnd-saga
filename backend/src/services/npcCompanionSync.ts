import { query } from '../db/client';
import { indexCharacter, reindexNpcFromDatabase } from './campaignEmbeddingWrites';

export function numberFromProfile(
  profile: Record<string, unknown> | null,
  keys: string[],
  fallback: number | null = null,
): number | null {
  if (!profile) return fallback;
  for (const key of keys) {
    const raw = profile[key];
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (typeof raw === 'string') {
      const parsed = Number.parseInt(raw, 10);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return fallback;
}

export function stringFromProfile(
  profile: Record<string, unknown> | null,
  keys: string[],
): string | null {
  if (!profile) return null;
  for (const key of keys) {
    const raw = profile[key];
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
  }
  return null;
}

export function arrayFromProfile(
  profile: Record<string, unknown> | null,
  keys: string[],
): unknown[] | null {
  if (!profile) return null;
  for (const key of keys) {
    const raw = profile[key];
    if (Array.isArray(raw)) return raw;
  }
  return null;
}

function stringArrayFromProfile(
  profile: Record<string, unknown> | null,
  keys: string[],
): string[] | null {
  const arr = arrayFromProfile(profile, keys);
  if (!arr) return null;
  return arr.filter((v): v is string => typeof v === 'string');
}

/** Parse speed from a number or strings like "30 ft." / "30". */
export function speedFromProfile(
  profile: Record<string, unknown> | null,
  fallback = 30,
): number {
  if (!profile) return fallback;
  const raw = profile.speed;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const match = raw.match(/\d+/);
    if (match) {
      const parsed = Number.parseInt(match[0], 10);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return fallback;
}

function attacksFromProfile(profile: Record<string, unknown> | null): unknown[] {
  const top = arrayFromProfile(profile, ['attacks', 'actions']);
  if (top) return top;
  const nested = profile?.profile;
  if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
    return arrayFromProfile(nested as Record<string, unknown>, ['attacks', 'actions']) ?? [];
  }
  return [];
}

/**
 * Push NPC name / notes / stat_block_profile onto the linked companion character.
 * Preserves hp_current (clamped to new max). Only overwrites ability scores when
 * present on the profile so editor saves without abilities don't reset to 10.
 */
export async function syncNpcStatBlockToLinkedCompanion(
  campaignId: string,
  npcId: string,
): Promise<string | null> {
  const { rows: [npc] } = await query<{
    linkedCharacterId: string | null;
    name: string;
    notes: string | null;
    statBlockProfile: Record<string, unknown> | null;
  }>(
    `SELECT linked_character_id AS "linkedCharacterId",
            name,
            notes,
            stat_block_profile AS "statBlockProfile"
       FROM npcs
      WHERE id = $1 AND campaign_id = $2`,
    [npcId, campaignId],
  );
  if (!npc?.linkedCharacterId) return null;

  const profile = npc.statBlockProfile;
  const hpMax = numberFromProfile(profile, ['hp_max', 'hpMax', 'hit_points', 'hitPoints'], 1) ?? 1;
  const ac = numberFromProfile(profile, ['ac', 'armor_class', 'armorClass'], null);
  const speed = speedFromProfile(profile, 30);
  const initiative = numberFromProfile(profile, ['initiative_modifier', 'initiativeModifier'], 0) ?? 0;
  const race = stringFromProfile(profile, ['race', 'type', 'creature_type', 'creatureType']);
  const className = stringFromProfile(profile, ['class', 'classes']);
  const attacks = attacksFromProfile(profile);
  const damageResistances = stringArrayFromProfile(profile, [
    'damage_resistances',
    'damageResistances',
  ]);
  const damageImmunities = stringArrayFromProfile(profile, [
    'damage_immunities',
    'damageImmunities',
  ]);
  const damageVulnerabilities = stringArrayFromProfile(profile, [
    'damage_vulnerabilities',
    'damageVulnerabilities',
  ]);

  const str = numberFromProfile(profile, ['str', 'strength'], null);
  const dex = numberFromProfile(profile, ['dex', 'dexterity'], null);
  const con = numberFromProfile(profile, ['con', 'constitution'], null);
  const intScore = numberFromProfile(profile, ['int', 'intelligence'], null);
  const wis = numberFromProfile(profile, ['wis', 'wisdom'], null);
  const cha = numberFromProfile(profile, ['cha', 'charisma'], null);

  await query(
    `UPDATE characters
        SET name = $1,
            notes = $2,
            class = COALESCE($3, class),
            race = COALESCE($4, race),
            str = COALESCE($5, str),
            dex = COALESCE($6, dex),
            con = COALESCE($7, con),
            int = COALESCE($8, int),
            wis = COALESCE($9, wis),
            cha = COALESCE($10, cha),
            hp_max = $11,
            hp_current = LEAST(hp_current, $11),
            ac = $12,
            speed = $13,
            initiative_modifier = $14,
            attacks = $15::jsonb,
            damage_resistances = COALESCE($16::text[], damage_resistances),
            damage_immunities = COALESCE($17::text[], damage_immunities),
            damage_vulnerabilities = COALESCE($18::text[], damage_vulnerabilities),
            updated_at = NOW()
      WHERE id = $19 AND campaign_id = $20`,
    [
      npc.name,
      npc.notes,
      className,
      race,
      str,
      dex,
      con,
      intScore,
      wis,
      cha,
      hpMax,
      ac,
      speed,
      initiative,
      JSON.stringify(attacks),
      damageResistances,
      damageImmunities,
      damageVulnerabilities,
      npc.linkedCharacterId,
      campaignId,
    ],
  );

  const { rows: [c] } = await query<{
    name: string;
    race: string | null;
    class: string;
    subclass: string | null;
    level: number;
    background: string | null;
    hpCurrent: number | null;
    hpMax: number | null;
    ac: number | null;
    spells: unknown;
    features: unknown;
    inventory: unknown;
    currency: unknown;
    traits: unknown;
    proficiencies: unknown;
    multiclass: unknown;
    personality: unknown;
  }>(
    `SELECT name, race, class, subclass, level, background,
            hp_current AS "hpCurrent",
            hp_max AS "hpMax",
            ac, spells, features, inventory, currency,
            traits, proficiencies, multiclass, personality
       FROM characters
      WHERE id = $1 AND campaign_id = $2`,
    [npc.linkedCharacterId, campaignId],
  );
  if (c) {
    indexCharacter({
      campaignId,
      characterId: npc.linkedCharacterId,
      name: c.name,
      race: c.race,
      class: c.class,
      subclass: c.subclass,
      level: c.level,
      background: c.background,
      hpCurrent: c.hpCurrent,
      hpMax: c.hpMax,
      ac: c.ac,
      spells: c.spells,
      features: c.features,
      inventory: c.inventory,
      currency: c.currency,
      traits: c.traits,
      proficiencies: c.proficiencies,
      multiclass: c.multiclass,
      personality: c.personality,
    });
  }

  return npc.linkedCharacterId;
}

/**
 * Push a companion character's overlapping combat stats back onto its linked
 * NPC `stat_block_profile` so the world roster / NPC editor stay consistent with
 * DM edits made on the party sheet. Only the fields the NPC editor also owns are
 * mirrored (abilities, hp_max, ac, speed, initiative, damage lists, attacks);
 * hp_current and non-combat sheet data (skills, spells, features) stay on the
 * character row. Writes directly to the npcs table, so it does NOT re-trigger
 * the forward sync.
 */
export async function syncCompanionToLinkedNpc(
  campaignId: string,
  characterId: string,
): Promise<string | null> {
  const { rows: [c] } = await query<{
    linkedNpcId: string | null;
    name: string;
    notes: string | null;
    str: number | null;
    dex: number | null;
    con: number | null;
    int: number | null;
    wis: number | null;
    cha: number | null;
    hpMax: number | null;
    ac: number | null;
    speed: number | null;
    initiativeModifier: number | null;
    attacks: unknown;
    damageResistances: string[] | null;
    damageImmunities: string[] | null;
    damageVulnerabilities: string[] | null;
  }>(
    `SELECT linked_npc_id AS "linkedNpcId",
            name,
            notes,
            str, dex, con, int, wis, cha,
            hp_max AS "hpMax",
            ac,
            speed,
            initiative_modifier AS "initiativeModifier",
            attacks,
            damage_resistances AS "damageResistances",
            damage_immunities AS "damageImmunities",
            damage_vulnerabilities AS "damageVulnerabilities"
       FROM characters
      WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId],
  );
  if (!c?.linkedNpcId) return null;

  const { rows: [npc] } = await query<{
    statBlockProfile: Record<string, unknown> | null;
  }>(
    `SELECT stat_block_profile AS "statBlockProfile"
       FROM npcs
      WHERE id = $1 AND campaign_id = $2`,
    [c.linkedNpcId, campaignId],
  );

  const existing =
    npc?.statBlockProfile && typeof npc.statBlockProfile === 'object' && !Array.isArray(npc.statBlockProfile)
      ? npc.statBlockProfile
      : {};
  const attacks = Array.isArray(c.attacks) ? c.attacks : (existing.attacks ?? []);

  const mergedProfile: Record<string, unknown> = {
    ...existing,
    hp_max: c.hpMax,
    ac: c.ac,
    speed: c.speed,
    initiative_modifier: c.initiativeModifier,
    str: c.str,
    dex: c.dex,
    con: c.con,
    int: c.int,
    wis: c.wis,
    cha: c.cha,
    damage_resistances: c.damageResistances ?? [],
    damage_immunities: c.damageImmunities ?? [],
    damage_vulnerabilities: c.damageVulnerabilities ?? [],
    attacks,
  };

  await query(
    `UPDATE npcs
        SET name = $1,
            notes = $2,
            stat_block_profile = $3::jsonb,
            updated_at = NOW()
      WHERE id = $4 AND campaign_id = $5`,
    [c.name, c.notes, JSON.stringify(mergedProfile), c.linkedNpcId, campaignId],
  );

  await reindexNpcFromDatabase(campaignId, c.linkedNpcId);
  return c.linkedNpcId;
}
