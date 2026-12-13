import type { PoolClient } from 'pg';
import { query } from '../db/client';

// Per-hit combat ledger backed by `combat_events`. Every code path that changes
// a combatant's HP during an encounter records a row here so the end-of-combat
// summary can attribute damage dealt / taken, healing and kills to the right
// combatant (HP deltas alone can't tell who hit whom).

type Runner = { query: (text: string, params?: unknown[]) => Promise<unknown> };

export type HpChangeOrigin =
  | 'attack'
  | 'sheet_attack'
  | 'spell'
  | 'item'
  | 'feature'
  | 'manual_hp'
  | 'custom_action'
  | 'backfill';

export interface DamageEvent {
  encounterId: string;
  sourceCombatantId: string | null;
  targetCombatantId: string;
  targetType: string;
  /** Damage after resistances/vulnerabilities, including any absorbed by temp HP. */
  amount: number;
  damageType?: string | null;
  origin: HpChangeOrigin;
  hpBefore: number | null;
  hpAfter: number;
  critical?: boolean;
}

export interface HealingEvent {
  encounterId: string;
  sourceCombatantId: string | null;
  targetCombatantId: string;
  /** HP actually restored (capped at max HP). */
  amount: number;
  origin: HpChangeOrigin;
  hpBefore: number | null;
  hpAfter: number;
}

const INSERT_SQL =
  `INSERT INTO combat_events
     (encounter_id, event_type, source_combatant_id, target_combatant_id, value, damage_type, source, metadata)
   VALUES ($1, $2, $3, $4, $5, $6, 'manual', $7::jsonb)`;

/**
 * Run inserts on the caller's transaction when one is given (errors propagate
 * so the transaction rolls back as a unit). Without a client, HP has usually
 * already been persisted, so a ledger failure is logged rather than surfaced:
 * failing the request would invite a retry that double-applies damage.
 */
async function runInserts(client: Runner | undefined, rows: unknown[][]) {
  if (rows.length === 0) return;
  if (client) {
    for (const params of rows) await client.query(INSERT_SQL, params);
    return;
  }
  try {
    for (const params of rows) await query(INSERT_SQL, params);
  } catch (err) {
    console.error('[combatStats] failed to record combat event:', err);
  }
}

/** Records a damage hit, plus a kill when it drops an enemy from >0 to 0 HP. */
export async function recordDamage(e: DamageEvent, client?: Runner | PoolClient) {
  if (e.amount <= 0) return;
  const rows: unknown[][] = [[
    e.encounterId, 'damage_dealt', e.sourceCombatantId, e.targetCombatantId, e.amount,
    e.damageType ? e.damageType.toLowerCase() : null,
    JSON.stringify({
      origin: e.origin,
      hpBefore: e.hpBefore,
      hpAfter: e.hpAfter,
      ...(e.critical ? { critical: true } : {}),
    }),
  ]];
  const killed = e.targetType === 'enemy' && (e.hpBefore ?? 0) > 0 && e.hpAfter === 0;
  if (killed) {
    rows.push([
      e.encounterId, 'kill', e.sourceCombatantId, e.targetCombatantId, 1, null,
      JSON.stringify({ origin: e.origin }),
    ]);
  }
  await runInserts(client as Runner | undefined, rows);
}

export async function recordHealing(e: HealingEvent, client?: Runner | PoolClient) {
  if (e.amount <= 0) return;
  await runInserts(client as Runner | undefined, [[
    e.encounterId, 'healing', e.sourceCombatantId, e.targetCombatantId, e.amount, null,
    JSON.stringify({ origin: e.origin, hpBefore: e.hpBefore, hpAfter: e.hpAfter }),
  ]]);
}

// ---------------------------------------------------------------------------
// Aggregation
// ---------------------------------------------------------------------------

export interface CombatantStatLine {
  combatantId: string;
  characterId: string | null;
  characterName: string;
  type: string;
  damageDealt: number;
  damageTaken: number;
  healingDone: number;
  healingReceived: number;
  kills: number;
}

