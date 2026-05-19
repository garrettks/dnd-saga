import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { query } from '../db/client';
import { createEmbeddingProvider } from '../services/embedding';
import { searchItemConfigs } from '../services/dndItemCatalogSearch';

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

// v1 uses "yes"/"no" strings for ritual/concentration and "1st-level" strings for level.
const LEVEL_MAP: Record<string, number> = {
  cantrip: 0, '1st-level': 1, '2nd-level': 2, '3rd-level': 3,
  '4th-level': 4, '5th-level': 5, '6th-level': 6, '7th-level': 7,
  '8th-level': 8, '9th-level': 9,
};

function normalizeOpen5eSpell(o: Record<string, unknown>): Record<string, unknown> {
  const components = typeof o.components === 'string'
    ? (o.components as string).split(/,\s*/).filter(Boolean)
    : [];
  const schoolStr = typeof o.school === 'string' ? o.school : '';
  const schoolName = schoolStr ? schoolStr.charAt(0).toUpperCase() + schoolStr.slice(1) : null;
  const toBool = (v: unknown) => v === true || v === 'yes';
  const levelStr = typeof o.level === 'string' ? o.level.toLowerCase() : '';
  return {
    name: o.name ?? null,
    desc: o.desc ? [o.desc] : [],
    higher_level: o.higher_level ? [o.higher_level] : [],
    range: o.range ?? null,
    components,
    material: o.material ?? null,
    ritual: toBool(o.ritual),
    duration: o.duration ?? null,
    concentration: toBool(o.concentration),
    casting_time: o.casting_time ?? null,
    level: LEVEL_MAP[levelStr] ?? 0,
    school: schoolName ? { name: schoolName } : null,
  };
}

// Searches Open5e v1 by converting the slug to a search term, then finds the exact name match.
// v2 uses compound keys (e.g. srd-2024_chromatic-orb) so direct slug lookup doesn't work there.
async function fetchOpen5eSpell(slug: string): Promise<Record<string, unknown> | null> {
  const searchTerm = slug.replace(/-/g, ' ');
  try {
    const data = await cachedFetch(
      `https://api.open5e.com/v1/spells/?search=${encodeURIComponent(searchTerm)}&format=json`
    ) as { results?: Array<Record<string, unknown>> };

    // Slugify each result name and compare against our slug (and possessive-collapsed variant)
    const collapsed = slug.replace(/-([a-z])(?=-)/g, '$1');
    const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return (data.results ?? []).find((s) => {
      const nameSlug = slugify(typeof s.name === 'string' ? s.name : '');
      return nameSlug === slug || nameSlug === collapsed;
    }) ?? null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== '404') throw err;
    return null;
  }
}

// GET /v1/rules/spells/:slug
// Tries dnd5eapi.co (SRD only) first; falls back to Open5e v2 (PHB, Xanathar's, Tasha's, etc.)
// and normalises the Open5e shape to match the dnd5eapi schema the frontend expects.
router.get('/spells/:slug', requireAuth, async (req: Request, res: Response) => {
  const slug = req.params.slug;

  // Primary: dnd5eapi.co (SRD)
  try {
    const data = await cachedFetch(`${DND_API}/spells/${slug}`);
    res.json(data);
    return;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== '404') throw err;
  }

  // Fallback: Open5e v2 (broader sourcebook coverage), tries both slug formats
  const open5e = await fetchOpen5eSpell(slug);
  if (open5e) {
    res.json(normalizeOpen5eSpell(open5e));
    return;
  }

  res.status(404).json({ error: `Spell "${slug}" not found in SRD or supplemental sources.` });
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
// Implemented in `dndItemCatalogSearch` so narrate `award_item` resolution
// stays in sync with the same scoring + hydration logic.

const ITEM_SEARCH_LIMIT = 12;

// GET /v1/rules/items/search?q=&limit=
router.get('/items/search', requireAuth, async (req: Request, res: Response) => {
  const raw = String(req.query.q ?? '');
  const requestedLimit = Number(req.query.limit ?? ITEM_SEARCH_LIMIT);
  const limit = Number.isFinite(requestedLimit)
    ? Math.max(1, Math.min(25, Math.floor(requestedLimit)))
    : ITEM_SEARCH_LIMIT;

  const results = await searchItemConfigs(raw, limit);
  res.json({ results });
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
