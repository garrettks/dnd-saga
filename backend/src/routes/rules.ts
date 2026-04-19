import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { query } from '../db/client';
import { createEmbeddingProvider } from '../services/embedding';

// Rules data proxied from dnd5eapi.co (REST /api/2014 + GraphQL /graphql/2014)
// with local caching. These endpoints do not touch the app database.

const router = Router();
const DND_API = 'https://www.dnd5eapi.co/api/2014';
const DND_GRAPHQL = 'https://www.dnd5eapi.co/graphql/2014';

// Simple in-process cache (TTL: 24h). In production, use ElastiCache.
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

async function cachedGraphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const key = `gql:${query}:${JSON.stringify(variables)}`;
  const now = Date.now();
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now) return cached.data as T;

  const res = await fetch(DND_GRAPHQL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) {
    const err = new Error(`Upstream GraphQL error: ${res.status}`);
    (err as NodeJS.ErrnoException).code = String(res.status);
    throw err;
  }
  const payload = (await res.json()) as { data?: T; errors?: Array<{ message: string }> };
  if (payload.errors && payload.errors.length > 0) {
    throw new Error(`GraphQL errors: ${payload.errors.map((e) => e.message).join('; ')}`);
  }
  if (!payload.data) throw new Error('GraphQL returned no data');
  cache.set(key, { data: payload.data, expiresAt: now + CACHE_TTL_MS });
  return payload.data;
}

interface GraphqlMonster {
  index: string;
  name: string;
  size: string | null;
  alignment: string | null;
  challenge_rating: number | null;
  type: string | null;
  hit_points: number | null;
  armor_class: Array<{ __typename?: string; value?: number | null }> | null;
  proficiencies:
    | Array<{
        value: number | null;
        proficiency: { index: string; name: string } | null;
      }>
    | null;
  senses:
    | {
        passive_perception?: number | null;
        darkvision?: string | null;
        blindsight?: string | null;
        truesight?: string | null;
        tremorsense?: string | null;
      }
    | null;
  languages: string | null;
  special_abilities: Array<{ name: string; desc: string | null }> | null;
  actions: Array<{ name: string; desc: string | null; attack_bonus?: number | null }> | null;
  legendary_actions: Array<{ name: string; desc: string | null }> | null;
  reactions: Array<{ name: string; desc: string | null }> | null;
  speed: {
    walk?: string | null;
    fly?: string | null;
    swim?: string | null;
    climb?: string | null;
    burrow?: string | null;
  } | null;
  damage_vulnerabilities: string[] | null;
  damage_resistances: string[] | null;
  damage_immunities: string[] | null;
}

const MONSTER_SEARCH_QUERY = /* GraphQL */ `
  query SearchMonsters($name: String, $limit: Int) {
    monsters(name: $name, limit: $limit, order: { by: NAME, direction: ASC }) {
      index
      name
      size
      alignment
      challenge_rating
      type
      hit_points
      armor_class {
        __typename
        ... on ArmorClassArmor { value }
        ... on ArmorClassCondition { value }
        ... on ArmorClassDex { value }
        ... on ArmorClassNatural { value }
        ... on ArmorClassSpell { value }
      }
      speed { walk fly swim climb burrow }
      proficiencies {
        value
        proficiency { index name }
      }
      senses {
        passive_perception
        darkvision
        blindsight
        truesight
        tremorsense
      }
      languages
      special_abilities { name desc }
      actions { name desc attack_bonus }
      legendary_actions { name desc }
      reactions { name desc }
      damage_vulnerabilities
      damage_resistances
      damage_immunities
    }
  }
`;

function formatSpeed(speed: GraphqlMonster['speed']): string | undefined {
  if (!speed || typeof speed !== 'object') return undefined;
  const entries = Object.entries(speed).filter(([, value]) => typeof value === 'string' && value);
  if (entries.length === 0) return undefined;
  return entries
    .map(([mode, value]) => (mode === 'walk' ? String(value) : `${mode} ${value}`))
    .join(', ');
}

