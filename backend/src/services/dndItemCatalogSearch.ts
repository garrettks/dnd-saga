/**
 * SRD item catalog (dnd5eapi.co) — shared by GET /rules/items/search and
 * worldActions award_item resolution.
 */
const DND_API = 'https://www.dnd5eapi.co/api/2014';

const cache = new Map<string, { data: unknown; expiresAt: number }>();
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

async function cachedFetch(url: string): Promise<unknown> {
  const now = Date.now();
  const cached = cache.get(url);
  if (cached && cached.expiresAt > now) return cached.data;

  const res = await fetch(url);
  if (!res.ok) {
    const err = new Error(`Upstream API error: ${res.status}`);
    (err as NodeJS.ErrnoException).code = String(res.status);
    throw err;
  }
  const data = await res.json();
  cache.set(url, { data, expiresAt: now + CACHE_TTL_MS });
  return data;
}

interface DnDListItem {
  index: string;
  name: string;
  url: string;
}
interface DnDListResponse {
  results: DnDListItem[];
}

interface DnDEquipmentDetail {
  index: string;
  name: string;
  equipment_category?: { name?: string } | null;
  gear_category?: { name?: string } | null;
  weapon_category?: string | null;
  weapon_range?: string | null;
  category_range?: string | null;
  armor_category?: string | null;
  cost?: { quantity?: number; unit?: string } | null;
  weight?: number | null;
  desc?: string[] | null;
  damage?: {
    damage_dice?: string;
    damage_type?: { name?: string } | null;
  } | null;
  range?: { normal?: number | null; long?: number | null } | null;
  properties?: Array<{ name?: string }> | null;
  armor_class?: { base?: number; dex_bonus?: boolean; max_bonus?: number | null } | null;
  str_minimum?: number | null;
  stealth_disadvantage?: boolean | null;
  tool_category?: string | null;
}

interface DnDMagicItemDetail {
  index: string;
  name: string;
  equipment_category?: { name?: string } | null;
  desc?: string[] | null;
  rarity?: { name?: string } | null;
}

export interface ItemConfig {
  name: string;
  slug: string;
  source: 'srd-equipment' | 'srd-magic-item' | 'srd-valuables';
  category: string;
  rarity?: string;
  weight?: number;
  cost?: string;
  description?: string;
  attunement?: boolean;
  equipable: boolean;
  consumable: boolean;
  weapon?: {
    category?: string;
    range?: string;
    damage?: string;
    damageType?: string;
    rangeNormal?: number;
    rangeLong?: number;
    properties: string[];
  };
  armor?: {
    category?: string;
    baseAc?: number;
    dexBonus?: boolean;
    maxBonus?: number;
    strMinimum?: number;
    stealthDisadvantage?: boolean;
  };
}

const DESCRIPTION_CHAR_LIMIT = 600;
const ITEM_SEARCH_LIMIT = 12;

const VALUABLE_ITEMS: ReadonlyArray<{
  slug: string;
  name: string;
  category: string;
  cost: string;
  description?: string;
  aliases?: string[];
}> = [
  {
    slug: 'gem-diamond-50gp',
    name: 'Diamond (50 gp)',
    category: 'Gemstone',
    cost: '50 gp',
    description: 'A small cut diamond, often used as jewelry or spell material.',
    aliases: ['diamond', 'diamonds', 'gem', 'gems', 'jewel'],
  },
  {
    slug: 'gem-diamond-300gp',
    name: 'Diamond (300 gp)',
    category: 'Gemstone',
    cost: '300 gp',
    description: 'A valuable diamond commonly used for high-tier spell components.',
    aliases: ['diamond', 'diamonds', 'gem', 'gems', 'jewel'],
  },
  {
    slug: 'gem-ruby-50gp',
    name: 'Ruby (50 gp)',
    category: 'Gemstone',
    cost: '50 gp',
    description: 'A polished red gemstone suitable for trade or adornment.',
    aliases: ['ruby', 'rubies', 'gem', 'gems', 'jewel'],
  },
  {
    slug: 'gem-emerald-50gp',
    name: 'Emerald (50 gp)',
    category: 'Gemstone',
    cost: '50 gp',
    description: 'A vivid green gemstone traded as portable wealth.',
    aliases: ['emerald', 'emeralds', 'gem', 'gems', 'jewel'],
  },
  {
    slug: 'gem-sapphire-50gp',
    name: 'Sapphire (50 gp)',
    category: 'Gemstone',
    cost: '50 gp',
    description: 'A deep blue gemstone prized by nobles and merchants.',
    aliases: ['sapphire', 'sapphires', 'gem', 'gems', 'jewel'],
  },
  {
    slug: 'jewelry-gold-ring-25gp',
    name: 'Gold Ring',
    category: 'Jewelry',
    cost: '25 gp',
    description: 'A decorative ring that can also be sold as a trade good.',
    aliases: ['ring', 'jewelry', 'jewel'],
  },
  {
    slug: 'jewelry-silver-necklace-25gp',
    name: 'Silver Necklace',
    category: 'Jewelry',
    cost: '25 gp',
    description: 'A worked silver necklace with modest resale value.',
    aliases: ['necklace', 'jewelry', 'jewel'],
  },
];

