import type { EnemyData } from '@/components/combat/dm/EnemyRosterSearch';

/**
 * NPC `stat_block_profile` JSON uses snake_case keys matching encounter resolution.
 */
export function enemyDataToNpcStatProfile(d: EnemyData): Record<string, unknown> {
  return {
    hp_max: d.hpMax,
    hp_current: d.hpMax,
    ac: d.ac,
    initiative_modifier: d.initiativeModifier,
    speed: d.speed || null,
    creature_type: d.creatureType || null,
    cr: d.cr || null,
    damage_resistances: d.damageResistances,
    damage_immunities: d.damageImmunities,
    damage_vulnerabilities: d.damageVulnerabilities,
    legendary_resistance: d.legendaryResistance ?? 0,
    str: d.str ?? 10,
    dex: d.dex ?? 10,
    con: d.con ?? 10,
    int: d.int ?? 10,
    wis: d.wis ?? 10,
    cha: d.cha ?? 10,
    perception_dc: d.perceptionDc,
    profile: d.profile ?? {},
  };
}

export function npcStatProfileToEnemyData(name: string, raw: Record<string, unknown> | null | undefined): EnemyData {
  const p = raw ?? {};
  const num = (k1: string, k2: string, fallback: number) => {
    const v = p[k1] ?? p[k2];
    return typeof v === 'number' && !Number.isNaN(v) ? v : fallback;
  };
  const str = (k1: string, k2: string) => {
    const v = p[k1] ?? p[k2];
    return typeof v === 'string' ? v : '';
  };
  const arr = (k1: string, k2: string): string[] => {
    const v = p[k1] ?? p[k2];
    return Array.isArray(v) ? (v as string[]) : [];
  };
  return {
    name,
    hpMax: num('hp_max', 'hpMax', 10),
    ac: num('ac', 'ac', 10),
    initiativeModifier: num('initiative_modifier', 'initiativeModifier', 0),
    speed: str('speed', 'speed'),
    creatureType: str('creature_type', 'creatureType'),
    cr: str('cr', 'cr'),
    damageResistances: arr('damage_resistances', 'damageResistances'),
    damageImmunities: arr('damage_immunities', 'damageImmunities'),
    damageVulnerabilities: arr('damage_vulnerabilities', 'damageVulnerabilities'),
    legendaryResistance: num('legendary_resistance', 'legendaryResistance', 0),
    str: num('str', 'strength', 10),
    dex: num('dex', 'dexterity', 10),
    con: num('con', 'constitution', 10),
    int: num('int', 'intelligence', 10),
    wis: num('wis', 'wisdom', 10),
    cha: num('cha', 'charisma', 10),
    profile:
      typeof p.profile === 'object' && p.profile !== null
        ? (p.profile as Record<string, unknown>)
        : {},
    perceptionDc:
      typeof p.perception_dc === 'number'
        ? p.perception_dc
        : typeof p.perceptionDc === 'number'
          ? p.perceptionDc
          : null,
  };
}