function mapMonster(monster: GraphqlMonster) {
  const summaryParts: string[] = [];
  if (typeof monster.size === 'string' && typeof monster.type === 'string') {
    summaryParts.push(`${monster.size} ${monster.type}`);
  } else if (typeof monster.type === 'string') {
    summaryParts.push(monster.type);
  }
  if (typeof monster.alignment === 'string') {
    summaryParts.push(monster.alignment);
  }
  if (monster.challenge_rating !== null && monster.challenge_rating !== undefined) {
    summaryParts.push(`CR ${monster.challenge_rating}`);
  }

  const traitLine = Array.isArray(monster.special_abilities)
    ? monster.special_abilities
        .map((ability) => ability?.name)
        .filter((name): name is string => typeof name === 'string' && name.trim().length > 0)
        .slice(0, 3)
        .join(', ')
    : '';
  const actionLine = Array.isArray(monster.actions)
    ? monster.actions
        .map((action) => action?.name)
        .filter((name): name is string => typeof name === 'string' && name.trim().length > 0)
        .slice(0, 4)
        .join(', ')
    : '';
  const derivedDesc = [
    summaryParts.length > 0 ? summaryParts.join(' • ') : null,
    traitLine ? `Traits: ${traitLine}` : null,
    actionLine ? `Actions: ${actionLine}` : null,
  ].filter((value): value is string => Boolean(value));

  const stealthModifier = Array.isArray(monster.proficiencies)
    ? monster.proficiencies.find((p) => p?.proficiency?.index === 'skill-stealth')?.value ?? null
    : null;
  const perceptionDc = typeof stealthModifier === 'number' ? Math.max(1, 10 + stealthModifier) : null;
  const profile = {
    index: monster.index,
    name: monster.name,
    // GraphQL /monsters does not expose a top-level description field.
    // Build a lightweight summary so the profile has player-friendly context.
    desc: derivedDesc,
    size: monster.size,
    type: monster.type,
    alignment: monster.alignment,
    challenge_rating: monster.challenge_rating,
    hit_points: monster.hit_points,
    armor_class: Array.isArray(monster.armor_class)
      ? monster.armor_class
          .filter((a) => a && typeof a.value === 'number')
          .map((a) => ({ value: a.value as number }))
      : [],
    speed: monster.speed ?? null,
    proficiencies: monster.proficiencies ?? [],
    senses: monster.senses ?? null,
    languages: monster.languages ?? null,
    special_abilities: monster.special_abilities ?? [],
    actions: monster.actions ?? [],
    legendary_actions: monster.legendary_actions ?? [],
    reactions: monster.reactions ?? [],
    damage_vulnerabilities: Array.isArray(monster.damage_vulnerabilities)
      ? monster.damage_vulnerabilities
      : [],
    damage_resistances: Array.isArray(monster.damage_resistances) ? monster.damage_resistances : [],
    damage_immunities: Array.isArray(monster.damage_immunities) ? monster.damage_immunities : [],
  };
  return {
    name: monster.name,
    slug: monster.index,
    cr:
      monster.challenge_rating === undefined || monster.challenge_rating === null
        ? undefined
        : String(monster.challenge_rating),
    type: monster.type ?? undefined,
    hit_points: monster.hit_points ?? undefined,
    armor_class: Array.isArray(monster.armor_class)
      ? monster.armor_class
          .filter((a) => a && typeof a.value === 'number')
          .map((a) => ({ value: a.value as number }))
      : [],
    speed: formatSpeed(monster.speed),
    damage_resistances: Array.isArray(monster.damage_resistances) ? monster.damage_resistances : [],
    damage_immunities: Array.isArray(monster.damage_immunities) ? monster.damage_immunities : [],
    damage_vulnerabilities: Array.isArray(monster.damage_vulnerabilities)
      ? monster.damage_vulnerabilities
      : [],
    profile,
    perception_dc: perceptionDc,
  };
}

// POST /v1/rules/enrich
// Takes a free-form text blob (NPC description, location notes, scene prompt)
// and returns the top-k matches from srd_embeddings so the DM can quickly
// attach relevant rules / monsters / conditions without leaving the editor.
const EnrichSchema = z.object({
  text: z.string().min(3).max(4000),
  entityTypes: z.array(z.string()).optional(),
  k: z.number().int().min(1).max(10).optional(),
});

