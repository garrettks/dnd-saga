/**
 * Backfill the per-hit combat_events ledger from the campaign timeline for
 * encounters that predate live recording, then recompute the stored
 * end-of-combat summary for ended encounters.
 *
 * Sources (timeline events tagged with the encounter):
 *   - `attack` with a damage value → damage_dealt (attacker → target);
 *     the first hit that leaves an enemy at 0 HP also records a kill
 *   - `spell_cast` outcomes with damage / healed → damage_dealt / healing
 *
 * Not recoverable (never written to the timeline): sheet attacks
 * (/attacks/from-sheet), item and feature heals, manual DM HP edits.
 *
 * Per encounter, only timeline events older than the first live-recorded
 * ledger row are imported, so encounters that straddle the deploy are not
 * double counted. Re-running is safe: imported rows carry their timeline id.
 *
 * Usage:
 *   npx tsx scripts/backfill-encounter-stats.ts --dry-run
 *   npx tsx scripts/backfill-encounter-stats.ts [--encounter <encounterId>]
 */
import 'dotenv/config';
import { Pool } from 'pg';
import { computeEncounterStats, saveEncounterStatsSummary } from '../src/services/combatStats';

const db = new Pool({ connectionString: process.env.DATABASE_URL });
const dryRun = process.argv.includes('--dry-run');
const encIdx = process.argv.indexOf('--encounter');
const encounterFilter = encIdx >= 0 ? process.argv[encIdx + 1] : null;

interface TimelineRow {
  id: string;
  eventType: string;
  actorCombatantId: string | null;
  data: Record<string, unknown>;
}

type LedgerRow = [
  eventType: 'damage_dealt' | 'healing' | 'kill',
  sourceId: string | null,
  targetId: string,
  value: number,
  damageType: string | null,
  metadata: Record<string, unknown>,
];

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

async function main(): Promise<void> {
  const { rows: encounters } = await db.query<{
    id: string; name: string | null; status: string; currentRound: number;
  }>(
    `SELECT id, name, status, current_round AS "currentRound"
       FROM encounters
      ${encounterFilter ? 'WHERE id = $1' : ''}
      ORDER BY started_at`,
    encounterFilter ? [encounterFilter] : [],
  );

  for (const enc of encounters) {
    const client = await db.connect();
    try {
      await client.query('BEGIN');

      const { rows: combatants } = await client.query<{ id: string; type: string; name: string }>(
        `SELECT id, type, name FROM encounter_combatants WHERE encounter_id = $1`,
        [enc.id],
      );
      const byId = new Map(combatants.map((c) => [c.id, c]));
      // Combatants removed mid-battle are gone; FK would reject them.
      const known = (id: string | null) => (id && byId.has(id) ? id : null);

      const { rows: [cut] } = await client.query<{ cutoff: Date | null }>(
        `SELECT MIN(created_at) AS cutoff FROM combat_events
          WHERE encounter_id = $1
            AND event_type IN ('damage_dealt', 'healing', 'kill')
            AND COALESCE(metadata->>'origin', '') <> 'backfill'`,
        [enc.id],
      );
      const { rows: done } = await client.query<{ tid: string }>(
        `SELECT DISTINCT metadata->>'timelineEventId' AS tid FROM combat_events
          WHERE encounter_id = $1 AND metadata->>'origin' = 'backfill'`,
        [enc.id],
      );
      const alreadyImported = new Set(done.map((d) => d.tid));

      const { rows: timeline } = await client.query<TimelineRow>(
        `SELECT id, event_type AS "eventType", actor_combatant_id AS "actorCombatantId",
                event_data AS data
           FROM campaign_timeline_events
          WHERE event_data->>'encounterId' = $1
            AND event_type IN ('attack', 'spell_cast')
            AND ($2::timestamptz IS NULL OR occurred_at < $2::timestamptz)
          ORDER BY occurred_at, created_at`,
        [enc.id, cut?.cutoff ?? null],
      );

      const rows: LedgerRow[] = [];
      const killed = new Set<string>();
      for (const ev of timeline) {
        if (alreadyImported.has(ev.id)) continue;
        const meta = { origin: 'backfill', timelineEventId: ev.id };

        if (ev.eventType === 'attack') {
          const damage = num(ev.data.damage);
          const targetId = known(str(ev.data.targetId));
          if (!damage || damage <= 0 || !targetId || ev.data.hit === false) continue;
          const sourceId = known(str(ev.data.attackerId) ?? ev.actorCombatantId);
          const hpAfter = num(ev.data.hpAfter);
          rows.push(['damage_dealt', sourceId, targetId, damage, str(ev.data.damageType),
            { ...meta, hpAfter, ...(ev.data.critical ? { critical: true } : {}) }]);
          if (hpAfter === 0 && byId.get(targetId)?.type === 'enemy' && !killed.has(targetId)) {
            killed.add(targetId);
            rows.push(['kill', sourceId, targetId, 1, null, meta]);
          }
        } else if (ev.eventType === 'spell_cast') {
          const sourceId = known(ev.actorCombatantId);
          const outcomes = Array.isArray(ev.data.outcomes) ? ev.data.outcomes as Array<Record<string, unknown>> : [];
          for (const o of outcomes) {
            const targetId = known(str(o.targetId));
            if (!targetId) continue;
            const damage = num(o.damage);
            const healed = num(o.healed);
            if (damage && damage > 0) rows.push(['damage_dealt', sourceId, targetId, damage, null, meta]);
            if (healed && healed > 0) rows.push(['healing', sourceId, targetId, healed, null, meta]);
          }
        }
      }

      for (const [eventType, sourceId, targetId, value, damageType, metadata] of rows) {
        await client.query(
          `INSERT INTO combat_events
             (encounter_id, event_type, source_combatant_id, target_combatant_id, value, damage_type, source, metadata)
           VALUES ($1, $2, $3, $4, $5, $6, 'manual', $7::jsonb)`,
          [enc.id, eventType, sourceId, targetId, value, damageType, JSON.stringify(metadata)],
        );
      }

      let line = `${enc.status.padEnd(6)} ${enc.id} ${(enc.name ?? '').slice(0, 28).padEnd(28)} +${rows.length} ledger rows`;
      if (enc.status === 'ended') {
        const summary = await computeEncounterStats(client, enc.id, enc.currentRound);
        await saveEncounterStatsSummary(client, enc.id, summary, { markShared: false });
        const party = summary.party
          .filter((p) => p.damageDealt || p.damageTaken || p.healingDone || p.kills)
          .map((p) => `${p.characterName.trim()} ${p.damageDealt}/${p.damageTaken}${p.kills ? ` k${p.kills}` : ''}`)
          .join(', ');
        line += ` | dealt ${summary.totalDamageDealt} taken ${summary.totalDamageTaken}${party ? ` | ${party}` : ''}`;
      }
      console.log(line);

      await client.query(dryRun ? 'ROLLBACK' : 'COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      console.error(`Failed for encounter ${enc.id}:`, err);
    } finally {
      client.release();
    }
  }
  if (dryRun) console.log('\n(dry run: nothing written)');
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => db.end());
