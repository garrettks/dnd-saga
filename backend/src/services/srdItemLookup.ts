/**
 * Semantic lookup against `srd_embeddings` for equipment / magic items.
 * Shared by character assistant actions and world `award_item` applies.
 */
import { query } from '../db/client';
import { createEmbeddingProvider } from './embedding';

export interface SrdItemHit {
  slug: string;
  name: string;
  entity_type: string;
  content: string;
  distance: number;
}

/** Cosine distance threshold: above this, treat as custom / no match. */
const MAX_DISTANCE = 0.4;

/** Tiny / filler tokens ignored when checking name overlap. */
const STOP_TOKENS = new Set([
  'a', 'an', 'the', 'of', 'and', 'or', 'to', 'for', 'with', 'in', 'on',
]);

/**
 * Embedding nearest-neighbor alone is too loose for homebrew names
 * ("Iron Maiden's circlet" → "Talisman of Ultimate Evil"). Require that a
 * meaningful share of the query's significant tokens also appear in the hit.
 */
export function namesHaveSignificantOverlap(query: string, candidate: string): boolean {
  const tokens = (s: string): string[] =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !STOP_TOKENS.has(t));

  const qTokens = tokens(query);
  const cSet = new Set(tokens(candidate));
  if (qTokens.length === 0 || cSet.size === 0) return false;

  const overlap = qTokens.filter((t) => cSet.has(t)).length;
  // Short names (1–2 tokens): every significant token must appear.
  // Longer names: require at least half.
  const needed = qTokens.length <= 2 ? qTokens.length : Math.ceil(qTokens.length / 2);
  return overlap >= needed;
}

export async function findSrdItem(name: string): Promise<SrdItemHit | null> {
  const trimmed = name.trim();
  if (!trimmed) return null;

  try {
    const embedder = createEmbeddingProvider();
    const vec = await embedder.embed(trimmed);
    const { rows } = await query<SrdItemHit>(
      `SELECT slug, name, entity_type, content, embedding <=> $1::vector AS distance
         FROM srd_embeddings
        WHERE entity_type IN ('equipment', 'magic-item')
        ORDER BY embedding <=> $1::vector
        LIMIT 1`,
      [JSON.stringify(vec)]
    );
    const hit = rows[0];
    if (!hit) return null;
    if (typeof hit.distance === 'number' && hit.distance > MAX_DISTANCE) return null;
    if (!namesHaveSignificantOverlap(trimmed, hit.name)) return null;
    return hit;
  } catch (err) {
    console.warn('[srdItemLookup] lookup failed:', err);
    return null;
  }
}