router.post('/enrich', requireAuth, async (req: Request, res: Response) => {
  const body = EnrichSchema.parse(req.body);
  const k = body.k ?? 5;

  const embedder = createEmbeddingProvider();
  const vec = await embedder.embed(body.text.trim());

  const filterTypes = body.entityTypes?.length ? body.entityTypes : null;

  const { rows } = await query<{
    slug: string;
    name: string;
    entityType: string;
    content: string;
    distance: number;
  }>(
    `SELECT slug, name, entity_type AS "entityType", content,
            (embedding <=> $1::vector) AS distance
       FROM srd_embeddings
      WHERE ($2::text[] IS NULL OR entity_type = ANY($2::text[]))
      ORDER BY embedding <=> $1::vector
      LIMIT $3`,
    [JSON.stringify(vec), filterTypes, k]
  );

  const matches = rows.map((r) => ({
    title: r.name,
    text: r.content.length > 400 ? `${r.content.slice(0, 400)}…` : r.content,
    source: `${r.entityType}:${r.slug}`,
    entityType: r.entityType,
    score: Math.max(0, 1 - (r.distance ?? 1)),
  }));

  res.json({ matches });
});

// GET /v1/rules/search?q=
router.get('/search', requireAuth, async (req: Request, res: Response) => {
  const q = String(req.query.q ?? '').trim();
  if (!q) return res.json({ results: [] });
  const data = await cachedFetch(`${DND_API}/spells?name=${encodeURIComponent(q)}`);
  res.json({ results: data });
});

// GET /v1/rules/search/monsters?q=
// Uses the dnd5eapi.co GraphQL endpoint which does substring match on `name`
// and returns full monster detail in a single round trip (no N+1 REST fetches).
router.get('/search/monsters', requireAuth, async (req: Request, res: Response) => {
  const q = String(req.query.q ?? '').trim();
  if (!q) return res.json({ results: [] });

  const data = await cachedGraphql<{ monsters: GraphqlMonster[] }>(MONSTER_SEARCH_QUERY, {
    name: q,
    limit: 25,
  });

  const results = Array.isArray(data.monsters) ? data.monsters.map(mapMonster) : [];
  res.json({ results });
});

// GET /v1/rules/spells
router.get('/spells', requireAuth, async (req: Request, res: Response) => {
  const params = new URLSearchParams();
  if (req.query.level) params.set('level', String(req.query.level));
  if (req.query.class) params.set('classes', String(req.query.class));
  if (req.query.school) params.set('school', String(req.query.school));
  const data = await cachedFetch(`${DND_API}/spells?${params}`);
  res.json(data);
});

// GET /v1/rules/spells/:slug
router.get('/spells/:slug', requireAuth, async (req: Request, res: Response) => {
  const data = await cachedFetch(`${DND_API}/spells/${req.params.slug}`);
  res.json(data);
});

// GET /v1/rules/classes
router.get('/classes', requireAuth, async (_req, res: Response) => {
  const data = await cachedFetch(`${DND_API}/classes`);
  res.json(data);
});

// GET /v1/rules/classes/:slug
router.get('/classes/:slug', requireAuth, async (req: Request, res: Response) => {
  const data = await cachedFetch(`${DND_API}/classes/${req.params.slug}`);
  res.json(data);
});

// GET /v1/rules/conditions
router.get('/conditions', requireAuth, async (_req, res: Response) => {
  const data = await cachedFetch(`${DND_API}/conditions`);
  res.json(data);
});

// GET /v1/rules/conditions/:slug
router.get('/conditions/:slug', requireAuth, async (req: Request, res: Response) => {
  const data = await cachedFetch(`${DND_API}/conditions/${req.params.slug}`);
  res.json(data);
});

// GET /v1/rules/equipment
router.get('/equipment', requireAuth, async (_req, res: Response) => {
  const data = await cachedFetch(`${DND_API}/equipment`);
  res.json(data);
});

// GET /v1/rules/equipment/:slug
router.get('/equipment/:slug', requireAuth, async (req: Request, res: Response) => {
  const data = await cachedFetch(`${DND_API}/equipment/${req.params.slug}`);
  res.json(data);
});

// ---------------------------------------------------------------------------
// Item search (used by the personal-inventory add flow)
// ---------------------------------------------------------------------------
//
// We aggregate two SRD lists from dnd5eapi.co — /equipment and /magic-items —
// filter by name substring, then hydrate the top matches into a normalized
// "ItemConfig" payload the inventory add sheet can consume directly.
//
// The returned shape intentionally collapses fields the player needs to drive
// gameplay (type, rarity, attunement, equipable/consumable hints, weapon/armor
// blocks). Anything not present in the SRD payload is left undefined so the
// UI can fall through to the manual fields.