function clampDescription(desc: string[] | null | undefined): string | undefined {
  if (!Array.isArray(desc) || desc.length === 0) return undefined;
  const joined = desc.filter((line) => typeof line === 'string').join('\n\n').trim();
  if (!joined) return undefined;
  return joined.length > DESCRIPTION_CHAR_LIMIT
    ? `${joined.slice(0, DESCRIPTION_CHAR_LIMIT - 1)}…`
    : joined;
}

function detectAttunement(desc: string[] | null | undefined): boolean {
  if (!Array.isArray(desc)) return false;
  return desc.some((line) => typeof line === 'string' && /requires attunement/i.test(line));
}

function detectConsumable(category: string, name: string, desc: string[] | null | undefined): boolean {
  const haystack = `${category} ${name}`.toLowerCase();
  if (/potion|scroll|ammunition|food|drink|ration|elixir/.test(haystack)) return true;
  if (Array.isArray(desc)) {
    return desc.some(
      (line) =>
        typeof line === 'string' &&
        /once consumed|when you drink|disappears after|destroyed when/i.test(line)
    );
  }
  return false;
}

function formatCost(cost: DnDEquipmentDetail['cost']): string | undefined {
  if (!cost || typeof cost.quantity !== 'number' || !cost.unit) return undefined;
  return `${cost.quantity} ${cost.unit}`;
}

function normalizeEquipment(item: DnDEquipmentDetail): ItemConfig {
  const category =
    item.equipment_category?.name?.trim() ?? item.gear_category?.name?.trim() ?? 'Adventuring Gear';
  const isWeapon = Boolean(item.weapon_category || item.damage);
  const isArmor = Boolean(item.armor_category);

  const description = clampDescription(item.desc);
  const equipable = isWeapon || isArmor;

  const config: ItemConfig = {
    name: item.name,
    slug: item.index,
    source: 'srd-equipment',
    category,
    weight: typeof item.weight === 'number' ? item.weight : undefined,
    cost: formatCost(item.cost),
    description,
    attunement: false,
    equipable,
    consumable: detectConsumable(category, item.name, item.desc),
  };

  if (isWeapon) {
    config.weapon = {
      category: item.weapon_category ?? undefined,
      range: item.weapon_range ?? item.category_range ?? undefined,
      damage: item.damage?.damage_dice,
      damageType: item.damage?.damage_type?.name ?? undefined,
      rangeNormal: typeof item.range?.normal === 'number' ? item.range!.normal! : undefined,
      rangeLong: typeof item.range?.long === 'number' ? item.range!.long! : undefined,
      properties: Array.isArray(item.properties)
        ? item.properties.map((p) => p?.name).filter((n): n is string => Boolean(n))
        : [],
    };
  }
  if (isArmor) {
    config.armor = {
      category: item.armor_category ?? undefined,
      baseAc: item.armor_class?.base,
      dexBonus: item.armor_class?.dex_bonus,
      maxBonus: item.armor_class?.max_bonus ?? undefined,
      strMinimum: item.str_minimum ?? undefined,
      stealthDisadvantage: item.stealth_disadvantage ?? undefined,
    };
  }

  return config;
}

function normalizeMagicItem(item: DnDMagicItemDetail): ItemConfig {
  const category = item.equipment_category?.name?.trim() ?? 'Magic Item';
  const description = clampDescription(item.desc);
  const attunement = detectAttunement(item.desc);
  const consumable = detectConsumable(category, item.name, item.desc);

  return {
    name: item.name,
    slug: item.index,
    source: 'srd-magic-item',
    category,
    rarity: item.rarity?.name ?? undefined,
    description,
    attunement,
    consumable,
    equipable: !consumable,
  };
}

