/**
 * One-time SRD seed script.
 * Fetches all entity types from dnd5eapi.co/api/2024, generates embeddings,
 * and upserts into srd_embeddings. Safe to re-run.
 *
 * Usage:
 *   npx ts-node --esm scripts/seed-srd.ts
 *   # or with env file:
 *   npx dotenv -e .env -- ts-node scripts/seed-srd.ts
 */

import 'dotenv/config';
import { Pool } from 'pg';
import { createEmbeddingProvider } from '../src/services/embedding';

const DND_API = 'https://www.dnd5eapi.co/api/2014';

const ENTITY_TYPES: Array<{ path: string; type: string }> = [
  { path: '/spells',            type: 'spell' },
  { path: '/conditions',        type: 'condition' },
  { path: '/feats',             type: 'feat' },
  { path: '/equipment',         type: 'equipment' },
  { path: '/magic-items',       type: 'magic-item' },
  { path: '/classes',           type: 'class' },
  { path: '/subclasses',        type: 'subclass' },
  { path: '/races',             type: 'race' },
  { path: '/subraces',          type: 'subrace' },
  { path: '/backgrounds',       type: 'background' },
  { path: '/monsters',          type: 'monster' },
  { path: '/features',          type: 'feature' },
  { path: '/traits',            type: 'trait' },
  { path: '/skills',            type: 'skill' },
  { path: '/rules',             type: 'rule' },
  { path: '/rule-sections',     type: 'rule-section' },
  { path: '/weapon-properties', type: 'weapon-property' },
  { path: '/damage-types',      type: 'damage-type' },
  { path: '/languages',         type: 'language' },
];

const db = new Pool({ connectionString: process.env.DATABASE_URL });
const embedder = createEmbeddingProvider();

interface ApiListItem {
  index: string;
  name: string;
  url: string;
}

interface ApiDetail {
  index: string;
  name: string;
  [key: string]: unknown;
}

// mxbai-embed-large has a 512-token context window. BERT-based tokenizers split
// dice notation, numbers, and punctuation aggressively, so ~800 chars is a safe limit.
const MAX_CONTENT_CHARS = 800;

function buildContent(type: string, detail: ApiDetail): string {
  // Flatten the detail object into a readable string for embedding
  const lines: string[] = [`${type.toUpperCase()}: ${detail.name}`];

  for (const [key, value] of Object.entries(detail)) {
    if (key === 'index' || key === 'name' || key === 'url') continue;
    if (value === null || value === undefined) continue;
    if (typeof value === 'object') {
      lines.push(`${key}: ${JSON.stringify(value)}`);
    } else {
      lines.push(`${key}: ${value}`);
    }
  }

  const content = lines.join('\n');
  return content.length > MAX_CONTENT_CHARS ? content.slice(0, MAX_CONTENT_CHARS) : content;
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return res.json() as Promise<T>;
}

async function seedEntityType(path: string, type: string): Promise<void> {
  console.log(`\nFetching ${type} list...`);
  const list = await fetchJson<{ results: ApiListItem[] }>(`${DND_API}${path}`);
  console.log(`  Found ${list.results.length} ${type}s`);

  let done = 0;
  for (const item of list.results) {
    try {
      const detail = await fetchJson<ApiDetail>(`https://www.dnd5eapi.co${item.url}`);
      const content = buildContent(type, detail);
      const embedding = await embedder.embed(content);

      await db.query(
        `INSERT INTO srd_embeddings (entity_type, slug, name, content, embedding)
         VALUES ($1, $2, $3, $4, $5::vector)
         ON CONFLICT (entity_type, slug) DO UPDATE
           SET name = EXCLUDED.name,
               content = EXCLUDED.content,
               embedding = EXCLUDED.embedding`,
        [type, item.index, item.name, content, JSON.stringify(embedding)]
      );

      done++;
      if (done % 10 === 0) process.stdout.write(`  ${done}/${list.results.length}\r`);
    } catch (err) {
      console.error(`  ERROR on ${item.index}:`, err instanceof Error ? err.message : err);
    }
  }

  console.log(`  Done: ${done}/${list.results.length} ${type}s seeded`);
}

async function main() {
  console.log('SRD seed starting...');
  console.log(`Embedding provider: ${process.env.EMBEDDING_PROVIDER ?? 'bedrock (default)'}`);
  console.log(`Database: ${process.env.DATABASE_URL?.replace(/:[^:@]+@/, ':****@')}\n`);

  try {
    for (const { path, type } of ENTITY_TYPES) {
      await seedEntityType(path, type);
    }
    console.log('\nSeed complete.');
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
