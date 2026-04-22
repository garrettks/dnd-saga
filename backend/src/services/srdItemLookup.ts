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
    return hit;
  } catch (err) {
    console.warn('[srdItemLookup] lookup failed:', err);
    return null;
  }
}
