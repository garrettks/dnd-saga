/**
 * Recompute all derived character stats from stored raw DDB payloads.
 *
 * Usage:
 *   npx tsx scripts/recompute-character-stats.ts
 *   npx tsx scripts/recompute-character-stats.ts --campaign <campaignId>
 */
import 'dotenv/config';
import { Pool } from 'pg';
import { extractDdbData, mapDdbToCharacter } from '../src/services/ddb';

const db = new Pool({ connectionString: process.env.DATABASE_URL });

const campaignFilterArgIndex = process.argv.indexOf('--campaign');
const campaignFilter =
  campaignFilterArgIndex >= 0 ? process.argv[campaignFilterArgIndex + 1] : null;

interface CharacterRow {
  id: string;
  campaign_id: string;
  raw_ddb_json: unknown;
}

async function main(): Promise<void> {
  const { rows } = await db.query<CharacterRow>(
    `SELECT id, campaign_id, raw_ddb_json
       FROM characters
      WHERE raw_ddb_json IS NOT NULL
        ${campaignFilter ? 'AND campaign_id = $1' : ''}
      ORDER BY updated_at DESC`,
    campaignFilter ? [campaignFilter] : []
  );

  console.log(`Recomputing derived stats for ${rows.length} character(s)...`);

  for (const row of rows) {
    const ddb = extractDdbData(row.raw_ddb_json);
    const mapped = mapDdbToCharacter(ddb);
    // NOTE: `inventory` is intentionally omitted. App-side inventory is the
    // source of truth (see backend/src/routes/characterPersonal.ts); a maintenance
    // recompute must never wipe a player's manually-added items.
    await db.query(
      `UPDATE characters SET
         name = $1, class = $2, subclass = $3, level = $4,
         race = $5, background = $6,
         str = $7, dex = $8, con = $9, int = $10, wis = $11, cha = $12,
         hp_current = $13, hp_max = $14, hp_temp = $15, ac = $16, speed = $17,
         initiative_modifier = $18, proficiency_bonus = $19,
         speeds = $20::jsonb, senses = $21::jsonb,
         passive_perception = $22, passive_insight = $23, passive_investigation = $24,
         hit_dice = $25::jsonb, death_save_successes = $26, death_save_failures = $27,
         damage_resistances = $28::text[], damage_immunities = $29::text[], damage_vulnerabilities = $30::text[],
         condition_immunities = $31::text[], active_conditions = $32::text[], inspiration = $33,
         spellcasting = $34::jsonb, attacks = $35::jsonb,
         spell_slots = $36::jsonb, spell_slots_max = $37::jsonb,
         spells = $38::jsonb, saving_throws = $39::jsonb, skills = $40::jsonb, currency = $41::jsonb,
         traits = $42::jsonb, proficiencies = $43::jsonb, multiclass = $44::jsonb, personality = $45::jsonb,
         last_synced_at = NOW(), updated_at = NOW()
       WHERE id = $46 AND campaign_id = $47`,
      [
        mapped.name, mapped.class, mapped.subclass, mapped.level,
        mapped.race, mapped.background,
        mapped.str, mapped.dex, mapped.con, mapped.int, mapped.wis, mapped.cha,
        mapped.hpCurrent, mapped.hpMax, mapped.hpTemp, mapped.ac, mapped.speed,
        mapped.initiative_modifier, mapped.proficiency_bonus,
        mapped.speeds, mapped.senses,
        mapped.passive_perception, mapped.passive_insight, mapped.passive_investigation,
        mapped.hit_dice, mapped.death_save_successes, mapped.death_save_failures,
        mapped.damage_resistances, mapped.damage_immunities, mapped.damage_vulnerabilities,
        mapped.condition_immunities, mapped.active_conditions, mapped.inspiration,
        mapped.spellcasting, mapped.attacks,
        mapped.spell_slots, mapped.spell_slots_max,
        mapped.spells, mapped.saving_throws, mapped.skills, mapped.currency,
        mapped.traits, mapped.proficiencies, mapped.multiclass, mapped.personality,
        row.id, row.campaign_id,
      ]
    );
    console.log(`  updated ${row.id} (${mapped.name})`);
  }

  await db.end();
  console.log('Done.');
}

main().catch(async (err) => {
  console.error('recompute-character-stats failed:', err);
  await db.end().catch(() => void 0);
  process.exit(1);
});