export function normalizeQuery(q: string): string {
  return q.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function normalizeItemName(name: string): string {
  return normalizeQuery(name);
}

async function listForType(path: string): Promise<DnDListItem[]> {
  try {
    const data = (await cachedFetch(`${DND_API}${path}`)) as DnDListResponse;
    return Array.isArray(data?.results) ? data.results : [];
  } catch (err) {
    console.warn(`[dndItemCatalogSearch] list fetch failed for ${path}:`, err);
    return [];
  }
}

async function detailForType<T>(path: string, slug: string): Promise<T | null> {
  try {
    return (await cachedFetch(`${DND_API}${path}/${slug}`)) as T;
  } catch (err) {
    console.warn(`[dndItemCatalogSearch] detail fetch failed for ${path}/${slug}:`, err);
    return null;
  }
}

type CatalogHit = {
  source: ItemConfig['source'];
  slug: string;
  name: string;
  score: number;
};

function scoreNameMatch(queryNorm: string, itemName: string): number {
  const n = normalizeItemName(itemName);
  if (n === queryNorm) return 0;
  if (n.startsWith(queryNorm)) return 1;
  if (n.includes(queryNorm)) return 2;
  return -1;
}

async function buildCandidates(queryNorm: string): Promise<CatalogHit[]> {
  const [equipmentList, magicList] = await Promise.all([
    listForType('/equipment'),
    listForType('/magic-items'),
  ]);

  const candidates: CatalogHit[] = [];
  const score = (name: string): number => scoreNameMatch(queryNorm, name);

  for (const item of equipmentList) {
    const s = score(item.name);
    if (s >= 0) candidates.push({ source: 'srd-equipment', slug: item.index, name: item.name, score: s });
  }
  for (const item of magicList) {
    const s = score(item.name);
    if (s >= 0) candidates.push({ source: 'srd-magic-item', slug: item.index, name: item.name, score: s });
  }
  for (const item of VALUABLE_ITEMS) {
    const aliasScore = Array.isArray(item.aliases)
      ? item
          .aliases!.map((alias) => score(alias))
          .filter((s) => s >= 0)
          .sort((a, b) => a - b)[0]
      : undefined;
    const s = score(item.name);
    const best = typeof aliasScore === 'number' ? (s >= 0 ? Math.min(s, aliasScore) : aliasScore) : s;
    if (best >= 0) candidates.push({ source: 'srd-valuables', slug: item.slug, name: item.name, score: best });
  }

  candidates.sort((a, b) => a.score - b.score || a.name.localeCompare(b.name));
  return candidates;
}

async function hydrateHit(hit: CatalogHit): Promise<ItemConfig | null> {
  if (hit.source === 'srd-equipment') {
    const detail = await detailForType<DnDEquipmentDetail>('/equipment', hit.slug);
    return detail ? normalizeEquipment(detail) : null;
  }
  if (hit.source === 'srd-valuables') {
    const item = VALUABLE_ITEMS.find((v) => v.slug === hit.slug);
    if (!item) return null;
    return {
      name: item.name,
      slug: item.slug,
      source: 'srd-valuables',
      category: item.category,
      cost: item.cost,
      description: item.description,
      attunement: false,
      equipable: false,
      consumable: false,
    };
  }
  const detail = await detailForType<DnDMagicItemDetail>('/magic-items', hit.slug);
  return detail ? normalizeMagicItem(detail) : null;
}

/** Same behavior as legacy GET /rules/items/search (includes weak substring matches). */
export async function searchItemConfigs(rawQuery: string, limit: number): Promise<ItemConfig[]> {
  const q = normalizeQuery(rawQuery);
  const lim = Number.isFinite(limit) ? Math.max(1, Math.min(25, Math.floor(limit))) : ITEM_SEARCH_LIMIT;
  if (q.length < 2) return [];

  const candidates = await buildCandidates(q);
  const top = candidates.slice(0, lim);
  const results = await Promise.all(top.map((hit) => hydrateHit(hit)));
  return results.filter((r): r is ItemConfig => r !== null);
}

/**
 * For automated awards: only exact or prefix name match (score 0–1).
 * Weak substring-only matches return null so the DM must pick from search.
 */
export async function resolveStrictItemConfigForAward(name: string): Promise<ItemConfig | null> {
  const q = normalizeQuery(name);
  if (q.length < 2) return null;
  const candidates = await buildCandidates(q);
  const best = candidates[0];
  if (!best || best.score > 1) return null;
  return hydrateHit(best);
}

export async function fetchItemConfigBySlug(
  slug: string,
  source: ItemConfig['source']
): Promise<ItemConfig | null> {
  if (!slug.trim()) return null;
  if (source === 'srd-equipment') {
    const detail = await detailForType<DnDEquipmentDetail>('/equipment', slug);
    return detail ? normalizeEquipment(detail) : null;
  }
  if (source === 'srd-valuables') {
    const item = VALUABLE_ITEMS.find((v) => v.slug === slug);
    if (!item) return null;
    return {
      name: item.name,
      slug: item.slug,
      source: 'srd-valuables',
      category: item.category,
      cost: item.cost,
      description: item.description,
      attunement: false,
      equipable: false,
      consumable: false,
    };
  }
  const detail = await detailForType<DnDMagicItemDetail>('/magic-items', slug);
  return detail ? normalizeMagicItem(detail) : null;
}