interface DnDListItem { index: string; name: string; url: string }
interface DnDListResponse { results: DnDListItem[] }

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
  contents?: Array<{ item?: { name?: string }; quantity?: number }> | null;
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

const ITEM_SEARCH_LIMIT = 12;
const DESCRIPTION_CHAR_LIMIT = 600;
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
      (line) => typeof line === 'string' && /once consumed|when you drink|disappears after|destroyed when/i.test(line)
    );
  }
  return false;
}

function formatCost(cost: DnDEquipmentDetail['cost']): string | undefined {
  if (!cost || typeof cost.quantity !== 'number' || !cost.unit) return undefined;
  return `${cost.quantity} ${cost.unit}`;
}

function normalizeEquipment(item: DnDEquipmentDetail): ItemConfig {
  const category = item.equipment_category?.name?.trim()
    ?? item.gear_category?.name?.trim()
    ?? 'Adventuring Gear';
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
    // Magic items can usually be worn/wielded; leave equipable true unless we
    // know otherwise (the player can untoggle in the manual fields).
    equipable: !consumable,
  };
}

// Normalizes "long sword" -> "long sword", strips punctuation. Keeps it
// tolerant of misspellings via simple substring contains; we're not trying
// to compete with semantic search here.
function normalizeQuery(q: string): string {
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
    console.warn(`[rules.items] list fetch failed for ${path}:`, err);
    return [];
  }
}

async function detailForType<T>(path: string, slug: string): Promise<T | null> {
  try {
    return (await cachedFetch(`${DND_API}${path}/${slug}`)) as T;
  } catch (err) {
    console.warn(`[rules.items] detail fetch failed for ${path}/${slug}:`, err);
    return null;
  }
}

// GET /v1/rules/items/search?q=&limit=
router.get('/items/search', requireAuth, async (req: Request, res: Response) => {
  const raw = String(req.query.q ?? '');
  const q = normalizeQuery(raw);
  const requestedLimit = Number(req.query.limit ?? ITEM_SEARCH_LIMIT);
  const limit = Number.isFinite(requestedLimit)
    ? Math.max(1, Math.min(25, Math.floor(requestedLimit)))
    : ITEM_SEARCH_LIMIT;

  if (q.length < 2) return res.json({ results: [] });

  const [equipmentList, magicList] = await Promise.all([
    listForType('/equipment'),
    listForType('/magic-items'),
  ]);

  type Hit = {
    source: 'srd-equipment' | 'srd-magic-item' | 'srd-valuables';
    slug: string;
    name: string;
    score: number;
  };
  const score = (name: string): number => {
    const n = normalizeItemName(name);
    if (n === q) return 0;
    if (n.startsWith(q)) return 1;
    if (n.includes(q)) return 2;
    return -1;
  };

  const candidates: Hit[] = [];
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
      ? item.aliases
          .map((alias) => score(alias))
          .filter((s) => s >= 0)
          .sort((a, b) => a - b)[0]
      : undefined;
    const s = score(item.name);
    const best = typeof aliasScore === 'number' ? (s >= 0 ? Math.min(s, aliasScore) : aliasScore) : s;
    if (best >= 0) candidates.push({ source: 'srd-valuables', slug: item.slug, name: item.name, score: best });
  }

  candidates.sort((a, b) => a.score - b.score || a.name.localeCompare(b.name));
  const top = candidates.slice(0, limit);

  const results = await Promise.all(
    top.map(async (hit): Promise<ItemConfig | null> => {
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
    })
  );

  res.json({ results: results.filter((r): r is ItemConfig => r !== null) });
});

// GET /v1/rules/feats
router.get('/feats', requireAuth, async (_req, res: Response) => {
  const data = await cachedFetch(`${DND_API}/feats`);
  res.json(data);
});

// GET /v1/rules/feats/:slug
router.get('/feats/:slug', requireAuth, async (req: Request, res: Response) => {
  const data = await cachedFetch(`${DND_API}/feats/${req.params.slug}`);
  res.json(data);
});

// POST /v1/rules/assistant was removed — the unified Assistant endpoint at
// POST /v1/campaigns/:campaignId/characters/:characterId/advisor now handles
// both rules/mechanics questions (via SRD embeddings) and campaign questions
// in a single streaming chat.

export default router;
