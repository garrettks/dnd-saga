/**
 * Fetches all SRD spells from dnd5eapi.co/api/2014 and upserts the raw JSON
 * into the srd_spells table. Safe to re-run — uses ON CONFLICT DO UPDATE.
 *
 * Usage:
 *   npx dotenv -e .env -- npx ts-node --esm scripts/seed-spells.ts
 */

import 'dotenv/config';
import { Pool } from 'pg';

const DND_API = 'https://www.dnd5eapi.co/api/2014';

const db = new Pool({ connectionString: process.env.DATABASE_URL });

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.json() as Promise<T>;
}

async function main() {
  console.log('Fetching spell list...');
  const list = await fetchJson<{ results: Array<{ index: string; name: string; url: string }> }>(
    `${DND_API}/spells`
  );
  console.log(`Found ${list.results.length} spells`);

  let ok = 0;
  let fail = 0;

  for (const item of list.results) {
    try {
      const detail = await fetchJson<Record<string, unknown>>(
        `https://www.dnd5eapi.co${item.url}`
      );

      const level         = typeof detail.level === 'number' ? detail.level : 0;
      const castingTime   = typeof detail.casting_time === 'string' ? detail.casting_time : null;
      const concentration = detail.concentration === true;
      const ritual        = detail.ritual === true;
      const school        = (detail.school as Record<string, unknown> | null)?.index as string | null ?? null;

      await db.query(
        `INSERT INTO srd_spells (index, name, level, casting_time, concentration, ritual, school, data)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
         ON CONFLICT (index) DO UPDATE
           SET name          = EXCLUDED.name,
               level         = EXCLUDED.level,
               casting_time  = EXCLUDED.casting_time,
               concentration = EXCLUDED.concentration,
               ritual        = EXCLUDED.ritual,
               school        = EXCLUDED.school,
               data          = EXCLUDED.data,
               fetched_at    = NOW()`,
        [item.index, item.name, level, castingTime, concentration, ritual, school, JSON.stringify(detail)]
      );

      ok++;
      if (ok % 20 === 0) process.stdout.write(`  ${ok}/${list.results.length}\r`);
    } catch (err) {
      console.error(`\nERROR ${item.index}:`, err instanceof Error ? err.message : err);
      fail++;
    }
  }

  console.log(`\nDone: ${ok} seeded, ${fail} failed`);
  await db.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
