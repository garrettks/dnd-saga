// Per-campaign vector embeddings.
//
// - upsertCampaignEmbedding  — called from write paths (scribe submit, NPC save, etc.)
// - deleteCampaignEmbedding  — called from delete paths
// - searchCampaignEmbeddings — called by buildCampaignContext when a question is supplied
//
// All embeddings use the same provider/dimensions as srd_embeddings so we
// share OLLAMA_BASE_URL / EMBEDDING_MODEL / EMBEDDING_DIMENSIONS config.
//
// Writes run through `scheduleUpsertEmbedding`, which fires off the
// embedding+DB work on `setImmediate` and swallows errors (with logging) so
// an Ollama hiccup never breaks the user-facing request that triggered the
// save.

import { query } from '../db/client';
import { createEmbeddingProvider } from './embedding';

export type CampaignEmbeddingSource =
  | 'timeline_event'       // structured timeline entry (replaces scribe / dm_scribe)
  | 'npc'                  // public NPC fields (description + notes)
  | 'npc_dm'               // NPC dm_notes only (DM-only)
  | 'location'             // public location fields
  | 'location_dm'          // location dm_notes only (DM-only)
  | 'quest'                // quests have no DM-private field
  | 'faction'
  | 'character'            // public PC identity (name, race, class, level)
  | 'character_sheet'      // full PC sheet (spells, inventory) — DM-visible
  | 'character_trait'      // one chunk per class/subclass/racial/feat/background feature
  | 'session_summary';

export type CampaignEmbeddingVisibility = 'player' | 'dm';

export interface CampaignEmbeddingInput {
  campaignId: string;
  sourceType: CampaignEmbeddingSource;
  sourceId: string;
  visibility: CampaignEmbeddingVisibility;
  label: string;
  content: string;
}

export interface CampaignEmbeddingHit {
  sourceType: CampaignEmbeddingSource;
  sourceId: string;
  visibility: CampaignEmbeddingVisibility;
  label: string;
  content: string;
  distance: number;
}

// Rough cap for a single chunk of content. mxbai-embed-large has a 512-token
// window; BERT tokenizers split aggressively, so ~1600 characters is a safe
// fit while still preserving useful narrative detail.
const MAX_CONTENT_CHARS = 1600;

function truncate(text: string): string {
  if (text.length <= MAX_CONTENT_CHARS) return text;
  return text.slice(0, MAX_CONTENT_CHARS);
}

function toVectorLiteral(vec: number[]): string {
  return JSON.stringify(vec);
}

export async function upsertCampaignEmbedding(input: CampaignEmbeddingInput): Promise<void> {
  const content = truncate(input.content.trim());
  if (!content) {
    await deleteCampaignEmbedding(input.sourceType, input.sourceId);
    return;
  }

  const embedder = createEmbeddingProvider();
  const embedding = await embedder.embed(content);

  await query(
    `INSERT INTO campaign_embeddings
       (campaign_id, source_type, source_id, visibility, label, content, embedding)
     VALUES ($1, $2, $3, $4, $5, $6, $7::vector)
     ON CONFLICT (source_type, source_id) DO UPDATE
       SET campaign_id = EXCLUDED.campaign_id,
           visibility  = EXCLUDED.visibility,
           label       = EXCLUDED.label,
           content     = EXCLUDED.content,
           embedding   = EXCLUDED.embedding,
           updated_at  = NOW()`,
    [
      input.campaignId,
      input.sourceType,
      input.sourceId,
      input.visibility,
      input.label,
      content,
      toVectorLiteral(embedding),
    ]
  );
}

export async function deleteCampaignEmbedding(
  sourceType: CampaignEmbeddingSource,
  sourceId: string
): Promise<void> {
  await query(
    `DELETE FROM campaign_embeddings
      WHERE source_type = $1 AND source_id = $2`,
    [sourceType, sourceId]
  );
}

// Prefix delete — used to sweep stale `character_trait` chunks when a
// character is resynced (traits can change: new levels, swapped feats,
// retrained subclass). Callers pass a prefix like `${characterId}:` and
// we strip anything under that source_type that starts with it.
export async function deleteCampaignEmbeddingsByPrefix(
  sourceType: CampaignEmbeddingSource,
  prefix: string
): Promise<void> {
  await query(
    `DELETE FROM campaign_embeddings
      WHERE source_type = $1 AND source_id LIKE $2`,
    [sourceType, `${prefix}%`]
  );
}

export function scheduleDeleteEmbeddingsByPrefix(
  sourceType: CampaignEmbeddingSource,
  prefix: string
): void {
  setImmediate(() => {
    deleteCampaignEmbeddingsByPrefix(sourceType, prefix).catch((err) => {
      console.error(
        `campaign embedding prefix delete failed (${sourceType}/${prefix}):`,
        err
      );
    });
  });
}

export function scheduleUpsertEmbedding(input: CampaignEmbeddingInput): void {
  setImmediate(() => {
    upsertCampaignEmbedding(input).catch((err) => {
      console.error(
        `campaign embedding upsert failed (${input.sourceType}/${input.sourceId}):`,
        err
      );
    });
  });
}

export function scheduleDeleteEmbedding(
  sourceType: CampaignEmbeddingSource,
  sourceId: string
): void {
  setImmediate(() => {
    deleteCampaignEmbedding(sourceType, sourceId).catch((err) => {
      console.error(
        `campaign embedding delete failed (${sourceType}/${sourceId}):`,
        err
      );
    });
  });
}

export interface SearchOptions {
  campaignId: string;
  question: string;
  includeDm: boolean;
  limit?: number;
  // Callers that already embedded the question (e.g. to share the vector
  // with another search on the same request) can pass it here and avoid
  // a second round-trip to the embedding provider.
  queryVector?: number[];
}

export async function searchCampaignEmbeddings({
  campaignId,
  question,
  includeDm,
  limit = 12,
  queryVector,
}: SearchOptions): Promise<CampaignEmbeddingHit[]> {
  const text = question.trim();
  if (!text && !queryVector) return [];

  const queryVec = queryVector ?? (await createEmbeddingProvider().embed(text));

  const visibilityFilter = includeDm ? "visibility IN ('player', 'dm')" : "visibility = 'player'";

  const { rows } = await query<CampaignEmbeddingHit>(
    `SELECT source_type   AS "sourceType",
            source_id     AS "sourceId",
            visibility,
            label,
            content,
            (embedding <=> $1::vector) AS "distance"
       FROM campaign_embeddings
      WHERE campaign_id = $2
        AND ${visibilityFilter}
      ORDER BY embedding <=> $1::vector
      LIMIT $3`,
    [toVectorLiteral(queryVec), campaignId, limit]
  );

  return rows;
}