export interface EncounterStatsSummary {
  totalKills: number;
  totalDamageTaken: number;
  totalDamageDealt: number;
  totalHealingDone: number;
  rounds: number;
  /** Non-enemy combatants (PCs and allied NPCs). */
  party: CombatantStatLine[];
  defeatedEnemies: Array<{ name: string }>;
}

/** Builds the encounter summary from the combat_events ledger. */
export async function computeEncounterStats(
  client: Runner | PoolClient,
  encounterId: string,
  rounds: number,
): Promise<EncounterStatsSummary> {
  const runner = client as Runner;
  const { rows: combatants } = (await runner.query(
    `SELECT id, character_id AS "characterId", type, name, is_defeated AS "isDefeated"
       FROM encounter_combatants WHERE encounter_id = $1`,
    [encounterId],
  )) as { rows: Array<{ id: string; characterId: string | null; type: string; name: string; isDefeated: boolean }> };

  const { rows: events } = (await runner.query(
    `SELECT event_type AS "eventType",
            source_combatant_id AS "sourceId",
            target_combatant_id AS "targetId",
            COALESCE(value, 0)::int AS value
       FROM combat_events
      WHERE encounter_id = $1
        AND event_type IN ('damage_dealt', 'healing', 'kill')`,
    [encounterId],
  )) as { rows: Array<{ eventType: string; sourceId: string | null; targetId: string | null; value: number }> };

  const lines = new Map<string, CombatantStatLine>();
  for (const c of combatants) {
    lines.set(c.id, {
      combatantId: c.id,
      characterId: c.characterId,
      characterName: c.name,
      type: c.type,
      damageDealt: 0,
      damageTaken: 0,
      healingDone: 0,
      healingReceived: 0,
      kills: 0,
    });
  }

  for (const ev of events) {
    const source = ev.sourceId ? lines.get(ev.sourceId) : undefined;
    const target = ev.targetId ? lines.get(ev.targetId) : undefined;
    switch (ev.eventType) {
      case 'damage_dealt':
        if (source) source.damageDealt += ev.value;
        if (target) target.damageTaken += ev.value;
        break;
      case 'healing':
        if (source) source.healingDone += ev.value;
        if (target) target.healingReceived += ev.value;
        break;
      case 'kill':
        if (source) source.kills += 1;
        break;
    }
  }

  const party = [...lines.values()].filter((l) => l.type !== 'enemy');
  const defeatedEnemies = combatants
    .filter((c) => c.type === 'enemy' && c.isDefeated)
    .map((c) => ({ name: c.name }));

  return {
    totalKills: defeatedEnemies.length,
    totalDamageDealt: party.reduce((s, l) => s + l.damageDealt, 0),
    totalDamageTaken: party.reduce((s, l) => s + l.damageTaken, 0),
    totalHealingDone: party.reduce((s, l) => s + l.healingDone, 0),
    rounds,
    party,
    defeatedEnemies,
  };
}

/**
 * Upserts the stored summary. `markShared` (end of combat) shares it with
 * players; recomputes leave an existing row's sharing choice untouched.
 */
export async function saveEncounterStatsSummary(
  client: Runner | PoolClient,
  encounterId: string,
  summary: EncounterStatsSummary,
  opts: { markShared: boolean } = { markShared: true },
) {
  await (client as Runner).query(
    `INSERT INTO encounter_stats_summary (encounter_id, per_combatant_stats, totals, is_shared, computed_at)
     VALUES ($1, $2::jsonb, $3::jsonb, TRUE, NOW())
     ON CONFLICT (encounter_id) DO UPDATE
       SET per_combatant_stats = $2::jsonb,
           totals = $3::jsonb,
           is_shared = CASE WHEN $4::boolean THEN TRUE ELSE encounter_stats_summary.is_shared END,
           computed_at = NOW()`,
    [
      encounterId,
      JSON.stringify(summary.party),
      JSON.stringify({
        totalDamageDealt: summary.totalDamageDealt,
        totalDamageTaken: summary.totalDamageTaken,
        totalHealingDone: summary.totalHealingDone,
        totalKills: summary.totalKills,
      }),
      opts.markShared,
    ],
  );
}
