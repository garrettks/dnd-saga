import { Router, Response } from 'express';
import { z } from 'zod';
import type { PoolClient } from 'pg';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query, getClient } from '../db/client';
import { assertRole } from './campaigns';
import { publish } from '../events';
import { emitTimelineEvent } from '../services/timeline';
import { sanitizeEnemyProfile } from '../services/enemyProfile';
import { resolveSpell, resolveSpellFromDb } from '../services/spellResolvers';
import { listPartyCharacterIds } from '../services/partyRoster';
import {
  resolveFeature,
  collectFeatureResistances,
  computeFeatureDamageBonus,
  collectFeatureExtraDice,
  type ActiveFeatureRef,
} from '../services/featureResolvers';
import {
  loadCharacterAttackOptions,
  loadCombatRules,
  pickAttack,
  resolveAttackRules,
  type CombatRuleReason,
  type TargetCover,
} from '../services/combatRulesEngine';
import { resolveD20WithInspiration } from '../services/inspirationRolls';
import { loadCustomActionForUpdate } from '../services/customActions';
import {
  computeEncounterStats,
  recordDamage,
  recordHealing,
  saveEncounterStatsSummary,
  type EncounterStatsSummary,
  type HpChangeOrigin,
} from '../services/combatStats';

const router = Router({ mergeParams: true });

type Runnable = Pick<PoolClient, 'query'>;
type AttackRollDiceResult = {
  faces: number;
  value: number;
  mode: 'add' | 'subtract';
  source?: string;
  ruleId?: string;
};

function rollAttackRuleDice(
  dice: Array<{ count: number; faces: number; mode: 'add' | 'subtract'; source?: string; ruleId?: string }>,
  providedFaces: number[] = [],
): AttackRollDiceResult[] {
  const results: AttackRollDiceResult[] = [];
  let providedIdx = 0;
  for (const die of dice) {
    for (let i = 0; i < die.count; i += 1) {
      const provided = providedFaces[providedIdx];
      providedIdx += 1;
      const value = Number.isInteger(provided) && provided >= 1 && provided <= die.faces
        ? provided
        : Math.floor(Math.random() * die.faces) + 1;
      results.push({
        faces: die.faces,
        value,
        mode: die.mode,
        source: die.source,
        ruleId: die.ruleId,
      });
    }
  }
  return results;
}

function attackRollDiceDelta(results: AttackRollDiceResult[]): number {
  return results.reduce((sum, die) => sum + (die.mode === 'subtract' ? -die.value : die.value), 0);
}

/** Death saves reset when HP crosses the 0 boundary (downed ↔ conscious). */
function shouldResetDeathSaves(
  previousHp: number | null | undefined,
  nextHp: number | null | undefined,
): boolean {
  const prev = previousHp ?? 0;
  const next = nextHp ?? 0;
  return (prev > 0 && next === 0) || (prev === 0 && next > 0);
}

function deathSaveResetCase(paramRef: string): string {
  return `
    death_save_successes = CASE WHEN ${paramRef}::boolean THEN 0 ELSE death_save_successes END,
    death_save_failures = CASE WHEN ${paramRef}::boolean THEN 0 ELSE death_save_failures END,
    is_stable = CASE WHEN ${paramRef}::boolean THEN FALSE ELSE is_stable END,
    is_dead = CASE WHEN ${paramRef}::boolean THEN FALSE ELSE is_dead END`;
}

/** Constitution saving throw modifier (ability mod + proficiency if CON saves are proficient). */
function conSaveModifierFromSheet(row: {
  con: number | null;
  proficiency_bonus: number | null;
  saving_throws: unknown;
}): number {
  let conMod = row.con != null ? Math.floor((row.con - 10) / 2) : 0;
  const savingThrows = (row.saving_throws ?? {}) as
    Record<string, { proficient?: boolean }> | Record<string, boolean> | null;
  if (savingThrows && typeof savingThrows === 'object') {
    const conSave = (savingThrows as Record<string, unknown>)['con'];
    const proficient = typeof conSave === 'boolean'
      ? conSave
      : typeof conSave === 'object' && conSave !== null
        ? Boolean((conSave as { proficient?: boolean }).proficient)
        : false;
    if (proficient && row.proficiency_bonus != null) {
      conMod += row.proficiency_bonus;
    }
  }
  return conMod;
}

/** Recompute turn_order for every combatant in the encounter by initiative DESC. */
async function recomputeTurnOrder(runner: Runnable, encounterId: string): Promise<void> {
  await runner.query(
    `UPDATE encounter_combatants ec SET turn_order = sub.rn
       FROM (
         SELECT id, ROW_NUMBER() OVER (ORDER BY initiative DESC NULLS LAST, id) AS rn
           FROM encounter_combatants WHERE encounter_id = $1
       ) sub
      WHERE ec.id = sub.id`,
    [encounterId]
  );
}

// If every non-defeated combatant has an initiative, flip the encounter phase
// from 'rolling_initiative' to 'active', seed current_turn_combatant_id to the
// highest-initiative row, and publish phase_changed + turn_advanced.
// Safe to call repeatedly — no-ops if the encounter is not in rolling phase or
// any combatant still lacks an initiative.
async function maybeAutoAdvanceToActive(
  runner: Runnable,
  campaignId: string,
  encounterId: string,
): Promise<{ phaseChanged: boolean; currentTurnCombatantId: string | null }> {
  const { rows: [encounter] } = await runner.query<{ phase: string; currentRound: number }>(
    `SELECT phase, current_round AS "currentRound" FROM encounters WHERE id = $1`,
    [encounterId]
  );
  if (!encounter || encounter.phase !== 'rolling_initiative') {
    return { phaseChanged: false, currentTurnCombatantId: null };
  }

  const { rows: [counts] } = await runner.query<{ total: number; pending: number }>(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE initiative IS NULL)::int AS pending
       FROM encounter_combatants
      WHERE encounter_id = $1 AND is_defeated = FALSE`,
    [encounterId]
  );
  if (!counts || counts.total === 0 || counts.pending > 0) {
    return { phaseChanged: false, currentTurnCombatantId: null };
  }

  // Recompute turn_order by initiative DESC so the top of the list is the
  // first active combatant.
  await recomputeTurnOrder(runner, encounterId);

  const { rows: [first] } = await runner.query<{ id: string }>(
    `SELECT id FROM encounter_combatants
      WHERE encounter_id = $1 AND is_defeated = FALSE
      ORDER BY turn_order ASC
      LIMIT 1`,
    [encounterId]
  );
  if (!first) return { phaseChanged: false, currentTurnCombatantId: null };

  await runner.query(
    `UPDATE encounters
        SET phase = 'active',
            current_turn_combatant_id = $1
      WHERE id = $2`,
    [first.id, encounterId]
  );

  // Reset action economy for the first turn.
  await runner.query(
    `UPDATE encounter_combatants
        SET action_used = FALSE,
            bonus_action_used = FALSE,
            reaction_used = FALSE,
            movement_used_ft = 0
      WHERE id = $1`,
    [first.id]
  );

  await publish(campaignId, 'encounter.phase_changed', {
    campaignId,
    encounterId,
    phase: 'active',
    currentTurnCombatantId: first.id,
    currentRound: encounter.currentRound,
  });
  await publish(campaignId, 'encounter.turn_advanced', {
    campaignId,
    encounterId,
    round: encounter.currentRound,
    currentRound: encounter.currentRound,
    combatantId: first.id,
    currentTurnCombatantId: first.id,
    turnIndex: 0,
  });
  await emitTimelineEvent({
    campaignId,
    category: 'combat',
    eventType: 'turn_advanced',
    actor: { combatantId: first.id },
    visibility: 'public',
    originatedVia: 'system',
    summary: 'Combat turn advanced.',
    data: {
      encounterId,
      round: encounter.currentRound,
      currentTurnCombatantId: first.id,
      turnIndex: 0,
    },
    refs: [{ entityType: 'combatant', entityId: first.id, label: 'combatant' }],
  });

  return { phaseChanged: true, currentTurnCombatantId: first.id };
}

type EncounterEndSummary = EncounterStatsSummary;

async function endEncounterInTransaction(
  client: PoolClient,
  campaignId: string,
  encounterId: string,
): Promise<{
  encounterId: string;
  endedAt: string;
  encounterName: string;
  currentRound: number;
  summary: EncounterEndSummary;
}> {
  const { rows: [encounter] } = await client.query<{
    encounterId: string;
    endedAt: string;
    name: string;
    currentRound: number;
  }>(
    `UPDATE encounters SET status = 'ended', phase = 'ended', ended_at = NOW()
     WHERE id = $1 AND campaign_id = $2 AND status = 'active'
     RETURNING id AS "encounterId", ended_at AS "endedAt", name, current_round AS "currentRound"`,
    [encounterId, campaignId]
  );
  if (!encounter) throw new AppError(404, 'Active encounter not found');

  await client.query(
    `UPDATE concentration_tracking SET is_active = false WHERE encounter_id = $1 AND is_active = true`,
    [encounterId]
  );

  await client.query(
    `UPDATE campaigns SET active_encounter_id = NULL, current_mode = 'adventuring' WHERE id = $1`,
    [campaignId]
  );

  await client.query(
    `UPDATE characters c
        SET hp_current = ec.hp_current,
            hp_temp    = ec.hp_temp,
            updated_at = NOW()
       FROM encounter_combatants ec
      WHERE ec.encounter_id = $1
        AND ec.character_id = c.id
        AND ec.character_id IS NOT NULL`,
    [encounterId]
  );

  // Damage dealt/taken, healing and kills come from the per-hit combat_events
  // ledger (see services/combatStats). Every HP-changing path records its row
  // before it can trigger an auto-end, so the killing blow is always counted.
  const summary = await computeEncounterStats(client, encounterId, encounter.currentRound);
  await saveEncounterStatsSummary(client, encounterId, summary, { markShared: true });

  return {
    encounterId: encounter.encounterId,
    endedAt: encounter.endedAt,
    encounterName: encounter.name,
    currentRound: encounter.currentRound,
    summary,
  };
}

async function publishEncounterEnded(
  campaignId: string,
  encounterId: string,
  result: Awaited<ReturnType<typeof endEncounterInTransaction>>,
  opts: { autoEnded: boolean; actorUserId?: string | null },
) {
  await publish(campaignId, 'encounter.ended', {
    campaignId,
    encounterId,
    endedAt: result.endedAt,
    encounterName: result.encounterName,
    rounds: result.currentRound,
    autoEnded: opts.autoEnded,
    summary: result.summary,
  });
  await publish(campaignId, 'encounter.phase_changed', {
    campaignId,
    encounterId,
    phase: 'ended',
    currentTurnCombatantId: null,
  });
  await publish(campaignId, 'campaign.mode_changed', {
    campaignId,
    mode: 'adventuring',
    encounterId: null,
    activeEncounterId: null,
  });

  await emitTimelineEvent({
    campaignId,
    category: 'combat',
    eventType: 'combat_ended',
    actor: opts.actorUserId ? { userId: opts.actorUserId } : undefined,
    visibility: 'public',
    originatedVia: opts.autoEnded ? 'system' : 'dm_direct',
    summary: opts.autoEnded ? 'All enemies defeated — combat ended.' : 'Combat ended.',
    data: { encounterId, autoEnded: opts.autoEnded, summary: result.summary },
  });
}

async function maybeAutoEndIfAllEnemiesDefeated(
  campaignId: string,
  encounterId: string,
): Promise<void> {
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const { rows: [enc] } = await client.query<{ status: string; phase: string }>(
      `SELECT status, phase FROM encounters WHERE id = $1 AND campaign_id = $2 FOR UPDATE`,
      [encounterId, campaignId]
    );
    if (!enc || enc.status !== 'active' || enc.phase !== 'active') {
      await client.query('ROLLBACK');
      return;
    }

    const { rows: [counts] } = await client.query<{ total: number; remaining: number }>(
      `SELECT COUNT(*) FILTER (WHERE type = 'enemy')::int AS total,
              COUNT(*) FILTER (WHERE type = 'enemy' AND is_defeated = FALSE)::int AS remaining
         FROM encounter_combatants
        WHERE encounter_id = $1`,
      [encounterId]
    );
    if (!counts || counts.total === 0 || counts.remaining > 0) {
      await client.query('ROLLBACK');
      return;
    }

    const result = await endEncounterInTransaction(client, campaignId, encounterId);
    await client.query('COMMIT');
    await publishEncounterEnded(campaignId, encounterId, result, { autoEnded: true });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[encounter] auto-end failed:', err);
  } finally {
    client.release();
  }
}

async function assertEncounterActive(encounterId: string) {
  const { rows: [encounter] } = await query<{ phase: string }>(
    `SELECT phase FROM encounters WHERE id = $1`,
    [encounterId]
  );
  if (!encounter) throw new AppError(404, 'Encounter not found');
  if (encounter.phase !== 'active') {
    throw new AppError(409, 'Encounter is not in the active phase; finish rolling initiative first');
  }
}

// Keep linked character sheets in sync with combat-state HP so damage/healing
// is reflected outside the encounter UI immediately (not only when combat ends).
async function syncLinkedCharacterHpFromCombatant(combatantId: string): Promise<string | null> {
  const { rows: [updated] } = await query<{ characterId: string }>(
    `UPDATE characters c
        SET hp_current = ec.hp_current,
            hp_max     = COALESCE(ec.hp_max, c.hp_max),
            hp_temp    = COALESCE(ec.hp_temp, 0),
            updated_at = NOW()
       FROM encounter_combatants ec
      WHERE ec.id = $1
        AND ec.character_id = c.id
    RETURNING c.id AS "characterId"`,
    [combatantId]
  );
  return updated?.characterId ?? null;
}

// If the combatant is currently concentrating, compute the DC for the
// Constitution save (max of 10 and floor(damage/2) per PHB), persist it, and
// publish `combatant.concentration_check_required` so the UI can prompt.
async function maybeTriggerConcentrationCheck(
  campaignId: string,
  encounterId: string,
  combatantId: string,
  damage: number,
) {
  if (damage <= 0) return;
  const { rows: [active] } = await query<{
    id: string;
    spellName: string;
    ownerUserId: string | null;
    characterId: string | null;
    inspiration: boolean | null;
    combatantName: string;
    con: number | null;
    proficiency_bonus: number | null;
    saving_throws: unknown;
  }>(
    `SELECT ct.id,
            ct.spell_name AS "spellName",
            COALESCE(ch.assigned_user_id, ch.owner_user_id) AS "ownerUserId",
            ch.id AS "characterId",
            ch.inspiration,
            ec.name AS "combatantName",
            ch.con,
            ch.proficiency_bonus,
            ch.saving_throws
       FROM concentration_tracking ct
       JOIN encounter_combatants ec ON ec.id = ct.combatant_id
       LEFT JOIN characters ch ON ch.id = ec.character_id
      WHERE ct.combatant_id = $1 AND ct.encounter_id = $2 AND ct.is_active = TRUE`,
    [combatantId, encounterId]
  );
  if (!active) return;
  const dc = Math.max(10, Math.floor(damage / 2));
  await query(
    `UPDATE concentration_tracking SET pending_dc = $1 WHERE id = $2`,
    [dc, active.id]
  );
  const conSaveModifier = conSaveModifierFromSheet({
    con: active.con,
    proficiency_bonus: active.proficiency_bonus,
    saving_throws: active.saving_throws,
  });
  await publish(campaignId, 'combatant.concentration_check_required', {
    campaignId,
    encounterId,
    combatantId,
    spellName: active.spellName,
    dcRequired: dc,
  });
  if (active.ownerUserId) {
    await publish(campaignId, 'dice.prompt', {
      campaignId,
      encounterId,
      combatantId,
      targetUserId: active.ownerUserId,
      type: 'save',
      label: `${active.combatantName} — Concentration (${active.spellName}) DC ${dc}`,
      dice: '1d20',
      advantage: 'none',
      meta: {
        kind: 'concentration',
        spellName: active.spellName,
        characterId: active.characterId,
        inspirationAvailable: active.inspiration === true,
        dc,
        conSaveModifier,
      },
    });
  }
}

// ─── Feature helpers (used by activate endpoint + damage handlers) ────────────

async function loadAttackerActiveFeatures(
  combatantId: string,
  encounterId: string,
): Promise<{ activeFeatures: ActiveFeatureRef[]; characterLevel: number }> {
  const { rows: featureRows } = await query<{ featureSlug: string; metadata: unknown }>(
    `SELECT feature_slug AS "featureSlug", metadata
       FROM combatant_active_features
      WHERE combatant_id = $1 AND encounter_id = $2 AND is_active = TRUE`,
    [combatantId, encounterId],
  );
  const { rows: [lvlRow] } = await query<{ level: number }>(
    `SELECT ch.level
       FROM encounter_combatants ec
       JOIN characters ch ON ch.id = ec.character_id
      WHERE ec.id = $1`,
    [combatantId],
  );
  return {
    activeFeatures: featureRows.map((r) => ({
      slug: r.featureSlug,
      metadata: (r.metadata as Record<string, unknown>) ?? {},
    })),
    characterLevel: lvlRow?.level ?? 1,
  };
}

async function loadTargetActiveFeatureResistances(
  combatantId: string,
  encounterId: string,
): Promise<string[]> {
  const { rows } = await query<{ featureSlug: string }>(
    `SELECT feature_slug AS "featureSlug"
       FROM combatant_active_features
      WHERE combatant_id = $1 AND encounter_id = $2 AND is_active = TRUE`,
    [combatantId, encounterId],
  );
  return collectFeatureResistances(rows.map((r) => r.featureSlug));
}

/**
 * Core feature activation logic — shared by the HTTP endpoint and worldActions.
 * Caller must provide an already-open transaction client.
 */
export async function activateFeatureForCombatant(opts: {
  client: import('pg').PoolClient;
  combatantId: string;
  characterId: string;
  encounterId: string;
  campaignId: string;
  featureSlug: string;
  markedTargetId?: string;
  healingDice?: number[];
  activatedByUserId?: string;
  currentRound: number;
}): Promise<{ usesRemaining: number; hpCurrent?: number; flags?: string[] }> {
  const { client, combatantId, characterId, encounterId, campaignId, featureSlug,
    markedTargetId, healingDice, activatedByUserId, currentRound } = opts;

  const fx = resolveFeature(featureSlug);
  if (!fx) throw new AppError(400, `Unknown feature slug: ${featureSlug}`);

  // Load features FOR UPDATE to avoid concurrent double-spend
  const { rows: [charRow] } = await client.query<{ features: unknown; level: number }>(
    `SELECT features, level FROM characters WHERE id = $1 FOR UPDATE`,
    [characterId],
  );
  if (!charRow) throw new AppError(404, 'Character not found');

  const features: Array<Record<string, unknown>> = Array.isArray(charRow.features) ? charRow.features as Array<Record<string, unknown>> : [];
  // Match by slug (exact or with class- prefix) or by name (case-insensitive)
  const normalised = featureSlug.trim().toLowerCase().replace(/^class-[a-z]+-/, '');
  const idx = features.findIndex((f) => {
    const storedSlug = ((f.slug ?? '') as string).trim().toLowerCase().replace(/^class-[a-z]+-/, '');
    const storedName = ((f.name ?? f.featureName ?? '') as string).trim().toLowerCase();
    return storedSlug === normalised || storedName === fx.name.toLowerCase();
  });

  if (idx === -1) throw new AppError(404, `Feature "${featureSlug}" not found on character`);
  const feature = features[idx];
  const remaining = (feature.usesRemaining as number | null) ?? 0;
  if (remaining <= 0) throw new AppError(409, `No uses remaining for ${fx.name}`);

  // Decrement
  const newUsesRemaining = remaining - 1;
  features[idx] = { ...feature, usesRemaining: newUsesRemaining };
  await client.query(
    `UPDATE characters SET features = $1::jsonb, updated_at = NOW() WHERE id = $2`,
    [JSON.stringify(features), characterId],
  );

  let hpCurrent: number | undefined;

  if (fx.activationType === 'sustained') {
    const expiresAtRound = fx.durationRounds != null ? currentRound + fx.durationRounds : null;
    const metadata: Record<string, unknown> = {};
    if (markedTargetId) metadata.markedTargetId = markedTargetId;

    // Deactivate any existing active row for the same feature (re-activation resets duration)
    await client.query(
      `UPDATE combatant_active_features SET is_active = FALSE
        WHERE combatant_id = $1 AND encounter_id = $2 AND feature_slug = $3 AND is_active = TRUE`,
      [combatantId, encounterId, normalised],
    );
    await client.query(
      `INSERT INTO combatant_active_features
         (encounter_id, combatant_id, character_id, feature_slug, feature_name,
          activated_at_round, expires_at_round, metadata, activated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [encounterId, combatantId, characterId, normalised, fx.name,
       currentRound, expiresAtRound, JSON.stringify(metadata), activatedByUserId ?? null],
    );

    if (fx.breaksConcentration) {
      await client.query(
        `UPDATE concentration_tracking SET is_active = FALSE
          WHERE combatant_id = $1 AND encounter_id = $2 AND is_active = TRUE`,
        [combatantId, encounterId],
      );
    }
  } else if (fx.instantHeal && healingDice && healingDice.length > 0) {
    const level = charRow.level ?? 1;
    const healed = fx.instantHeal(level, healingDice);
    const { rows: [beforeHeal] } = await client.query<{ hpCurrent: number | null; hpMax: number | null }>(
      `SELECT hp_current AS "hpCurrent", hp_max AS "hpMax" FROM encounter_combatants WHERE id = $1`,
      [combatantId],
    );
    const prevHp = beforeHeal?.hpCurrent ?? 0;
    const hpMax = beforeHeal?.hpMax ?? 0;
    const nextHp = hpMax > 0 ? Math.min(hpMax, prevHp + healed) : prevHp + healed;
    const resetDeathSaves = shouldResetDeathSaves(prevHp, nextHp);
    const { rows: [hpRow] } = await client.query<{ hpCurrent: number; hpMax: number }>(
      `UPDATE encounter_combatants
          SET hp_current = $1,
              ${deathSaveResetCase('$3')}
        WHERE id = $2
        RETURNING hp_current AS "hpCurrent", hp_max AS "hpMax"`,
      [nextHp, combatantId, resetDeathSaves],
    );
    hpCurrent = hpRow?.hpCurrent;
    await recordHealing({
      encounterId,
      sourceCombatantId: combatantId,
      targetCombatantId: combatantId,
      amount: nextHp - prevHp,
      origin: 'feature',
      hpBefore: beforeHeal?.hpCurrent ?? null,
      hpAfter: nextHp,
    }, client);
  }

  return { usesRemaining: newUsesRemaining, hpCurrent, flags: fx.flags };
}

// POST /v1/campaigns/:campaignId/encounters
router.post('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const { name, sessionId, mode, combatants, includeParty } = z.object({
    name: z.string().max(100).optional(),
    sessionId: z.string().uuid().optional(),
    mode: z.enum(['narrative', 'combat']).default('combat'),
    includeParty: z.boolean().default(true),
    combatants: z.array(
      z.object({
        type: z.enum(['player_character', 'enemy', 'npc']),
        characterId: z.string().uuid().optional(),
        name: z.string().max(100).optional(),
        hpMax: z.number().int().min(1).optional(),
        ac: z.number().int().optional(),
        initiativeModifier: z.number().int().optional(),
        damageResistances: z.array(z.string()).optional(),
        damageImmunities: z.array(z.string()).optional(),
        damageVulnerabilities: z.array(z.string()).optional(),
        profile: z.record(z.unknown()).optional(),
        perceptionDc: z.number().int().min(1).max(40).nullable().optional(),
      })
    ).optional(),
  }).parse(req.body);

  const resolvedSessionId = sessionId ?? (
    (await query<{ activeSessionId: string | null }>(
      `SELECT COALESCE(
         c.active_session_id,
         (
           SELECT s.id
           FROM sessions s
           WHERE s.campaign_id = c.id AND s.status = 'active'
           ORDER BY s.started_at DESC
           LIMIT 1
         )
       ) AS "activeSessionId"
       FROM campaigns c
       WHERE c.id = $1`,
      [campaignId]
    )).rows[0]?.activeSessionId ?? null
  );
  if (!resolvedSessionId) throw new AppError(400, 'No active session found. Start a session first.');

  const client = await getClient();
  try {
    await client.query('BEGIN');
    const { rows: [encounter] } = await client.query(
      `INSERT INTO encounters (campaign_id, session_id, name, status, phase, current_round)
       VALUES ($1,$2,$3,'active','rolling_initiative',1)
       RETURNING id AS "encounterId", name, status, phase, current_round AS "currentRound", session_id AS "sessionId"`,
      [campaignId, resolvedSessionId, name ?? null]
    );

    if (mode === 'combat') {
      await client.query(
        `UPDATE campaigns SET active_encounter_id = $1, current_mode = 'combat' WHERE id = $2`,
        [encounter.encounterId, campaignId]
      );
    }

    // Auto-add party PCs that weren't already included by the DM.
    const existingCharacterIds = new Set(
      (combatants ?? [])
        .filter((c) => c.type === 'player_character' && c.characterId)
        .map((c) => c.characterId as string)
    );
    let resolvedCombatants = [...(combatants ?? [])];
    if (includeParty) {
      const partyIds = await listPartyCharacterIds(campaignId, client);
      for (const characterId of partyIds) {
        if (existingCharacterIds.has(characterId)) continue;
        resolvedCombatants.push({
          type: 'player_character',
          characterId,
        });
      }
    }

    for (const c of resolvedCombatants) {
      let resolvedName = c.name;
      let resolvedHpMax = c.hpMax;
      let resolvedAc = c.ac;
      let resolvedInitiativeModifier = c.initiativeModifier ?? 0;
      let resolvedDamageResistances = c.damageResistances ?? [];
      let resolvedDamageImmunities = c.damageImmunities ?? [];
      let resolvedDamageVulnerabilities = c.damageVulnerabilities ?? [];
      let resolvedPerceptionDc = c.perceptionDc ?? null;
      let resolvedProfile = c.profile ?? {};
      if (c.characterId && !resolvedName) {
        const { rows: [ch] } = await client.query<{
          name: string;
          hp_max: number | null;
          ac: number | null;
          initiative_modifier: number | null;
          damage_resistances: string[] | null;
          damage_immunities: string[] | null;
          damage_vulnerabilities: string[] | null;
          passive_perception: number | null;
          passive_insight: number | null;
          passive_investigation: number | null;
          senses: Record<string, unknown> | null;
          speeds: Record<string, unknown> | null;
          spellcasting: unknown;
        }>(
          `SELECT name, hp_max, ac, initiative_modifier, damage_resistances, damage_immunities, damage_vulnerabilities,
                  passive_perception, passive_insight, passive_investigation, senses, speeds, spellcasting
           FROM characters WHERE id = $1`,
          [c.characterId]
        );
        if (ch) {
          resolvedName = ch.name;
          resolvedHpMax = resolvedHpMax ?? ch.hp_max ?? undefined;
          resolvedAc = resolvedAc ?? ch.ac ?? undefined;
          resolvedInitiativeModifier = c.initiativeModifier ?? ch.initiative_modifier ?? 0;
          resolvedDamageResistances = c.damageResistances ?? ch.damage_resistances ?? [];
          resolvedDamageImmunities = c.damageImmunities ?? ch.damage_immunities ?? [];
          resolvedDamageVulnerabilities = c.damageVulnerabilities ?? ch.damage_vulnerabilities ?? [];
          resolvedPerceptionDc = c.perceptionDc ?? ch.passive_perception ?? null;
          resolvedProfile = {
            ...(c.profile ?? {}),
            passivePerception: ch.passive_perception,
            passiveInsight: ch.passive_insight,
            passiveInvestigation: ch.passive_investigation,
            senses: ch.senses ?? {},
            speeds: ch.speeds ?? {},
            spellcasting: ch.spellcasting ?? [],
          };
        }
      }
      if (!resolvedName) continue;
      await client.query(
        `INSERT INTO encounter_combatants
           (encounter_id, character_id, type, name, hp_current, hp_max, ac, initiative_modifier,
            damage_resistances, damage_immunities, damage_vulnerabilities, ac_visible, profile, perception_dc)
         VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          encounter.encounterId,
          c.characterId ?? null,
          c.type,
          resolvedName,
          resolvedHpMax ?? null,
          resolvedAc ?? null,
          resolvedInitiativeModifier,
          resolvedDamageResistances,
          resolvedDamageImmunities,
          resolvedDamageVulnerabilities,
          c.type !== 'enemy',
          resolvedProfile,
          resolvedPerceptionDc,
        ]
      );
    }

    await client.query('COMMIT');

    await publish(campaignId, 'encounter.started', {
      campaignId,
      encounterId: encounter.encounterId,
      name,
      sessionId: resolvedSessionId,
      mode,
    });
    if (mode === 'combat') {
      await publish(campaignId, 'campaign.mode_changed', {
        campaignId,
        mode: 'combat',
        encounterId: encounter.encounterId,
        activeEncounterId: encounter.encounterId,
      });
    }

    // Combat starts get a public timeline marker; setup-only encounters that
    // never enter the combat phase still emit so the DM can see the prep work.
    await emitTimelineEvent({
      campaignId,
      sessionId: resolvedSessionId,
      category: 'combat',
      eventType: 'combat_started',
      actor: { userId: req.user!.userId },
      visibility: 'public',
      originatedVia: 'dm_direct',
      summary: `Encounter started: ${name}`,
      data: { encounterId: encounter.encounterId, mode },
    });

    res.status(201).json(encounter);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

// GET /v1/campaigns/:campaignId/encounters
router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');

  const { rows } = await query(
    role === 'dm'
      ? `SELECT id AS "encounterId", name, session_id AS "sessionId", status, current_round AS "currentRound", started_at AS "startedAt", ended_at AS "endedAt"
         FROM encounters WHERE campaign_id = $1 ORDER BY started_at DESC`
      : `SELECT id AS "encounterId", name, session_id AS "sessionId", status, current_round AS "currentRound", started_at AS "startedAt"
         FROM encounters WHERE campaign_id = $1 AND status = 'active'`,
    [campaignId]
  );
  res.json(rows);
});

// GET /v1/campaigns/:campaignId/encounters/:encounterId
router.get('/:encounterId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');

  const { rows: [encounter] } = await query(
    `SELECT id AS "encounterId", name, status, phase, current_round AS "currentRound",
            current_turn_combatant_id AS "currentTurnCombatantId", started_at AS "startedAt"
     FROM encounters WHERE id = $1 AND campaign_id = $2`,
    [encounterId, campaignId]
  );
  if (!encounter) throw new AppError(404, 'Encounter not found');

  const { rows: combatants } = await query<{
    combatantId: string;
    characterId: string | null;
    characterKind: 'pc' | 'companion' | null;
    type: string;
    name: string;
    hpCurrent: number | null;
    hpMax: number | null;
    hpTemp: number | null;
    ac: number | null;
    acVisible: boolean;
    initiative: number | null;
    initiativeD20: number | null;
    initiativeModifier: number | null;
    turnOrder: number | null;
    isDefeated: boolean;
    deathSaveSuccesses: number | null;
    deathSaveFailures: number | null;
    isStable: boolean | null;
    damageResistances: string[] | null;
    damageImmunities: string[] | null;
    damageVulnerabilities: string[] | null;
    profile: unknown;
    perceptionDc: number | null;
    revealedToUserIds: string[] | null;
    speedFt: number | null;
    movementUsedFt: number | null;
    actionUsed: boolean | null;
    bonusActionUsed: boolean | null;
    reactionUsed: boolean | null;
    userId: string | null;
    inspiration: boolean | null;
  }>(
    `SELECT ec.id AS "combatantId", ec.character_id AS "characterId",
            COALESCE(ch.kind, 'pc') AS "characterKind",
            ec.type, ec.name,
            ec.hp_current AS "hpCurrent", ec.hp_max AS "hpMax", ec.hp_temp AS "hpTemp",
            ec.ac, ec.ac_visible AS "acVisible",
            ec.initiative, ec.initiative_d20 AS "initiativeD20",
            ec.initiative_modifier AS "initiativeModifier",
            ec.turn_order AS "turnOrder", ec.is_defeated AS "isDefeated",
            ec.death_save_successes AS "deathSaveSuccesses", ec.death_save_failures AS "deathSaveFailures",
            ec.is_stable AS "isStable",
            ec.damage_resistances AS "damageResistances",
            ec.damage_immunities AS "damageImmunities",
            ec.damage_vulnerabilities AS "damageVulnerabilities",
            ec.profile,
            ec.perception_dc AS "perceptionDc",
            ec.revealed_to_user_ids AS "revealedToUserIds",
            ec.speed_ft AS "speedFt",
            ec.movement_used_ft AS "movementUsedFt",
            ec.action_used AS "actionUsed",
            ec.bonus_action_used AS "bonusActionUsed",
            ec.reaction_used AS "reactionUsed",
            COALESCE(ch.assigned_user_id, ch.owner_user_id) AS "userId",
            ch.inspiration
     FROM encounter_combatants ec
     LEFT JOIN characters ch ON ch.id = ec.character_id
     WHERE ec.encounter_id = $1
     ORDER BY ec.turn_order NULLS LAST, ec.initiative DESC NULLS LAST`,
    [encounterId]
  );

  const { rows: conditionRows } = await query<{ combatantId: string; condition: string }>(
    `SELECT combatant_id AS "combatantId", condition
     FROM combatant_conditions
     WHERE encounter_id = $1`,
    [encounterId]
  );
  const conditionsByCombatant = new Map<string, string[]>();
  for (const row of conditionRows) {
    const list = conditionsByCombatant.get(row.combatantId) ?? [];
    list.push(row.condition);
    conditionsByCombatant.set(row.combatantId, list);
  }

  const { rows: concentrationRows } = await query<{ combatantId: string; spellName: string }>(
    `SELECT combatant_id AS "combatantId", spell_name AS "spellName"
     FROM concentration_tracking
     WHERE encounter_id = $1 AND is_active = true`,
    [encounterId]
  );
  const concentrationByCombatant = new Map<string, string>(
    concentrationRows.map((row) => [row.combatantId, row.spellName])
  );

  const { rows: engagementRows } = await query<{
    combatantId: string;
    threatenedBy: string;
  }>(
    `SELECT combatant_id AS "combatantId", threatened_by AS "threatenedBy"
       FROM encounter_engagements
      WHERE encounter_id = $1`,
    [encounterId]
  );
  const engagementsByCombatant = new Map<string, string[]>();
  for (const row of engagementRows) {
    const list = engagementsByCombatant.get(row.combatantId) ?? [];
    list.push(row.threatenedBy);
    engagementsByCombatant.set(row.combatantId, list);
  }

  const { rows: effectRows } = await query<{
    effectId: string;
    combatantId: string;
    targetId: string | null;
    kind: string;
    expiresOnCombatantId: string | null;
    expiresOnEvent: string | null;
    roundApplied: number;
  }>(
    `SELECT id AS "effectId",
            combatant_id AS "combatantId",
            target_id AS "targetId",
            kind,
            expires_on_combatant_id AS "expiresOnCombatantId",
            expires_on_event AS "expiresOnEvent",
            round_applied AS "roundApplied"
       FROM combatant_transient_effects
      WHERE encounter_id = $1`,
    [encounterId]
  );
  const transientEffectsByCombatant = new Map<string, typeof effectRows>();
  for (const row of effectRows) {
    const list = transientEffectsByCombatant.get(row.combatantId) ?? [];
    list.push(row);
    transientEffectsByCombatant.set(row.combatantId, list);
  }

  const { rows: activeFeatureRows } = await query<{
    combatantId: string;
    featureSlug: string;
    featureName: string;
    expiresAtRound: number | null;
    metadata: unknown;
  }>(
    `SELECT combatant_id AS "combatantId",
            feature_slug AS "featureSlug",
            feature_name AS "featureName",
            expires_at_round AS "expiresAtRound",
            metadata
       FROM combatant_active_features
      WHERE encounter_id = $1 AND is_active = TRUE`,
    [encounterId],
  );
  const activeFeaturesByCombatant = new Map<string, typeof activeFeatureRows>();
  for (const row of activeFeatureRows) {
    const list = activeFeaturesByCombatant.get(row.combatantId) ?? [];
    list.push(row);
    activeFeaturesByCombatant.set(row.combatantId, list);
  }

  // Compute per-combatant capability flags so the UI can gate buttons like
  // "Cast a Spell" and "Use Item". Player characters read from the characters
  // table in one batch; enemies/NPCs read from their embedded profile.
  const characterIds = combatants
    .filter((c) => c.characterId)
    .map((c) => c.characterId as string);
  const characterMeta = new Map<string, {
    spellsCount: number;
    inventoryCount: number;
    attacksCount: number;
  }>();
  if (characterIds.length > 0) {
    const { rows: metaRows } = await query<{
      characterId: string;
      spellsCount: number;
      inventoryCount: number;
      attacksCount: number;
    }>(
      `SELECT id AS "characterId",
              COALESCE(jsonb_array_length(
                CASE WHEN jsonb_typeof(spells) = 'array' THEN spells ELSE '[]'::jsonb END
              ), 0) AS "spellsCount",
              COALESCE(jsonb_array_length(
                CASE WHEN jsonb_typeof(inventory) = 'array' THEN inventory ELSE '[]'::jsonb END
              ), 0) AS "inventoryCount",
              COALESCE(jsonb_array_length(
                CASE WHEN jsonb_typeof(attacks) = 'array' THEN attacks ELSE '[]'::jsonb END
              ), 0)
              + (
                SELECT COUNT(*)::int
                  FROM character_custom_attacks cca
                 WHERE cca.character_id = characters.id
                   AND cca.campaign_id = characters.campaign_id
              )
              + (
                SELECT COUNT(*)::int
                  FROM character_attack_profiles cap
                 WHERE cap.character_id = characters.id
                   AND cap.campaign_id = characters.campaign_id
              )
              + (
                SELECT COUNT(*)::int
                  FROM character_weapons cw
                 WHERE cw.character_id = characters.id
                   AND cw.campaign_id = characters.campaign_id
                   AND NOT EXISTS (
                     SELECT 1
                       FROM character_attack_profiles cap2
                      WHERE cap2.weapon_id = cw.id
                   )
              ) AS "attacksCount"
         FROM characters
        WHERE id = ANY($1::uuid[])`,
      [characterIds]
    );
    for (const row of metaRows) {
      characterMeta.set(row.characterId, {
        spellsCount: row.spellsCount ?? 0,
        inventoryCount: row.inventoryCount ?? 0,
        attacksCount: row.attacksCount ?? 0,
      });
    }
  }

  // Party inventory is shared across all PCs, so one count covers them all.
  const { rows: [partyRow] } = await query<{ partyItems: number }>(
    `SELECT COUNT(*)::int AS "partyItems"
       FROM party_inventory
      WHERE campaign_id = $1 AND quantity > 0`,
    [campaignId]
  );
  const partyHasItems = (partyRow?.partyItems ?? 0) > 0;

  function enemyCanCastSpells(profile: unknown): boolean {
    if (!profile || typeof profile !== 'object') return false;
    const p = profile as Record<string, unknown>;
    // Explicit spellcasting block (array of cast lists or object)
    const sc = p.spellcasting;
    if (Array.isArray(sc) && sc.length > 0) return true;
    if (sc && typeof sc === 'object' && Object.keys(sc as object).length > 0) return true;
    if (p.innate_spellcasting) return true;
    // Stat-block convention: look for spellcasting in special_abilities
    const sa = p.special_abilities;
    if (Array.isArray(sa)) {
      for (const entry of sa) {
        if (entry && typeof entry === 'object') {
          const name = (entry as Record<string, unknown>).name;
          if (typeof name === 'string' && /spellcasting/i.test(name)) return true;
        }
      }
    }
    return false;
  }

  function computeCapabilities(combatant: {
    type: string;
    characterId: string | null;
    profile: unknown;
  }) {
    if (combatant.type === 'player_character' || combatant.type === 'player') {
      const meta = combatant.characterId ? characterMeta.get(combatant.characterId) : undefined;
      return {
        canCastSpells: (meta?.spellsCount ?? 0) > 0,
        hasUsableItems: (meta?.inventoryCount ?? 0) > 0 || partyHasItems,
        // Every creature can make an unarmed strike; we always offer Attack.
        hasAttacks: true,
      };
    }
    return {
      canCastSpells: enemyCanCastSpells(combatant.profile),
      hasUsableItems: false,
      hasAttacks: true,
    };
  }

  const sanitized = combatants.map((combatant) => {
    const revealedToUserIds = Array.isArray(combatant.revealedToUserIds) ? combatant.revealedToUserIds : [];
    const revealed = revealedToUserIds.includes(req.user!.userId);
    const playerProfile = sanitizeEnemyProfile(combatant.profile);
    const conditions = conditionsByCombatant.get(combatant.combatantId) ?? [];
    const concentration = concentrationByCombatant.get(combatant.combatantId) ?? null;
    const deathSaves = {
      successes: combatant.deathSaveSuccesses ?? 0,
      failures: combatant.deathSaveFailures ?? 0,
    };

    const threatenedBy = engagementsByCombatant.get(combatant.combatantId) ?? [];
    const transientEffects = transientEffectsByCombatant.get(combatant.combatantId) ?? [];
    const activeFeatures = (activeFeaturesByCombatant.get(combatant.combatantId) ?? []).map((af) => ({
      featureSlug: af.featureSlug,
      featureName: af.featureName,
      expiresAtRound: af.expiresAtRound,
      metadata: (af.metadata as Record<string, unknown>) ?? {},
    }));
    const capabilities = computeCapabilities(combatant);
    const base = {
      ...combatant,
      conditions,
      concentration,
      deathSaves,
      threatenedBy,
      transientEffects,
      activeFeatures,
      capabilities,
    };

    if (role === 'dm') {
      return {
        ...base,
        revealed,
        playerProfile,
      };
    }

    if (combatant.type !== 'enemy') {
      return {
        ...base,
        revealedToUserIds: undefined,
        revealed: false,
        playerProfile: null,
      };
    }

    return {
      ...base,
      hpCurrent: null,
      hpMax: null,
      hpTemp: null,
      profile: null,
      perceptionDc: null,
      revealedToUserIds: undefined,
      revealed,
      playerProfile: revealed ? playerProfile : null,
    };
  });

  res.json({ ...encounter, combatants: sanitized });
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/end
router.post('/:encounterId/end', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const client = await getClient();
  try {
    await client.query('BEGIN');
    const result = await endEncounterInTransaction(client, campaignId, encounterId);
    await client.query('COMMIT');
    await publishEncounterEnded(campaignId, encounterId, result, {
      autoEnded: false,
      actorUserId: req.user!.userId,
    });
    res.json({ ...result, status: 'ended', phase: 'ended' });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/combatants
router.post('/:encounterId/combatants', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');

  const body = z.object({
    type:                   z.enum(['player_character', 'enemy', 'npc']),
    characterId:            z.string().uuid().optional(),
    npcId:                  z.string().uuid().optional(),
    name:                   z.string().max(100).optional(),
    hpMax:                  z.number().int().min(1).optional(),
    hpCurrent:              z.number().int().min(0).optional(),
    hpTemp:                 z.number().int().min(0).optional(),
    ac:                     z.number().int().optional(),
    initiativeModifier:     z.number().int().optional(),
    damageResistances:      z.array(z.string()).optional(),
    damageImmunities:       z.array(z.string()).optional(),
    damageVulnerabilities:  z.array(z.string()).optional(),
    profile:                z.record(z.unknown()).optional(),
    perceptionDc:           z.number().int().min(1).max(40).nullable().optional(),
  }).parse(req.body);

  if (role !== 'dm' && body.type !== 'player_character') throw new AppError(403, 'Players can only add themselves');

  const { rows: [enc] } = await query<{ status: string; phase: string }>(
    `SELECT status, phase FROM encounters WHERE id = $1 AND campaign_id = $2`,
    [encounterId, campaignId]
  );
  if (!enc) throw new AppError(404, 'Encounter not found');
  if (enc.status !== 'active' || enc.phase === 'ended') {
    throw new AppError(409, 'Cannot add combatants to an ended encounter');
  }

  if (body.characterId) {
    const { rows: [dup] } = await query<{ id: string }>(
      `SELECT id FROM encounter_combatants
        WHERE encounter_id = $1 AND character_id = $2`,
      [encounterId, body.characterId]
    );
    if (dup) throw new AppError(409, 'Character is already in this encounter');
  }

  let name = body.name;
  let hpMax = body.hpMax;
  let hpCurrent = body.hpCurrent;
  let hpTemp = body.hpTemp ?? 0;
  let ac = body.ac;
  let initiativeModifier = body.initiativeModifier ?? 0;
  let damageResistances = body.damageResistances ?? [];
  let damageImmunities = body.damageImmunities ?? [];
  let damageVulnerabilities = body.damageVulnerabilities ?? [];
  let perceptionDc = body.perceptionDc ?? null;
  let profile = body.profile ?? {};
  if (body.characterId) {
    const { rows: [ch] } = await query<{
      name: string;
      hp_current: number | null;
      hp_max: number | null;
      hp_temp: number | null;
      ac: number | null;
      initiative_modifier: number | null;
      damage_resistances: string[] | null;
      damage_immunities: string[] | null;
      damage_vulnerabilities: string[] | null;
      passive_perception: number | null;
      passive_insight: number | null;
      passive_investigation: number | null;
      senses: Record<string, unknown> | null;
      speeds: Record<string, unknown> | null;
      spellcasting: unknown;
    }>(
      `SELECT name, hp_current, hp_max, hp_temp, ac, initiative_modifier,
              damage_resistances, damage_immunities, damage_vulnerabilities,
              passive_perception, passive_insight, passive_investigation, senses, speeds, spellcasting
       FROM characters WHERE id = $1`,
      [body.characterId]
    );
    if (ch) {
      name = name ?? ch.name;
      hpMax = hpMax ?? ch.hp_max ?? undefined;
      // Late joiners keep their current sheet HP — do not heal to max.
      if (hpCurrent === undefined) {
        hpCurrent = ch.hp_current ?? ch.hp_max ?? undefined;
      }
      if (body.hpTemp === undefined) {
        hpTemp = ch.hp_temp ?? 0;
      }
      ac = ac ?? ch.ac ?? undefined;
      initiativeModifier = body.initiativeModifier ?? ch.initiative_modifier ?? 0;
      damageResistances = body.damageResistances ?? ch.damage_resistances ?? [];
      damageImmunities = body.damageImmunities ?? ch.damage_immunities ?? [];
      damageVulnerabilities = body.damageVulnerabilities ?? ch.damage_vulnerabilities ?? [];
      perceptionDc = body.perceptionDc ?? ch.passive_perception ?? null;
      profile = {
        ...(body.profile ?? {}),
        passivePerception: ch.passive_perception,
        passiveInsight: ch.passive_insight,
        passiveInvestigation: ch.passive_investigation,
        senses: ch.senses ?? {},
        speeds: ch.speeds ?? {},
        spellcasting: ch.spellcasting ?? [],
      };
    }
  }
  // Promote an existing NPC record: pull cached stat block if available.
  if (body.npcId) {
    const { rows: [npc] } = await query<{
      name: string;
      statBlockProfile: Record<string, unknown> | null;
    }>(
      `SELECT name, stat_block_profile AS "statBlockProfile"
       FROM npcs WHERE id = $1 AND campaign_id = $2`,
      [body.npcId, campaignId]
    );
    if (npc) {
      name = name ?? npc.name;
      const sb = (npc.statBlockProfile ?? {}) as Record<string, unknown>;
      if (hpMax === undefined && typeof sb.hp_max === 'number') hpMax = sb.hp_max as number;
      if (ac === undefined && typeof sb.ac === 'number') ac = sb.ac as number;
      if (body.initiativeModifier === undefined && typeof sb.initiative_modifier === 'number') {
        initiativeModifier = sb.initiative_modifier as number;
      }
      if (!body.damageResistances && Array.isArray(sb.damage_resistances)) {
        damageResistances = sb.damage_resistances as string[];
      }
      if (!body.damageImmunities && Array.isArray(sb.damage_immunities)) {
        damageImmunities = sb.damage_immunities as string[];
      }
      if (!body.damageVulnerabilities && Array.isArray(sb.damage_vulnerabilities)) {
        damageVulnerabilities = sb.damage_vulnerabilities as string[];
      }
      if (perceptionDc === null && typeof sb.perception_dc === 'number') {
        perceptionDc = sb.perception_dc as number;
      }
      profile = { ...(sb ?? {}), ...profile };
    }
  }

  if (!name) throw new AppError(400, 'name required');

  // Enemies/NPCs without an explicit current HP start at max.
  const resolvedHpMax = hpMax ?? null;
  const resolvedHpCurrent = hpCurrent ?? resolvedHpMax;

  const client = await getClient();
  try {
    await client.query('BEGIN');

    const { rows: [combatant] } = await client.query(
      `INSERT INTO encounter_combatants
         (encounter_id, character_id, type, name, hp_current, hp_max, hp_temp, ac, initiative_modifier,
          damage_resistances, damage_immunities, damage_vulnerabilities, ac_visible, profile, perception_dc)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING id AS "combatantId", name, type, hp_current AS "hpCurrent", hp_max AS "hpMax",
                 hp_temp AS "hpTemp", ac, ac_visible AS "acVisible", profile, perception_dc AS "perceptionDc"`,
      [
        encounterId, body.characterId ?? null, body.type, name,
        resolvedHpCurrent, resolvedHpMax, hpTemp,
        ac ?? null, initiativeModifier,
        damageResistances,
        damageImmunities,
        damageVulnerabilities,
        body.type !== 'enemy',
        profile,
        perceptionDc,
      ]
    );

    await recomputeTurnOrder(client, encounterId);
    // Do not steal the current turn. If still rolling, removing the last
    // pending roll elsewhere (or this add completing the roster) can advance.
    if (enc.phase === 'rolling_initiative') {
      await maybeAutoAdvanceToActive(client, campaignId, encounterId);
    }

    await client.query('COMMIT');

    await publish(campaignId, 'encounter.combatant_added', { campaignId, encounterId, combatant });
    res.status(201).json(combatant);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

// DELETE /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId
router.delete('/:encounterId/combatants/:combatantId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId, combatantId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const client = await getClient();
  try {
    await client.query('BEGIN');

    const { rows: [enc] } = await client.query<{
      status: string;
      phase: string;
      currentId: string | null;
      round: number;
    }>(
      `SELECT status, phase,
              current_turn_combatant_id AS "currentId",
              current_round AS "round"
         FROM encounters WHERE id = $1 AND campaign_id = $2`,
      [encounterId, campaignId]
    );
    if (!enc) throw new AppError(404, 'Encounter not found');
    if (enc.status !== 'active' || enc.phase === 'ended') {
      throw new AppError(409, 'Cannot remove combatants from an ended encounter');
    }

    const { rows: [existing] } = await client.query<{ id: string; name: string }>(
      `SELECT id, name FROM encounter_combatants WHERE id = $1 AND encounter_id = $2`,
      [combatantId, encounterId]
    );
    if (!existing) throw new AppError(404, 'Combatant not found');

    const removingCurrent = enc.currentId === combatantId;
    let nextCombatantId: string | null = null;
    let nextName: string | null = null;
    let newRound = enc.round;

    if (removingCurrent && enc.phase === 'active') {
      // Same wrap/round rules as turn/next, excluding the combatant being removed
      // and anyone still waiting on initiative.
      const { rows: combatants } = await client.query<{ id: string; name: string }>(
        `SELECT id, name FROM encounter_combatants
          WHERE encounter_id = $1
            AND is_defeated = FALSE
            AND initiative IS NOT NULL
            AND id <> $2
          ORDER BY turn_order NULLS LAST`,
        [encounterId, combatantId]
      );
      if (combatants.length > 0) {
        // Prefer the combatant that would have been next after the removed one
        // in the pre-delete order (including the removed row for indexing).
        const { rows: fullOrder } = await client.query<{ id: string }>(
          `SELECT id FROM encounter_combatants
            WHERE encounter_id = $1 AND is_defeated = FALSE AND initiative IS NOT NULL
            ORDER BY turn_order NULLS LAST`,
          [encounterId]
        );
        const currentIdx = fullOrder.findIndex((c) => c.id === combatantId);
        const remaining = fullOrder.filter((c) => c.id !== combatantId);
        if (remaining.length > 0) {
          const nextIdx = currentIdx === -1
            ? 0
            : currentIdx % remaining.length; // after removal, old currentIdx points at former next
          nextCombatantId = remaining[nextIdx].id;
          nextName = combatants.find((c) => c.id === nextCombatantId)?.name
            ?? remaining[nextIdx].id;
          // Round increments when wrapping past the end of the list.
          if (currentIdx !== -1 && currentIdx === fullOrder.length - 1) {
            newRound = enc.round + 1;
          }
        }
      }
    }

    await client.query(
      `DELETE FROM encounter_combatants WHERE id = $1 AND encounter_id = $2`,
      [combatantId, encounterId]
    );

    await recomputeTurnOrder(client, encounterId);

    if (removingCurrent) {
      await client.query(
        `UPDATE encounters
            SET current_turn_combatant_id = $1,
                current_round = $2
          WHERE id = $3`,
        [nextCombatantId, newRound, encounterId]
      );
      if (nextCombatantId) {
        await client.query(
          `UPDATE encounter_combatants
              SET action_used = FALSE,
                  bonus_action_used = FALSE,
                  reaction_used = FALSE,
                  movement_used_ft = 0
            WHERE id = $1`,
          [nextCombatantId]
        );
      }
    }

    if (enc.phase === 'rolling_initiative') {
      await maybeAutoAdvanceToActive(client, campaignId, encounterId);
    }

    await client.query('COMMIT');

    await publish(campaignId, 'encounter.combatant_removed', { campaignId, encounterId, combatantId });
    if (removingCurrent && enc.phase === 'active' && nextCombatantId) {
      await publish(campaignId, 'encounter.turn_advanced', {
        campaignId,
        encounterId,
        round: newRound,
        currentRound: newRound,
        combatantId: nextCombatantId,
        currentTurnCombatantId: nextCombatantId,
      });
      await emitTimelineEvent({
        campaignId,
        category: 'combat',
        eventType: 'turn_advanced',
        actor: { userId: req.user!.userId, combatantId: nextCombatantId },
        visibility: 'public',
        originatedVia: 'dm_direct',
        summary: `Turn advanced to ${nextName ?? 'next combatant'} after removal.`,
        data: {
          encounterId,
          round: newRound,
          currentTurnCombatantId: nextCombatantId,
          removedCombatantId: combatantId,
        },
        refs: [
          { entityType: 'encounter', entityId: encounterId, label: 'encounter' },
          { entityType: 'combatant', entityId: nextCombatantId, label: 'active combatant' },
        ],
      });
    } else if (removingCurrent && enc.phase === 'active' && !nextCombatantId) {
      // Cleared the turn pointer; clients will refresh via combatant_removed.
      await publish(campaignId, 'encounter.turn_advanced', {
        campaignId,
        encounterId,
        round: newRound,
        currentRound: newRound,
        combatantId: null,
        currentTurnCombatantId: null,
      });
    }

    res.status(204).send();
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

// PATCH /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/initiative
//
// Accepts either:
//   { d20: number, modifier?: number }   // preferred — records the raw roll
//                                        // and server-side computes the total
//   { initiative: number }               // legacy / DM override — trusted total
//
// On the write of the final missing initiative, the encounter auto-transitions
// from 'rolling_initiative' to 'active' (seeds current_turn_combatant_id to the
// highest-initiative row) and publishes the phase_changed + turn_advanced
// events. The response includes the resulting phase so the client can reroute
// without waiting for a poll.
router.patch('/:encounterId/combatants/:combatantId/initiative', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId, combatantId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');

  const body = z.union([
    z.object({
      d20: z.number().int().min(1).max(20),
      modifier: z.number().int().min(-999).max(999).optional(),
    }),
    z.object({ initiative: z.number().int() }),
  ]).parse(req.body);

  if (role !== 'dm') {
    // Players can only set their own combatant's initiative
    const { rows: [c] } = await query(
      `SELECT ec.id FROM encounter_combatants ec
       JOIN characters ch ON ec.character_id = ch.id
       WHERE ec.id = $1 AND (ch.owner_user_id = $2 OR ch.assigned_user_id = $2)`,
      [combatantId, req.user!.userId]
    );
    if (!c) throw new AppError(403, 'Cannot set initiative for this combatant');
  }

  const client = await getClient();
  try {
    await client.query('BEGIN');

    // Load the stored modifier as the fallback so simple `{ d20 }` payloads
    // still resolve the right total even if the client omitted the modifier.
    const { rows: [current] } = await client.query<{ initiativeModifier: number; characterId: string | null }>(
      `SELECT initiative_modifier AS "initiativeModifier",
              character_id AS "characterId"
         FROM encounter_combatants WHERE id = $1 AND encounter_id = $2`,
      [combatantId, encounterId]
    );
    if (!current) throw new AppError(404, 'Combatant not found');

    let initiative: number;
    let d20: number | null = null;
    let modifier: number;
    let inspirationUsed = false;
    let inspirationD20: number | null = null;

    if ('d20' in body) {
      const roll = await resolveD20WithInspiration({
        campaignId,
        characterId: current.characterId,
        primaryD20: body.d20,
        reason: 'Automatic inspiration on initiative',
        actionContext: {
          campaignId,
          actorUserId: req.user!.userId,
          originatedVia: 'player_action',
        },
      });
      d20 = roll.d20;
      inspirationUsed = roll.inspirationUsed;
      inspirationD20 = roll.inspirationD20;
      modifier = body.modifier ?? current.initiativeModifier ?? 0;
      initiative = d20 + modifier;
    } else {
      initiative = body.initiative;
      modifier = current.initiativeModifier ?? 0;
    }

    await client.query(
      `UPDATE encounter_combatants
          SET initiative = $1,
              initiative_d20 = COALESCE($2, initiative_d20),
              initiative_modifier = $3
        WHERE id = $4 AND encounter_id = $5`,
      [initiative, d20, modifier, combatantId, encounterId]
    );

    await recomputeTurnOrder(client, encounterId);

    const advance = await maybeAutoAdvanceToActive(client, campaignId, encounterId);

    await client.query('COMMIT');

    await publish(campaignId, 'encounter.initiative_set', {
      campaignId,
      encounterId,
      combatantId,
      initiative,
      d20,
      modifier,
      inspirationUsed,
      inspirationD20,
    });

    res.json({
      combatantId,
      initiative,
      d20,
      modifier,
      inspirationUsed,
      inspirationD20,
      phaseChanged: advance.phaseChanged,
      currentTurnCombatantId: advance.currentTurnCombatantId,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/initiative/prompt-all
// DM-only. Sends a "Roll for Initiative" dice.prompt (type=initiative) to every
// player-controlled combatant: PCs and companions with an assigned player.
// Unassigned companions stay with enemies/NPCs for the DM's manual roll UI.
// Each prompt carries combatantId so the InitiativeEntry UI knows which slot to fill.
router.post('/:encounterId/initiative/prompt-all', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const { rows } = await query<{
    combatantId: string;
    combatantName: string;
    initiativeModifier: number;
    characterId: string | null;
    userId: string | null;
    inspiration: boolean | null;
  }>(
    `SELECT ec.id AS "combatantId",
            ec.name AS "combatantName",
            ec.initiative_modifier AS "initiativeModifier",
            ec.character_id AS "characterId",
            COALESCE(ch.assigned_user_id, ch.owner_user_id) AS "userId",
            ch.inspiration
       FROM encounter_combatants ec
       LEFT JOIN characters ch ON ch.id = ec.character_id
      WHERE ec.encounter_id = $1
        AND ec.type = 'player_character'
        AND (
          COALESCE(ch.kind, 'pc') <> 'companion'
          OR ch.assigned_user_id IS NOT NULL
        )
        AND COALESCE(ch.assigned_user_id, ch.owner_user_id) IS NOT NULL`,
    [encounterId]
  );

  let sent = 0;
  for (const row of rows) {
    if (!row.userId) continue;
    const modifier = row.initiativeModifier ?? 0;
    const dice = modifier === 0
      ? '1d20'
      : `1d20${modifier > 0 ? '+' : ''}${modifier}`;

    await publish(campaignId, 'dice.prompt', {
      campaignId,
      encounterId,
      combatantId: row.combatantId,
      targetUserId: row.userId,
      type: 'initiative',
      label: `${row.combatantName} — Roll for Initiative`,
      dice,
      advantage: 'none',
      meta: {
        kind: 'initiative',
        initiativeModifier: modifier,
        characterId: row.characterId,
        inspirationAvailable: row.inspiration === true,
      },
    });
    sent++;
  }

  res.status(201).json({ encounterId, sent, targets: rows.length });
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/initiative/prompt-enemies
// DM-only. Pushes a single combined `dice.prompt` to the DM themselves listing
// every enemy/NPC that still needs an initiative, along with each modifier.
// The client renders this as the EnemyInitiativeDialog (one row per combatant)
// and submits the completed rolls via POST initiative/bulk.
router.post('/:encounterId/initiative/prompt-enemies', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const { rows } = await query<{
    combatantId: string;
    name: string;
    type: string;
    initiativeModifier: number;
    initiative: number | null;
  }>(
    `SELECT id AS "combatantId", name, type,
            initiative_modifier AS "initiativeModifier",
            initiative
       FROM encounter_combatants
      WHERE encounter_id = $1
        AND type IN ('enemy', 'npc')
        AND is_defeated = FALSE
      ORDER BY name`,
    [encounterId]
  );
  const pending = rows.filter((row) => row.initiative === null);

    await publish(campaignId, 'dice.prompt', {
      campaignId,
      encounterId,
      targetUserId: req.user!.userId,
      type: 'initiative',
      label: `Roll Initiative for ${pending.length} enemies / NPCs`,
      dice: '1d20',
      advantage: 'none',
      meta: {
      kind: 'enemy_initiative',
      combatants: pending.map((row) => ({
        combatantId: row.combatantId,
        name: row.name,
        type: row.type,
        initiativeModifier: row.initiativeModifier ?? 0,
      })),
    },
  });

  res.status(201).json({ encounterId, sent: pending.length, targets: rows.length });
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/initiative/bulk
// DM-only. Writes initiative for many combatants in one transaction; used by
// the EnemyInitiativeDialog. Each entry must either supply the raw d20 face
// (preferred — modifier is looked up per-combatant) or a pre-computed total.
router.post('/:encounterId/initiative/bulk', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const body = z.object({
    rolls: z.array(z.object({
      combatantId: z.string().uuid(),
      d20: z.number().int().min(1).max(20).optional(),
      initiative: z.number().int().optional(),
    })).min(1),
  }).parse(req.body);

  const client = await getClient();
  try {
    await client.query('BEGIN');

    const ids = body.rolls.map((row) => row.combatantId);
    const { rows: lookup } = await client.query<{
      id: string;
      initiativeModifier: number;
    }>(
      `SELECT id, initiative_modifier AS "initiativeModifier"
         FROM encounter_combatants
        WHERE encounter_id = $1 AND id = ANY($2::uuid[])`,
      [encounterId, ids]
    );
    const modById = new Map(lookup.map((row) => [row.id, row.initiativeModifier ?? 0]));

    const applied: Array<{
      combatantId: string;
      initiative: number;
      d20: number | null;
      modifier: number;
    }> = [];
    for (const roll of body.rolls) {
      const modifier = modById.get(roll.combatantId) ?? 0;
      let initiative: number;
      let d20: number | null = null;
      if (roll.d20 !== undefined) {
        d20 = roll.d20;
        initiative = d20 + modifier;
      } else if (roll.initiative !== undefined) {
        initiative = roll.initiative;
      } else {
        throw new AppError(400, `Roll for ${roll.combatantId} must include d20 or initiative`);
      }

      await client.query(
        `UPDATE encounter_combatants
            SET initiative = $1,
                initiative_d20 = COALESCE($2, initiative_d20),
                initiative_modifier = $3
          WHERE id = $4 AND encounter_id = $5`,
        [initiative, d20, modifier, roll.combatantId, encounterId]
      );
      applied.push({ combatantId: roll.combatantId, initiative, d20, modifier });
    }

    await recomputeTurnOrder(client, encounterId);

    const advance = await maybeAutoAdvanceToActive(client, campaignId, encounterId);

    await client.query('COMMIT');

    for (const entry of applied) {
      await publish(campaignId, 'encounter.initiative_set', {
        campaignId,
        encounterId,
        combatantId: entry.combatantId,
        initiative: entry.initiative,
        d20: entry.d20,
        modifier: entry.modifier,
      });
    }

    res.json({
      applied,
      phaseChanged: advance.phaseChanged,
      currentTurnCombatantId: advance.currentTurnCombatantId,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

// PATCH /v1/campaigns/:campaignId/encounters/:encounterId/turn-order
router.patch('/:encounterId/turn-order', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const { order } = z.object({ order: z.array(z.string().uuid()) }).parse(req.body);
  // Set turn_order based on array position
  for (let i = 0; i < order.length; i++) {
    await query(
      `UPDATE encounter_combatants SET turn_order = $1 WHERE id = $2 AND encounter_id = $3`,
      [i + 1, order[i], encounterId]
    );
  }

  await publish(campaignId, 'encounter.turn_order_updated', { campaignId, encounterId, order });
  res.status(204).send();
});

// PATCH /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/ac-visibility
router.patch('/:encounterId/combatants/:combatantId/ac-visibility', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId, combatantId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const { acVisible } = z.object({ acVisible: z.boolean() }).parse(req.body);
  const { rows: [updated] } = await query<{ combatantId: string; acVisible: boolean; ac: number | null; name: string }>(
    `UPDATE encounter_combatants
     SET ac_visible = $1
     WHERE id = $2 AND encounter_id = $3
     RETURNING id AS "combatantId", ac_visible AS "acVisible", ac, name`,
    [acVisible, combatantId, encounterId]
  );
  if (!updated) throw new AppError(404, 'Combatant not found');

  await publish(campaignId, 'encounter.ac_visibility_changed', {
    campaignId,
    encounterId,
    combatantId,
    acVisible,
  });
  await emitTimelineEvent({
    campaignId,
    category: 'combat',
    eventType: 'ac_revealed',
    actor: { userId: req.user!.userId, combatantId },
    visibility: 'public',
    originatedVia: 'dm_direct',
    summary: `${updated.name} AC visibility set to ${acVisible ? 'shown' : 'hidden'}.`,
    data: {
      encounterId,
      combatantId,
      acVisible,
      ac: updated.ac,
    },
    refs: [{ entityType: 'combatant', entityId: combatantId, label: updated.name }],
  });
  res.json(updated);
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/perception-prompt
router.post('/:encounterId/combatants/:combatantId/perception-prompt', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId, combatantId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const body = z.object({
    userIds: z.array(z.string().uuid()).min(1),
    dc: z.number().int().min(1).max(40).optional(),
  }).parse(req.body);

  const { rows: [combatant] } = await query<{ type: string; perceptionDc: number | null }>(
    `SELECT type, perception_dc AS "perceptionDc"
     FROM encounter_combatants
     WHERE id = $1 AND encounter_id = $2`,
    [combatantId, encounterId]
  );
  if (!combatant) throw new AppError(404, 'Combatant not found');
  if (combatant.type !== 'enemy') throw new AppError(400, 'Perception reveal is only valid for enemies');

  const { rows: players } = await query<{ userId: string; characterId: string | null; skills: Record<string, { mod?: number }> | null; inspiration: boolean | null }>(
    `SELECT cm.user_id AS "userId",
            cm.character_id AS "characterId",
            ch.skills,
            ch.inspiration
     FROM campaign_members cm
     LEFT JOIN characters ch ON ch.id = cm.character_id
     WHERE cm.campaign_id = $1 AND cm.role = 'player'`,
    [campaignId]
  );
  const allowedUserIds = new Set(players.map((player) => player.userId));
  const userIds = body.userIds.filter((userId) => allowedUserIds.has(userId));
  if (userIds.length === 0) throw new AppError(400, 'No valid player targets found');

  const dc = body.dc ?? combatant.perceptionDc ?? 12;

  for (const userId of userIds) {
    const player = players.find((entry) => entry.userId === userId);
    const perceptionMod = player?.skills && typeof player.skills === 'object'
      ? Number((player.skills.perception as { mod?: number } | undefined)?.mod ?? 0)
      : 0;
    await publish(campaignId, 'dice.prompt', {
      campaignId,
      encounterId,
      combatantId,
      targetUserId: userId,
      type: 'check',
      label: 'Perception',
      dice: '1d20',
      advantage: 'none',
      meta: {
        kind: 'perception_reveal',
        dc,
        characterId: player?.characterId ?? null,
        skillKey: 'perception',
        skillModifier: perceptionMod,
        inspirationAvailable: player?.inspiration === true,
      },
    });
  }

  res.status(201).json({ encounterId, combatantId, userIds, dc });
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/perception-check
router.post('/:encounterId/combatants/:combatantId/perception-check', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId, combatantId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');
  const { roll } = z.object({ roll: z.number().int().min(1).max(20) }).parse(req.body);

  const { rows: [combatant] } = await query<{ type: string; perceptionDc: number | null }>(
    `SELECT type, perception_dc AS "perceptionDc"
     FROM encounter_combatants
     WHERE id = $1 AND encounter_id = $2`,
    [combatantId, encounterId]
  );
  if (!combatant) throw new AppError(404, 'Combatant not found');
  if (combatant.type !== 'enemy') throw new AppError(400, 'Perception reveal is only valid for enemies');

  const dc = combatant.perceptionDc ?? 12;
  const { rows: [character] } = await query<{
    characterId: string;
    skills: Record<string, { mod?: number }> | null;
  }>(
    `SELECT id AS "characterId", skills
       FROM characters
      WHERE campaign_id = $1
        AND COALESCE(assigned_user_id, owner_user_id) = $2
      LIMIT 1`,
    [campaignId, req.user!.userId]
  );
  const perceptionMod = character?.skills && typeof character.skills === 'object'
    ? Number((character.skills.perception as { mod?: number } | undefined)?.mod ?? 0)
    : 0;
  const resolvedRoll = await resolveD20WithInspiration({
    campaignId,
    characterId: character?.characterId,
    primaryD20: roll,
    reason: 'Automatic inspiration on perception check',
    actionContext: {
      campaignId,
      actorUserId: req.user!.userId,
      originatedVia: 'player_action',
    },
  });
  const total = resolvedRoll.d20 + perceptionMod;
  const success = total >= dc;

  if (success) {
    await query(
      `UPDATE encounter_combatants
       SET revealed_to_user_ids = CASE
         WHEN NOT ($1::uuid = ANY(revealed_to_user_ids)) THEN array_append(revealed_to_user_ids, $1::uuid)
         ELSE revealed_to_user_ids
       END
       WHERE id = $2 AND encounter_id = $3`,
      [req.user!.userId, combatantId, encounterId]
    );

    await publish(campaignId, 'encounter.enemy_revealed', {
      campaignId,
      encounterId,
      combatantId,
      userId: req.user!.userId,
    });
  }

  res.json({
    success,
    dc,
    total,
    inspirationUsed: resolvedRoll.inspirationUsed,
    inspirationD20: resolvedRoll.inspirationD20,
  });
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/turn/next
router.post('/:encounterId/turn/next', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');

  const { rows: [encounter] } = await query(
    `SELECT current_turn_combatant_id AS "currentId", current_round AS "round", phase
     FROM encounters WHERE id = $1`,
    [encounterId]
  );
  if (!encounter) throw new AppError(404, 'Encounter not found');
  if (encounter.phase !== 'active') {
    throw new AppError(409, 'Encounter is not active; finish rolling initiative first');
  }

  // Players can only advance if it's their turn
  if (role !== 'dm' && encounter.currentId) {
    const { rows: [c] } = await query(
      `SELECT ec.id FROM encounter_combatants ec JOIN characters ch ON ec.character_id = ch.id
       WHERE ec.id = $1 AND (ch.owner_user_id = $2 OR ch.assigned_user_id = $2)`,
      [encounter.currentId, req.user!.userId]
    );
    if (!c) throw new AppError(403, 'Not your turn');
  }

  // Find next combatant in turn order. Late joiners with null initiative stay
  // out of the cycle until they roll.
  const { rows: combatants } = await query(
    `SELECT id, name, turn_order FROM encounter_combatants
     WHERE encounter_id = $1 AND is_defeated = false AND initiative IS NOT NULL
     ORDER BY turn_order NULLS LAST`,
    [encounterId]
  );

  if (!combatants.length) throw new AppError(400, 'No active combatants');

  const currentIdx = combatants.findIndex((c) => c.id === encounter.currentId);
  const nextIdx = (currentIdx + 1) % combatants.length;
  const nextCombatant = combatants[nextIdx];
  const newRound = nextIdx === 0 && currentIdx !== -1 ? encounter.round + 1 : encounter.round;

  const { rows: [updated] } = await query(
    `UPDATE encounters SET current_turn_combatant_id = $1, current_round = $2
     WHERE id = $3
     RETURNING current_round AS "round", current_turn_combatant_id AS "currentTurnCombatantId"`,
    [nextCombatant.id, newRound, encounterId]
  );

  // Reset action economy for the new active combatant at start of their turn.
  await query(
    `UPDATE encounter_combatants
        SET action_used = FALSE,
            bonus_action_used = FALSE,
            reaction_used = FALSE,
            movement_used_ft = 0
      WHERE id = $1`,
    [nextCombatant.id]
  );

  // Decrement condition durations and remove expired
  await query(
    `DELETE FROM combatant_conditions
     WHERE encounter_id = $1 AND expires_at_round IS NOT NULL AND expires_at_round <= $2`,
    [encounterId, newRound]
  );

  // Expire transient effects that are pinned to this combatant's turn
  // boundaries. Dodge/Dash/Disengage each drop at the start of the owner's
  // next turn; if a `help` or `advantage_next_attack` outlived its giver
  // without being consumed, it's cleaned up on next_turn_start as a safety
  // net so stale tokens don't leak into later rounds.
  const { rows: expired } = await query<{ id: string; combatantId: string; kind: string }>(
    `DELETE FROM combatant_transient_effects
      WHERE encounter_id = $1
        AND (
              (expires_on_combatant_id = $2 AND expires_on_event = 'start_of_own_turn')
           OR (expires_on_event = 'next_turn_start')
        )
      RETURNING id, combatant_id AS "combatantId", kind`,
    [encounterId, nextCombatant.id]
  );
  for (const effect of expired) {
    await publish(campaignId, 'encounter.transient_effect_changed', {
      campaignId,
      encounterId,
      combatantId: effect.combatantId,
      effectId: effect.id,
      kind: effect.kind,
      removed: true,
    });
    await emitTimelineEvent({
      campaignId,
      category: 'combat',
      eventType: 'transient_effect_removed',
      actor: { combatantId: effect.combatantId },
      visibility: 'public',
      originatedVia: 'system',
      summary: `Transient effect removed: ${effect.kind}.`,
      data: {
        encounterId,
        combatantId: effect.combatantId,
        effectId: effect.id,
        effectName: effect.kind,
      },
      refs: [{ entityType: 'combatant', entityId: effect.combatantId, label: effect.kind }],
    });
  }

  // Rage end-condition warning (V1: warn only, do not auto-end).
  // PHB: rage ends if the barbarian hasn't attacked or taken damage since their
  // last turn. We approximate by checking for an attack action in the previous round.
  // If missing, publish a warning so the UI can prompt the player.
  if (updated.round > 1) {
    const { rows: ragingCombatants } = await query<{ combatantId: string; characterId: string | null }>(
      `SELECT combatant_id AS "combatantId", character_id AS "characterId"
         FROM combatant_active_features
        WHERE encounter_id = $1 AND feature_slug = 'rage' AND is_active = TRUE`,
      [encounterId],
    );
    for (const rager of ragingCombatants) {
      const prevRound = updated.round - 1;
      const { rows: [attackCheck] } = await query<{ count: number }>(
        `SELECT COUNT(*)::int AS count FROM encounter_turn_actions
          WHERE encounter_id = $1 AND combatant_id = $2 AND round_number = $3 AND action_kind = 'attack'`,
        [encounterId, rager.combatantId, prevRound],
      );
      if ((attackCheck?.count ?? 0) === 0) {
        await publish(campaignId, 'combatant.rage_end_warning', {
          campaignId, encounterId, combatantId: rager.combatantId,
        });
      }
    }
  }

  await publish(campaignId, 'encounter.turn_advanced', {
    campaignId,
    encounterId,
    round: updated.round,
    currentRound: updated.round,
    combatantId: updated.currentTurnCombatantId,
    currentTurnCombatantId: updated.currentTurnCombatantId,
    turnIndex: nextIdx,
  });
  await emitTimelineEvent({
    campaignId,
    category: 'combat',
    eventType: 'turn_advanced',
    actor: { userId: req.user!.userId, combatantId: updated.currentTurnCombatantId },
    visibility: 'public',
    originatedVia: 'system',
    summary: `Turn advanced to ${nextCombatant.name}.`,
    data: {
      encounterId,
      round: updated.round,
      currentTurnCombatantId: updated.currentTurnCombatantId,
      turnIndex: nextIdx,
    },
    refs: [
      { entityType: 'encounter', entityId: encounterId, label: 'encounter' },
      { entityType: 'combatant', entityId: updated.currentTurnCombatantId, label: 'active combatant' },
    ],
  });

  res.json({ ...updated, turnIndex: nextIdx });
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/turn-action
// Records a discrete action/bonus/reaction/movement spend on the current turn.
// Also flips the matching action-economy flag on the combatant so the UI can
// grey out affordances they have already used.
router.post('/:encounterId/combatants/:combatantId/turn-action', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId, combatantId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');
  await assertEncounterActive(encounterId);
  const body = z.object({
    actionSlot: z.enum(['action', 'bonus_action', 'reaction', 'movement', 'free', 'legendary']),
    actionKind: z.string().min(1).max(40),
    payload: z.record(z.unknown()).optional(),
    movementFt: z.number().int().min(0).max(500).optional(),
    targetCombatantId: z.string().uuid().optional(),
  }).parse(req.body);

  const { rows: [combatant] } = await query(
    `SELECT ec.character_id, ec.type, ec.movement_used_ft
       FROM encounter_combatants ec
      WHERE ec.id = $1 AND ec.encounter_id = $2`,
    [combatantId, encounterId]
  );
  if (!combatant) throw new AppError(404, 'Combatant not found');

  if (role !== 'dm') {
    if (combatant.type === 'enemy') throw new AppError(403, 'Cannot act as enemy');
    const { rows: [owns] } = await query(
      `SELECT 1 FROM characters WHERE id = $1 AND (owner_user_id = $2 OR assigned_user_id = $2)`,
      [combatant.character_id, req.user!.userId]
    );
    if (!owns) throw new AppError(403, 'Not your combatant');
  }

  const { rows: [encounter] } = await query(
    `SELECT current_round AS round FROM encounters WHERE id = $1`,
    [encounterId]
  );

  const { rows: [turn] } = await query(
    `SELECT COUNT(*)::int AS "turnIndex" FROM encounter_turn_actions
      WHERE encounter_id = $1 AND round_number = $2 AND combatant_id = $3`,
    [encounterId, encounter?.round ?? 1, combatantId]
  );

  await query(
    `INSERT INTO encounter_turn_actions
       (encounter_id, combatant_id, round_number, turn_index, action_slot, action_kind, payload)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [
      encounterId,
      combatantId,
      encounter?.round ?? 1,
      turn?.turnIndex ?? 0,
      body.actionSlot,
      body.actionKind,
      JSON.stringify(body.payload ?? {}),
    ]
  );

  const flagByActionSlot: Record<string, 'action_used' | 'bonus_action_used' | 'reaction_used' | undefined> = {
    action: 'action_used',
    bonus_action: 'bonus_action_used',
    reaction: 'reaction_used',
  };
  const flagColumn = flagByActionSlot[body.actionSlot];

  if (flagColumn) {
    await query(
      `UPDATE encounter_combatants SET ${flagColumn} = TRUE WHERE id = $1`,
      [combatantId]
    );
  }

  if (body.actionSlot === 'movement' && typeof body.movementFt === 'number') {
    await query(
      `UPDATE encounter_combatants
          SET movement_used_ft = LEAST(speed_ft, movement_used_ft + $1)
        WHERE id = $2`,
      [body.movementFt, combatantId]
    );
  }

  // Translate action kinds with lasting mechanical effects into rows on
  // combatant_transient_effects. The attack resolver reads this table
  // alongside combatant_conditions to derive advantage/disadvantage, and the
  // OA logic below honors `disengaging`.
  //
  // effectOwnerId = who the effect applies to (usually the acting combatant;
  //                 for Help it's the ally receiving the advantage).
  // effectSourceId = the acting combatant (always the helper for Help).
  type EffectInsert = {
    kind: string;
    ownerId: string;
    sourceId: string | null;
    expiresOnCombatantId: string;
    expiresOnEvent: 'start_of_own_turn' | 'next_turn_start' | 'next_attack' | 'end_of_own_turn';
  };
  const effectsToInsert: EffectInsert[] = [];
  const currentRound = encounter?.round ?? 1;
  switch (body.actionKind) {
    case 'dodge':
      effectsToInsert.push({
        kind: 'dodging', ownerId: combatantId, sourceId: null,
        expiresOnCombatantId: combatantId, expiresOnEvent: 'start_of_own_turn',
      });
      break;
    case 'dash':
      effectsToInsert.push({
        kind: 'dashing', ownerId: combatantId, sourceId: null,
        expiresOnCombatantId: combatantId, expiresOnEvent: 'start_of_own_turn',
      });
      await query(
        `UPDATE encounter_combatants
            SET movement_used_ft = GREATEST(0, movement_used_ft - speed_ft)
          WHERE id = $1`,
        [combatantId]
      );
      break;
    case 'disengage':
      effectsToInsert.push({
        kind: 'disengaging', ownerId: combatantId, sourceId: null,
        expiresOnCombatantId: combatantId, expiresOnEvent: 'start_of_own_turn',
      });
      break;
    case 'hide':
      effectsToInsert.push({
        kind: 'hidden', ownerId: combatantId, sourceId: null,
        expiresOnCombatantId: combatantId, expiresOnEvent: 'start_of_own_turn',
      });
      break;
    case 'help':
      if (body.targetCombatantId) {
        effectsToInsert.push({
          kind: 'advantage_next_attack',
          ownerId: body.targetCombatantId,
          sourceId: combatantId,
          expiresOnCombatantId: combatantId,
          expiresOnEvent: 'next_turn_start',
        });
      }
      break;
  }

  for (const effect of effectsToInsert) {
    const { rows: [inserted] } = await query<{ effectId: string }>(
      `INSERT INTO combatant_transient_effects
         (encounter_id, combatant_id, target_id, kind, expires_on_combatant_id, expires_on_event, round_applied)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id AS "effectId"`,
      [
        encounterId,
        effect.ownerId,
        effect.sourceId,
        effect.kind,
        effect.expiresOnCombatantId,
        effect.expiresOnEvent,
        currentRound,
      ]
    );
    await publish(campaignId, 'encounter.transient_effect_changed', {
      campaignId,
      encounterId,
      combatantId: effect.ownerId,
      sourceCombatantId: effect.sourceId,
      effectId: inserted.effectId,
      kind: effect.kind,
      removed: false,
    });
    await emitTimelineEvent({
      campaignId,
      category: 'combat',
      eventType: 'transient_effect_applied',
      actor: { userId: req.user!.userId, combatantId: effect.ownerId },
      visibility: 'public',
      originatedVia: 'player_action',
      summary: `Transient effect applied: ${effect.kind}.`,
      data: {
        encounterId,
        combatantId: effect.ownerId,
        sourceCombatantId: effect.sourceId,
        effectId: inserted.effectId,
        effectName: effect.kind,
      },
      refs: [{ entityType: 'combatant', entityId: effect.ownerId, label: effect.kind }],
    });
  }

  await publish(campaignId, 'combatant.action_taken', {
    campaignId,
    encounterId,
    combatantId,
    actionSlot: body.actionSlot,
    actionKind: body.actionKind,
  });

  // Offer opportunity attacks when a combatant moves (unless they Disengaged).
  // A `disengaging` transient effect (from this turn's Disengage action) is the
  // authoritative signal; it was inserted above if the DM/player hit Disengage
  // earlier on the same turn.
  const { rows: [disengageCheck] } = await query<{ count: number }>(
    `SELECT COUNT(*)::int AS count FROM combatant_transient_effects
      WHERE encounter_id = $1 AND combatant_id = $2 AND kind = 'disengaging'`,
    [encounterId, combatantId]
  );
  const isDisengaging = (disengageCheck?.count ?? 0) > 0;

  const provokesOA =
    !isDisengaging &&
    body.actionSlot === 'movement' &&
    (body.actionKind === 'move' || body.actionKind === 'leave_reach');
  if (provokesOA) {
    const { rows: threateners } = await query<{
      threatenerId: string;
      reactionUsed: boolean;
      type: string;
      ownerUserId: string | null;
      dmUserId: string | null;
    }>(
      `SELECT ee.threatened_by AS "threatenerId",
              ec.reaction_used AS "reactionUsed",
              ec.type,
              COALESCE(ch.assigned_user_id, ch.owner_user_id) AS "ownerUserId",
              (SELECT cm.user_id
                 FROM campaign_members cm
                 JOIN encounters e2 ON e2.campaign_id = cm.campaign_id
                WHERE e2.id = ee.encounter_id AND cm.role = 'dm'
                LIMIT 1) AS "dmUserId"
         FROM encounter_engagements ee
         JOIN encounter_combatants ec ON ec.id = ee.threatened_by
         LEFT JOIN characters ch ON ch.id = ec.character_id
        WHERE ee.encounter_id = $1 AND ee.combatant_id = $2`,
      [encounterId, combatantId]
    );
    for (const t of threateners) {
      if (t.reactionUsed) continue;
      const controllerUserId = t.type === 'enemy' ? t.dmUserId : t.ownerUserId;
      await publish(campaignId, 'encounter.opportunity_offered', {
        campaignId,
        encounterId,
        moverId: combatantId,
        threatenerId: t.threatenerId,
        controllerUserId,
        isEnemyReaction: t.type === 'enemy',
      });
    }
  }

  res.status(201).json({
    combatantId,
    actionSlot: body.actionSlot,
    actionKind: body.actionKind,
  });
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/engagements
// DM toggles engagement (melee threat) between two combatants. Symmetric by
// default; pass { oneWay: true } for ranged / aberrant reach.
router.post('/:encounterId/engagements', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  const body = z.object({
    combatantA: z.string().uuid(),
    combatantB: z.string().uuid(),
    oneWay: z.boolean().default(false),
  }).parse(req.body);

  await query(
    `INSERT INTO encounter_engagements (encounter_id, combatant_id, threatened_by)
       VALUES ($1, $2, $3)
     ON CONFLICT (encounter_id, combatant_id, threatened_by) DO NOTHING`,
    [encounterId, body.combatantA, body.combatantB]
  );
  if (!body.oneWay) {
    await query(
      `INSERT INTO encounter_engagements (encounter_id, combatant_id, threatened_by)
         VALUES ($1, $2, $3)
       ON CONFLICT (encounter_id, combatant_id, threatened_by) DO NOTHING`,
      [encounterId, body.combatantB, body.combatantA]
    );
  }

  await publish(campaignId, 'encounter.engagement_changed', {
    campaignId,
    encounterId,
    combatantA: body.combatantA,
    combatantB: body.combatantB,
    added: true,
  });
  res.status(201).json({ encounterId, combatantA: body.combatantA, combatantB: body.combatantB });
});

// DELETE /v1/campaigns/:campaignId/encounters/:encounterId/engagements
router.delete('/:encounterId/engagements', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  const body = z.object({
    combatantA: z.string().uuid(),
    combatantB: z.string().uuid(),
  }).parse(req.body);

  await query(
    `DELETE FROM encounter_engagements
      WHERE encounter_id = $1
        AND ((combatant_id = $2 AND threatened_by = $3)
          OR (combatant_id = $3 AND threatened_by = $2))`,
    [encounterId, body.combatantA, body.combatantB]
  );
  await publish(campaignId, 'encounter.engagement_changed', {
    campaignId,
    encounterId,
    combatantA: body.combatantA,
    combatantB: body.combatantB,
    added: false,
  });
  res.status(204).send();
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/opportunity-resolve
// Accept or decline a pending opportunity attack offer. If accepted, consumes
// the threatener's reaction. Actual attack resolution goes through the normal
// /attacks or /attacks/from-sheet endpoint afterwards.
router.post('/:encounterId/opportunity-resolve', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');
  const body = z.object({
    threatenerId: z.string().uuid(),
    moverId: z.string().uuid(),
    accepted: z.boolean(),
  }).parse(req.body);

  if (body.accepted) {
    const { rows: [updated] } = await query<{ reactionUsed: boolean }>(
      `UPDATE encounter_combatants
          SET reaction_used = TRUE
        WHERE id = $1 AND encounter_id = $2 AND reaction_used = FALSE
       RETURNING reaction_used AS "reactionUsed"`,
      [body.threatenerId, encounterId]
    );
    if (!updated) throw new AppError(409, 'Reaction already used this round');

    await query(
      `INSERT INTO encounter_turn_actions
         (encounter_id, combatant_id, round_number, turn_index, action_slot, action_kind, payload)
       SELECT $1, $2, current_round, 0, 'reaction', 'opportunity_attack', $3::jsonb
         FROM encounters WHERE id = $1`,
      [encounterId, body.threatenerId, JSON.stringify({ moverId: body.moverId })]
    );

    const { rows: refs } = await query<{ id: string; name: string }>(
      `SELECT id, name
         FROM encounter_combatants
        WHERE id = ANY($1::uuid[])`,
      [[body.threatenerId, body.moverId]]
    );
    const threatenerName = refs.find((r) => r.id === body.threatenerId)?.name ?? 'Combatant';
    const moverName = refs.find((r) => r.id === body.moverId)?.name ?? 'target';
    await emitTimelineEvent({
      campaignId,
      category: 'combat',
      eventType: 'opportunity_attack',
      actor: { userId: req.user!.userId, combatantId: body.threatenerId },
      visibility: 'public',
      originatedVia: 'player_action',
      summary: `${threatenerName} makes an opportunity attack against ${moverName}.`,
      data: {
        encounterId,
        threatenerId: body.threatenerId,
        moverId: body.moverId,
      },
      refs: [
        { entityType: 'combatant', entityId: body.threatenerId, label: threatenerName },
        { entityType: 'combatant', entityId: body.moverId, label: moverName },
      ],
    });
  }

  await publish(campaignId, 'encounter.opportunity_resolved', {
    campaignId,
    encounterId,
    threatenerId: body.threatenerId,
    moverId: body.moverId,
    accepted: body.accepted,
  });

  res.json({ threatenerId: body.threatenerId, moverId: body.moverId, accepted: body.accepted });
});

// PATCH /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/stats
// DM-only. Allows adjusting AC, HP max, damage mods, perception DC, initiative
// modifier, and arbitrary profile fields after an encounter has started. Useful
// when a DM realizes an enemy had the wrong AC or wants to tune on the fly.
router.patch('/:encounterId/combatants/:combatantId/stats', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId, combatantId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  const body = z.object({
    ac: z.number().int().min(0).max(40).optional(),
    hpMax: z.number().int().min(1).max(9999).optional(),
    initiativeModifier: z.number().int().min(-999).max(999).optional(),
    perceptionDc: z.number().int().min(1).max(40).optional(),
    damageResistances: z.array(z.string()).optional(),
    damageImmunities: z.array(z.string()).optional(),
    damageVulnerabilities: z.array(z.string()).optional(),
    profilePatch: z.record(z.unknown()).optional(),
  }).parse(req.body);

  const { rows: [existing] } = await query(
    `SELECT hp_current, hp_max, profile FROM encounter_combatants
     WHERE id = $1 AND encounter_id = $2`,
    [combatantId, encounterId]
  );
  if (!existing) throw new AppError(404, 'Combatant not found');

  // When hpMax grows, don't auto-heal; when it shrinks below current, clamp.
  const nextHpMax = body.hpMax ?? existing.hp_max;
  const nextHpCurrent = existing.hp_current != null
    ? Math.min(existing.hp_current, nextHpMax ?? existing.hp_current)
    : null;

  const mergedProfile = body.profilePatch
    ? { ...(existing.profile || {}), ...body.profilePatch }
    : existing.profile;

  const { rows: [updated] } = await query(
    `UPDATE encounter_combatants SET
       ac = COALESCE($1, ac),
       hp_max = COALESCE($2, hp_max),
       hp_current = COALESCE($3, hp_current),
       initiative_modifier = COALESCE($4, initiative_modifier),
       perception_dc = COALESCE($5, perception_dc),
       damage_resistances = COALESCE($6, damage_resistances),
       damage_immunities = COALESCE($7, damage_immunities),
       damage_vulnerabilities = COALESCE($8, damage_vulnerabilities),
       profile = $9::jsonb
     WHERE id = $10 AND encounter_id = $11
     RETURNING ac, hp_max AS "hpMax", hp_current AS "hpCurrent",
               initiative_modifier AS "initiativeModifier",
               perception_dc AS "perceptionDc",
               damage_resistances AS "damageResistances",
               damage_immunities AS "damageImmunities",
               damage_vulnerabilities AS "damageVulnerabilities",
               profile`,
    [
      body.ac ?? null,
      body.hpMax ?? null,
      nextHpCurrent,
      body.initiativeModifier ?? null,
      body.perceptionDc ?? null,
      body.damageResistances ?? null,
      body.damageImmunities ?? null,
      body.damageVulnerabilities ?? null,
      JSON.stringify(mergedProfile ?? {}),
      combatantId,
      encounterId,
    ]
  );

  await publish(campaignId, 'combatant.stats_updated', {
    campaignId,
    encounterId,
    combatantId,
    ...updated,
  });

  res.json(updated);
});

// PATCH /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/hp
router.patch('/:encounterId/combatants/:combatantId/hp', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId, combatantId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');
  const body = z.object({
    hpCurrent: z.number().int().optional(),
    hpTemp: z.number().int().min(0).optional(),
    hpMax: z.number().int().min(0).optional(),
  }).parse(req.body);

  const { rows: [combatant] } = await query(
    `SELECT character_id, type, hp_current, hp_max, hp_temp FROM encounter_combatants
     WHERE id = $1 AND encounter_id = $2`,
    [combatantId, encounterId]
  );
  if (!combatant) throw new AppError(404, 'Combatant not found');

  if (role !== 'dm') {
    if (combatant.type === 'enemy') throw new AppError(403, 'Cannot update enemy HP');
    const { rows: [owns] } = await query(
      `SELECT 1 FROM characters WHERE id = $1 AND (owner_user_id = $2 OR assigned_user_id = $2)`,
      [combatant.character_id, req.user!.userId]
    );
    if (!owns) throw new AppError(403, 'Not your combatant');
  }

  const hpMax = body.hpMax ?? combatant.hp_max;
  const hpCurrent = body.hpCurrent !== undefined
    ? Math.max(0, Math.min(body.hpCurrent, hpMax))
    : combatant.hp_current;

  const shouldDefeat = hpCurrent === 0 && combatant.type === 'enemy';
  const resetDeathSaves = shouldResetDeathSaves(combatant.hp_current, hpCurrent);

  const { rows: [updated] } = await query(
    `UPDATE encounter_combatants
     SET hp_current = $1,
         hp_temp = COALESCE($2, hp_temp),
         hp_max = $3,
         is_defeated = CASE WHEN $5::boolean THEN TRUE ELSE is_defeated END,
         ${deathSaveResetCase('$6')}
     WHERE id = $4
     RETURNING hp_current AS "hpCurrent", hp_max AS "hpMax", hp_temp AS "hpTemp", is_defeated AS "isDefeated"`,
    [hpCurrent, body.hpTemp ?? null, hpMax, combatantId, shouldDefeat, resetDeathSaves]
  );

  // Manual edits have no known attacker/healer: they count toward the target's
  // damage taken / healing received but aren't credited to anyone.
  const prevHpCurrent: number | null = combatant.hp_current ?? null;
  if (prevHpCurrent !== null && hpCurrent !== prevHpCurrent) {
    if (hpCurrent < prevHpCurrent) {
      await recordDamage({
        encounterId,
        sourceCombatantId: null,
        targetCombatantId: combatantId,
        targetType: combatant.type,
        amount: prevHpCurrent - hpCurrent,
        origin: 'manual_hp',
        hpBefore: prevHpCurrent,
        hpAfter: hpCurrent,
      });
    } else {
      await recordHealing({
        encounterId,
        sourceCombatantId: null,
        targetCombatantId: combatantId,
        amount: hpCurrent - prevHpCurrent,
        origin: 'manual_hp',
        hpBefore: prevHpCurrent,
        hpAfter: hpCurrent,
      });
    }
  }

  const syncedCharacterId = await syncLinkedCharacterHpFromCombatant(combatantId);
  await publish(campaignId, 'combatant.hp_updated', {
    campaignId,
    encounterId,
    combatantId,
    characterId: syncedCharacterId ?? combatant.character_id ?? null,
    ...updated,
  });
  if (syncedCharacterId) {
    await publish(campaignId, 'character.resources_updated', {
      campaignId,
      characterId: syncedCharacterId,
    });
  }

  if (hpCurrent === 0 && combatant.type !== 'enemy') {
    await publish(campaignId, 'combatant.death_save_started', { campaignId, encounterId, combatantId });
  }
  if (shouldDefeat) {
    await publish(campaignId, 'combatant.defeated', { campaignId, encounterId, combatantId });
    void maybeAutoEndIfAllEnemiesDefeated(campaignId, encounterId);
  }

  const hpDelta = (combatant.hp_current ?? 0) - hpCurrent;
  if (hpDelta > 0) {
    await maybeTriggerConcentrationCheck(campaignId, encounterId, combatantId, hpDelta);
  }

  res.json(updated);
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/death-save
router.post('/:encounterId/combatants/:combatantId/death-save', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId, combatantId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { roll } = z.object({ roll: z.number().int().min(1).max(20) }).parse(req.body);

  const { rows: [c] } = await query<{
    successes: number;
    failures: number;
    characterId: string | null;
  }>(
    `SELECT death_save_successes AS successes,
            death_save_failures AS failures,
            character_id AS "characterId"
     FROM encounter_combatants WHERE id = $1 AND encounter_id = $2`,
    [combatantId, encounterId]
  );
  if (!c) throw new AppError(404, 'Combatant not found');

  const resolvedRoll = await resolveD20WithInspiration({
    campaignId,
    characterId: c.characterId,
    primaryD20: roll,
    reason: 'Automatic inspiration on death save',
    actionContext: {
      campaignId,
      actorUserId: req.user!.userId,
      originatedVia: 'player_action',
    },
  });
  const effectiveRoll = resolvedRoll.d20;
  let { successes, failures } = c;
  let hpCurrent: number | null = null;
  let isStable = false;
  let isDead = false;

  if (effectiveRoll === 20) {
    // Natural 20: restored to 1 HP
    isStable = true;
    hpCurrent = 1;
    await query(
      `UPDATE encounter_combatants SET hp_current = 1, is_stable = true, death_save_successes = 0, death_save_failures = 0
       WHERE id = $1`,
      [combatantId]
    );
  } else if (effectiveRoll === 1) {
    failures = Math.min(failures + 2, 3);
    if (failures >= 3) isDead = true;
    await query(
      `UPDATE encounter_combatants
         SET death_save_failures = $1,
             is_dead = $2,
             is_defeated = CASE WHEN $2::boolean THEN TRUE ELSE is_defeated END
       WHERE id = $3`,
      [failures, isDead, combatantId]
    );
  } else if (effectiveRoll >= 10) {
    successes += 1;
    if (successes >= 3) isStable = true;
    await query(
      `UPDATE encounter_combatants SET death_save_successes = $1, is_stable = $2 WHERE id = $3`,
      [successes, isStable, combatantId]
    );
  } else {
    failures = Math.min(failures + 1, 3);
    if (failures >= 3) isDead = true;
    await query(
      `UPDATE encounter_combatants
         SET death_save_failures = $1,
             is_dead = $2,
             is_defeated = CASE WHEN $2::boolean THEN TRUE ELSE is_defeated END
       WHERE id = $3`,
      [failures, isDead, combatantId]
    );
  }

  const result = {
    successes,
    failures,
    isStable,
    isDead,
    hpCurrent,
    roll: effectiveRoll,
    inspirationUsed: resolvedRoll.inspirationUsed,
    inspirationD20: resolvedRoll.inspirationD20,
  };
  await publish(campaignId, 'combatant.death_save_recorded', { campaignId, encounterId, combatantId, ...result });
  if (isDead) {
    await publish(campaignId, 'combatant.defeated', { campaignId, encounterId, combatantId });
  }

  res.json(result);
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/conditions
router.post('/:encounterId/combatants/:combatantId/conditions', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId, combatantId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const { condition, durationRounds } = z.object({
    condition: z.string().min(1),
    durationRounds: z.number().int().min(1).optional(),
  }).parse(req.body);

  const { rows: [enc] } = await query(`SELECT current_round FROM encounters WHERE id = $1`, [encounterId]);
  const expiresAt = durationRounds != null ? enc.current_round + durationRounds : null;

  await query(
    `INSERT INTO combatant_conditions (combatant_id, encounter_id, condition, applied_at_round, duration_rounds, expires_at_round, applied_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [combatantId, encounterId, condition, enc.current_round, durationRounds ?? null, expiresAt, req.user!.userId]
  );

  await publish(campaignId, 'combatant.condition_applied', { campaignId, encounterId, combatantId, condition, durationRounds });

  await emitTimelineEvent({
    campaignId,
    category: 'combat',
    eventType: 'condition_applied',
    actor: { userId: req.user!.userId },
    visibility: 'public',
    originatedVia: 'dm_direct',
    summary: `Applied ${condition}${durationRounds ? ` (${durationRounds} rds)` : ''}.`,
    data: { encounterId, combatantId, condition, durationRounds: durationRounds ?? null },
    refs: [{ entityType: 'combatant', entityId: combatantId }],
  });

  res.status(201).json({ combatantId, condition, durationRounds });
});

// DELETE /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/conditions/:conditionName
router.delete('/:encounterId/combatants/:combatantId/conditions/:conditionName', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId, combatantId, conditionName } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  await query(
    `DELETE FROM combatant_conditions WHERE combatant_id = $1 AND encounter_id = $2 AND condition = $3`,
    [combatantId, encounterId, conditionName]
  );
  await publish(campaignId, 'combatant.condition_removed', { campaignId, encounterId, combatantId, condition: conditionName });

  await emitTimelineEvent({
    campaignId,
    category: 'combat',
    eventType: 'condition_removed',
    actor: { userId: req.user!.userId },
    visibility: 'public',
    originatedVia: 'dm_direct',
    summary: `Removed ${conditionName}.`,
    data: { encounterId, combatantId, condition: conditionName },
    refs: [{ entityType: 'combatant', entityId: combatantId }],
  });

  res.status(204).send();
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/concentration
router.post('/:encounterId/combatants/:combatantId/concentration', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId, combatantId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { spellName } = z.object({ spellName: z.string().min(1) }).parse(req.body);

  // Drop any existing active concentration first
  await query(
    `UPDATE concentration_tracking SET is_active = false WHERE combatant_id = $1 AND encounter_id = $2 AND is_active = true`,
    [combatantId, encounterId]
  );

  await query(
    `INSERT INTO concentration_tracking (combatant_id, encounter_id, spell_name, is_active)
     VALUES ($1,$2,$3,true)`,
    [combatantId, encounterId, spellName]
  );

  await publish(campaignId, 'combatant.concentration_changed', { campaignId, encounterId, combatantId, spellName, isActive: true });
  res.status(201).json({ combatantId, spellName, isActive: true });
});

// DELETE /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/concentration
router.delete('/:encounterId/combatants/:combatantId/concentration', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId, combatantId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');
  await query(
    `UPDATE concentration_tracking SET is_active = false WHERE combatant_id = $1 AND encounter_id = $2 AND is_active = true`,
    [combatantId, encounterId]
  );
  await publish(campaignId, 'combatant.concentration_changed', { campaignId, encounterId, combatantId, isActive: false });
  res.status(204).send();
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/activate-feature
router.post('/:encounterId/combatants/:combatantId/activate-feature', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId, combatantId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');
  await assertEncounterActive(encounterId);

  const body = z.object({
    featureSlug:    z.string().min(1).max(80),
    markedTargetId: z.string().uuid().optional(),
    healingDice:    z.array(z.number().int().min(1)).optional(),
  }).parse(req.body);

  // Verify feature exists in registry first (fast fail before DB work)
  if (!resolveFeature(body.featureSlug)) {
    throw new AppError(400, `Unknown feature: "${body.featureSlug}". Add it to the featureResolvers registry first.`);
  }

  const { rows: [combatant] } = await query<{
    characterId: string | null;
    ownerUserId: string | null;
    type: string;
  }>(
    `SELECT ec.character_id AS "characterId",
            COALESCE(ch.assigned_user_id, ch.owner_user_id) AS "ownerUserId",
            ec.type
       FROM encounter_combatants ec
       LEFT JOIN characters ch ON ch.id = ec.character_id
      WHERE ec.id = $1 AND ec.encounter_id = $2`,
    [combatantId, encounterId],
  );
  if (!combatant) throw new AppError(404, 'Combatant not found');
  if (!combatant.characterId) throw new AppError(400, 'Combatant has no linked character');
  if (role !== 'dm' && combatant.ownerUserId !== req.user!.userId) {
    throw new AppError(403, 'Not your character');
  }

  const { rows: [enc] } = await query<{ currentRound: number }>(
    `SELECT current_round AS "currentRound" FROM encounters WHERE id = $1`,
    [encounterId],
  );

  const client = await getClient();
  let result: Awaited<ReturnType<typeof activateFeatureForCombatant>>;
  try {
    await client.query('BEGIN');
    result = await activateFeatureForCombatant({
      client,
      combatantId,
      characterId: combatant.characterId,
      encounterId,
      campaignId,
      featureSlug: body.featureSlug,
      markedTargetId: body.markedTargetId,
      healingDice: body.healingDice,
      activatedByUserId: req.user!.userId,
      currentRound: enc?.currentRound ?? 1,
    });
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  const fx = resolveFeature(body.featureSlug)!;

  // Publish events
  await publish(campaignId, 'character.resources_updated', {
    campaignId, characterId: combatant.characterId,
  });
  await publish(campaignId, 'combatant.active_feature_changed', {
    campaignId, encounterId, combatantId,
    featureSlug: body.featureSlug, featureName: fx.name, isActive: true,
  });
  if (result.hpCurrent !== undefined) {
    await publish(campaignId, 'combatant.hp_updated', {
      campaignId, encounterId, combatantId, hpCurrent: result.hpCurrent,
    });
  }

  await emitTimelineEvent({
    campaignId,
    category: 'combat',
    eventType: 'feature_activated',
    actor: { userId: req.user!.userId, combatantId },
    visibility: 'public',
    originatedVia: 'player_action',
    summary: `${fx.name} activated.`,
    data: { encounterId, combatantId, featureSlug: body.featureSlug },
    refs: [{ entityType: 'combatant', entityId: combatantId }],
  });

  res.status(201).json({
    featureSlug: body.featureSlug,
    featureName: fx.name,
    isActive: fx.activationType === 'sustained',
    usesRemaining: result.usesRemaining,
    ...(result.hpCurrent !== undefined && { hpCurrent: result.hpCurrent }),
    ...(result.flags && result.flags.length > 0 && { flags: result.flags }),
  });
});

// DELETE /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/active-features/:featureSlug
router.delete('/:encounterId/combatants/:combatantId/active-features/:featureSlug', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId, combatantId, featureSlug } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');

  const { rows: [combatant] } = await query<{ ownerUserId: string | null }>(
    `SELECT COALESCE(ch.assigned_user_id, ch.owner_user_id) AS "ownerUserId"
       FROM encounter_combatants ec
       LEFT JOIN characters ch ON ch.id = ec.character_id
      WHERE ec.id = $1 AND ec.encounter_id = $2`,
    [combatantId, encounterId],
  );
  if (!combatant) throw new AppError(404, 'Combatant not found');
  if (role !== 'dm' && combatant.ownerUserId !== req.user!.userId) {
    throw new AppError(403, 'Not your character');
  }

  const normalised = featureSlug.trim().toLowerCase().replace(/^class-[a-z]+-/, '');
  await query(
    `UPDATE combatant_active_features SET is_active = FALSE
      WHERE combatant_id = $1 AND encounter_id = $2 AND feature_slug = $3 AND is_active = TRUE`,
    [combatantId, encounterId, normalised],
  );

  const fx = resolveFeature(featureSlug);
  await publish(campaignId, 'combatant.active_feature_changed', {
    campaignId, encounterId, combatantId,
    featureSlug: normalised, featureName: fx?.name ?? featureSlug, isActive: false,
  });

  await emitTimelineEvent({
    campaignId,
    category: 'combat',
    eventType: 'feature_deactivated',
    actor: { userId: req.user!.userId, combatantId },
    visibility: 'public',
    originatedVia: 'player_action',
    summary: `${fx?.name ?? featureSlug} ended.`,
    data: { encounterId, combatantId, featureSlug: normalised },
    refs: [{ entityType: 'combatant', entityId: combatantId }],
  });

  res.status(204).send();
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/attacks  (FR-89)
router.post('/:encounterId/attacks', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const body = z.object({
    attackerId:    z.string().uuid(),
    targetId:      z.string().uuid(),
    d20FaceValue:  z.number().int().min(1).max(20),
    d20FaceValue2: z.number().int().min(1).max(20).optional(), // second roll for adv/disadv
    damageDice:    z.array(z.number().int().min(1)).optional().default([]),
    damageTotal:   z.number().int().min(0).optional(),           // manual total (skips dice math)
    damageBonus:   z.number().int().default(0),
    damageType:    z.string().optional(),
    attackBonus:   z.number().int().default(0),
    advantage:     z.enum(['none', 'advantage', 'disadvantage']).default('none'),
    skipFeatureBonuses: z.boolean().optional().default(false),
  }).parse(req.body);

  const { rows: [attacker] } = await query<{ characterId: string | null }>(
    `SELECT character_id AS "characterId"
       FROM encounter_combatants
      WHERE id = $1 AND encounter_id = $2`,
    [body.attackerId, encounterId]
  );
  if (!attacker) throw new AppError(404, 'Attacker combatant not found');

  // Load target to get AC and damage modifier columns
  const { rows: [target] } = await query(
    `SELECT ec.id, ec.type, ec.character_id AS "characterId",
            ec.hp_current AS "hpCurrent", ec.hp_max AS "hpMax",
            ec.hp_temp AS "hpTemp", ec.ac,
            ec.damage_resistances AS "damageResistances",
            ec.damage_immunities AS "damageImmunities",
            ec.damage_vulnerabilities AS "damageVulnerabilities",
            ch.ac AS "charAc"
     FROM encounter_combatants ec
     LEFT JOIN characters ch ON ec.character_id = ch.id
     WHERE ec.id = $1 AND ec.encounter_id = $2`,
    [body.targetId, encounterId]
  );
  if (!target) throw new AppError(404, 'Target combatant not found');

  // Resolve effective AC — prefer combatant.ac (DM-entered), fall back to linked character.ac
  const targetAc: number | null = target.ac ?? target.charAc ?? null;

  const roll = await resolveD20WithInspiration({
    campaignId,
    characterId: attacker.characterId,
    primaryD20: body.d20FaceValue,
    secondaryD20: body.d20FaceValue2,
    mode: body.advantage,
    reason: 'Automatic inspiration on attack roll',
    actionContext: {
      campaignId,
      actorUserId: req.user!.userId,
      originatedVia: 'player_action',
    },
  });
  const d20 = roll.d20;

  const attackTotal = d20 + body.attackBonus;
  const isCritical = d20 === 20;
  const isHit = targetAc === null || isCritical || attackTotal >= targetAc;

  if (!isHit) {
    await publish(campaignId, 'encounter.attack_missed', {
      campaignId,
      encounterId, attackerId: body.attackerId, targetId: body.targetId,
      d20, attackTotal, targetAc,
    });
    await emitTimelineEvent({
      campaignId,
      category: 'combat',
      eventType: 'attack',
      actor: { userId: req.user!.userId, combatantId: body.attackerId },
      visibility: 'public',
      originatedVia: 'player_action',
      summary: `Attack missed (rolled ${attackTotal} vs AC ${targetAc ?? '?'}).`,
      data: {
        encounterId, attackerId: body.attackerId, targetId: body.targetId,
        d20, attackTotal, targetAc, hit: false,
        inspirationUsed: roll.inspirationUsed,
        inspirationD20: roll.inspirationD20,
      },
      refs: [{ entityType: 'combatant', entityId: body.targetId }],
    });
    return res.json({
      hit: false,
      d20,
      attackTotal,
      targetAc,
      inspirationUsed: roll.inspirationUsed,
      inspirationD20: roll.inspirationD20,
    });
  }

  const awaitingDamage =
    body.damageTotal === undefined && body.damageDice.length === 0 && body.damageBonus === 0;
  if (awaitingDamage) {
    return res.json({
      hit: true,
      critical: isCritical,
      d20,
      attackTotal,
      targetAc,
      awaitingDamage: true,
      inspirationUsed: roll.inspirationUsed,
      inspirationD20: roll.inspirationD20,
    });
  }

  // Compute raw damage
  let rawDamage: number;
  let damage: number;
  if (body.damageTotal !== undefined) {
    rawDamage = body.damageTotal;
    damage = body.damageTotal;
  } else {
    const diceFaces = isCritical
      ? [...body.damageDice, ...body.damageDice]  // double dice on crit
      : body.damageDice;
    rawDamage = diceFaces.reduce((s, v) => s + v, 0) + body.damageBonus;
    damage = rawDamage;
  }

  // Class feature damage bonuses (Rage +2/3/4, etc.) — skipped for manual totals
  const skipBonuses = body.skipFeatureBonuses || body.damageTotal !== undefined;
  const { activeFeatures: attackerFeatures, characterLevel: attackerLevel } =
    await loadAttackerActiveFeatures(body.attackerId, encounterId);
  const dtype = (body.damageType ?? '').toLowerCase();
  if (!skipBonuses) {
    damage += computeFeatureDamageBonus(attackerFeatures, dtype, attackerLevel, body.targetId);
  }

  // Damage modifiers: combine static resistances with feature-granted ones (e.g. Rage)
  const resistances:     string[] = [
    ...(target.damageResistances ?? []),
    ...await loadTargetActiveFeatureResistances(body.targetId, encounterId),
  ];
  const immunities:      string[] = target.damageImmunities      ?? [];
  const vulnerabilities: string[] = target.damageVulnerabilities ?? [];

  if (immunities.includes(dtype)) {
    damage = 0;
  } else if (vulnerabilities.includes(dtype)) {
    damage = damage * 2;
  } else if (resistances.includes(dtype)) {
    damage = Math.floor(damage / 2);
  }
  damage = Math.max(0, damage);

  // Apply damage: temp HP absorbs first, then real HP
  let hpTemp  = target.hpTemp  ?? 0;
  let hpCurrent = target.hpCurrent ?? 0;
  const absorbed = Math.min(hpTemp, damage);
  hpTemp    = hpTemp - absorbed;
  hpCurrent = Math.max(0, hpCurrent - (damage - absorbed));

  const shouldDefeat = hpCurrent === 0 && target.type === 'enemy';
  const resetDeathSaves = shouldResetDeathSaves(target.hpCurrent, hpCurrent);

  await query(
    `UPDATE encounter_combatants
       SET hp_current = $1,
           hp_temp = $2,
           is_defeated = CASE WHEN $4::boolean THEN TRUE ELSE is_defeated END,
           ${deathSaveResetCase('$5')}
     WHERE id = $3`,
    [hpCurrent, hpTemp, body.targetId, shouldDefeat, resetDeathSaves]
  );
  // Recorded before responding (and before the auto-end below) so the
  // end-of-combat summary always includes this hit, killing blows included.
  await recordDamage({
    encounterId,
    sourceCombatantId: body.attackerId,
    targetCombatantId: body.targetId,
    targetType: target.type,
    amount: damage,
    damageType: body.damageType ?? null,
    origin: 'attack',
    hpBefore: target.hpCurrent ?? null,
    hpAfter: hpCurrent,
    critical: isCritical,
  });
  const syncedCharacterId = await syncLinkedCharacterHpFromCombatant(body.targetId);

  // Respond immediately after HP is persisted so the client never sees an
  // error due to a failure in downstream event emission.
  res.json({
    hit: true, critical: isCritical, d20, attackTotal, targetAc,
    rawDamage,
    finalDamage: damage, damageType: body.damageType ?? null,
    hpCurrent, hpTemp,
    inspirationUsed: roll.inspirationUsed,
    inspirationD20: roll.inspirationD20,
  });

  // Fire events after responding — failures here don't affect the client.
  try {
    await publish(campaignId, 'combatant.hp_updated', {
      campaignId,
      encounterId,
      combatantId: body.targetId,
      characterId: syncedCharacterId ?? target.characterId ?? null,
      hpCurrent,
      hpTemp,
      hpMax: target.hpMax,
    });
    if (syncedCharacterId) {
      await publish(campaignId, 'character.resources_updated', {
        campaignId,
        characterId: syncedCharacterId,
      });
    }

    if (hpCurrent === 0 && target.type !== 'enemy') {
      await publish(campaignId, 'combatant.death_save_started', { campaignId, encounterId, combatantId: body.targetId });
    }
    if (shouldDefeat) {
      await publish(campaignId, 'combatant.defeated', { campaignId, encounterId, combatantId: body.targetId });
      void maybeAutoEndIfAllEnemiesDefeated(campaignId, encounterId);
    }

    if (damage > 0) {
      await maybeTriggerConcentrationCheck(campaignId, encounterId, body.targetId, damage);
    }

    await emitTimelineEvent({
      campaignId,
      category: 'combat',
      eventType: 'attack',
      actor: { userId: req.user!.userId, combatantId: body.attackerId },
      visibility: 'public',
      originatedVia: 'player_action',
      summary: isCritical
        ? `Critical hit for ${damage}${body.damageType ? ` ${body.damageType}` : ''} damage.`
        : `Hit for ${damage}${body.damageType ? ` ${body.damageType}` : ''} damage.`,
      data: {
        encounterId, attackerId: body.attackerId, targetId: body.targetId,
        d20, attackTotal, targetAc, critical: isCritical,
        inspirationUsed: roll.inspirationUsed,
        inspirationD20: roll.inspirationD20,
        damage, damageType: body.damageType ?? null,
        hpAfter: hpCurrent, hpTempAfter: hpTemp,
      },
      refs: [{ entityType: 'combatant', entityId: body.targetId }],
    });

    if (shouldDefeat) {
      await emitTimelineEvent({
        campaignId,
        category: 'combat',
        eventType: 'combatant_ko',
        actor: { combatantId: body.attackerId },
        visibility: 'public',
        originatedVia: 'system',
        summary: 'Enemy defeated.',
        data: { encounterId, targetId: body.targetId },
        refs: [{ entityType: 'combatant', entityId: body.targetId }],
      });
    }
  } catch (err) {
    console.error('[attacks] post-damage event emission failed:', err);
  }
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/attacks/from-sheet
// Convenience wrapper over /attacks that pulls the attacker's weapon profile
// from their character sheet and derives advantage/disadvantage from the
// attacker and target's conditions (5e core rules).
router.post('/:encounterId/attacks/from-sheet', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const body = z.object({
    attackerId:    z.string().uuid(),
    targetId:      z.string().uuid(),
    attackId:      z.string().min(1).optional(),
    attackName:    z.string().min(1).optional(),
    d20FaceValue:  z.number().int().min(1).max(20),
    d20FaceValue2: z.number().int().min(1).max(20).optional(),
    // When omitted, the endpoint runs in phase-1 (to-hit only) mode: no HP
    // change, no transient-effect consumption. The client then rolls damage
    // and re-calls with the same d20 + populated damageDice for phase-2.
    damageDice:    z.array(z.number().int().min(1)).optional(),
    advantageOverride: z.enum(['none', 'advantage', 'disadvantage']).optional(),
    attackRange:   z.enum(['melee', 'ranged']).optional(),
    targetCover:   z.enum(['none', 'half', 'three_quarters', 'total']).default('none'),
    flanking:      z.boolean().default(false),
    rangedInMelee: z.boolean().default(false),
    attackRollDiceFaces: z.array(z.number().int().min(1).max(100)).optional(),
  }).refine((value) => Boolean(value.attackId || value.attackName), {
    message: 'attackId or attackName is required',
  }).parse(req.body);

  const toHitOnly = body.damageDice === undefined;

  const { rows: [attacker] } = await query<{
    characterId: string | null;
  }>(
    `SELECT ec.character_id AS "characterId"
       FROM encounter_combatants ec
      WHERE ec.id = $1 AND ec.encounter_id = $2`,
    [body.attackerId, encounterId]
  );
  if (!attacker) throw new AppError(404, 'Attacker not found');
  if (!attacker.characterId) throw new AppError(400, 'Attacker has no linked character sheet');

  const attacks = await loadCharacterAttackOptions(attacker.characterId, campaignId);
  const chosen = pickAttack(attacks, { attackId: body.attackId, attackName: body.attackName });
  if (!chosen) throw new AppError(400, `Attack "${body.attackName ?? body.attackId}" not on character sheet`);

  const { rows: conditions } = await query<{ combatantId: string; condition: string }>(
    `SELECT combatant_id AS "combatantId", condition
       FROM combatant_conditions
      WHERE encounter_id = $1 AND combatant_id = ANY($2::uuid[])`,
    [encounterId, [body.attackerId, body.targetId]]
  );
  const attackerConds = new Set(
    conditions.filter((c) => c.combatantId === body.attackerId).map((c) => c.condition.toLowerCase())
  );
  const targetConds = new Set(
    conditions.filter((c) => c.combatantId === body.targetId).map((c) => c.condition.toLowerCase())
  );

  // Transient effects (Dodge/Help/Hide/etc.) layered on top of conditions.
  const { rows: effects } = await query<{
    id: string;
    combatantId: string;
    targetId: string | null;
    kind: string;
  }>(
    `SELECT id, combatant_id AS "combatantId", target_id AS "targetId", kind
       FROM combatant_transient_effects
      WHERE encounter_id = $1 AND combatant_id = ANY($2::uuid[])`,
    [encounterId, [body.attackerId, body.targetId]]
  );
  const attackerEffects = effects.filter((e) => e.combatantId === body.attackerId).map((e) => e.kind);
  const targetEffects = effects.filter((e) => e.combatantId === body.targetId).map((e) => e.kind);
  const helpForAttacker = effects.find(
    (e) => e.combatantId === body.attackerId && e.kind === 'advantage_next_attack'
  );

  const attackRange = body.attackRange ?? 'melee';
  const { activeFeatures: attackerFeaturesForRules } =
    await loadAttackerActiveFeatures(body.attackerId, encounterId);
  const customRules = await loadCombatRules(attacker.characterId, campaignId);
  const rulesResolution = resolveAttackRules(
    {
      characterId: attacker.characterId,
      campaignId,
      attack: chosen,
      attackRange,
      targetCover: body.targetCover as TargetCover,
      flanking: body.flanking,
      rangedInMelee: body.rangedInMelee,
      attackerConditions: attackerConds,
      targetConditions: targetConds,
      attackerEffects,
      targetEffects,
      activeFeatures: attackerFeaturesForRules.map((f) => f.slug),
      targetId: body.targetId,
    },
    customRules,
    body.advantageOverride,
  );
  const advantage = rulesResolution.advantage;
  const modifierReasons = {
    advantage: rulesResolution.advantageReasons,
    disadvantage: rulesResolution.disadvantageReasons,
    attackBonus: rulesResolution.attackBonusReasons,
    attackRollDice: rulesResolution.attackRollDiceReasons,
    targetCover: rulesResolution.targetCoverReasons,
    damageBonus: rulesResolution.damageBonusReasons,
  };

  const damageSpec = chosen.damage ?? '';
  const bonusMatch = damageSpec.match(/([+-]\s*\d+)\s*$/);
  const damageBonus = bonusMatch ? parseInt(bonusMatch[1].replace(/\s+/g, ''), 10) : 0;

  // Re-use the shared attack resolution logic by calling it in-process would
  // require refactoring. Instead, re-implement resolution here identically to
  // POST /attacks to keep changes localized and honest about this flow.
  const { rows: [target] } = await query(
    `SELECT ec.id, ec.type, ec.character_id AS "characterId",
            ec.hp_current AS "hpCurrent", ec.hp_max AS "hpMax",
            ec.hp_temp AS "hpTemp", ec.ac,
            ec.damage_resistances AS "damageResistances",
            ec.damage_immunities AS "damageImmunities",
            ec.damage_vulnerabilities AS "damageVulnerabilities",
            ch.ac AS "charAc"
       FROM encounter_combatants ec
       LEFT JOIN characters ch ON ec.character_id = ch.id
      WHERE ec.id = $1 AND ec.encounter_id = $2`,
    [body.targetId, encounterId]
  );
  if (!target) throw new AppError(404, 'Target combatant not found');

  const targetAc: number | null = target.ac ?? target.charAc ?? null;
  const targetEffectiveAc = targetAc === null ? null : targetAc + rulesResolution.targetCoverAcBonus;

  const attackRoll = await resolveD20WithInspiration({
    campaignId,
    characterId: attacker.characterId,
    primaryD20: body.d20FaceValue,
    secondaryD20: body.d20FaceValue2,
    mode: advantage,
    reason: 'Automatic inspiration on attack roll',
    actionContext: {
      campaignId,
      actorUserId: req.user!.userId,
      originatedVia: 'player_action',
    },
  });
  const d20 = attackRoll.d20;
  const attackRollDice = rollAttackRuleDice(rulesResolution.attackRollDice, body.attackRollDiceFaces);
  const attackRollDiceTotal = attackRollDiceDelta(attackRollDice);
  const attackBonus = (chosen.attackBonus ?? 0) + rulesResolution.attackBonusDelta;
  const attackTotal = d20 + attackBonus + attackRollDiceTotal;
  const isCritical = d20 === 20;
  const autoMiss = d20 === 1;
  const isHit = !autoMiss && (targetEffectiveAc === null || isCritical || attackTotal >= targetEffectiveAc);

  // Parse the damage spec (e.g. "1d8+3") so we can report it back to the
  // client on phase-1 responses. The client uses this to render the right
  // number of damage-dice inputs with the correct sides, and to know whether
  // the count should be doubled for a critical hit.
  const damageDiceMatch = damageSpec.match(/(\d+)\s*d\s*(\d+)/i);
  const damageDiceCount = damageDiceMatch ? parseInt(damageDiceMatch[1], 10) : 0;
  const damageDiceSides = damageDiceMatch ? parseInt(damageDiceMatch[2], 10) : 0;

  // Helper to consume transient effects that expire on the attacker's first
  // attack (Hidden breaks when you attack; Help is spent on the next swing,
  // hit or miss). Called on miss, or on hit once damage is being applied —
  // never during phase-1 "to-hit only" resolution for a hit, because the
  // client will immediately call again with damage rolls.
  async function consumeAttackerEffects() {
    const consumedEffectIds: string[] = [];
    if (helpForAttacker) consumedEffectIds.push(helpForAttacker.id);
    const hiddenEffects = effects.filter(
      (e) => e.combatantId === body.attackerId && e.kind === 'hidden'
    );
    for (const eff of hiddenEffects) consumedEffectIds.push(eff.id);
    if (consumedEffectIds.length === 0) return;
    const { rows: removed } = await query<{ id: string; combatantId: string; kind: string }>(
      `DELETE FROM combatant_transient_effects WHERE id = ANY($1::uuid[])
       RETURNING id, combatant_id AS "combatantId", kind`,
      [consumedEffectIds]
    );
    for (const r of removed) {
      await publish(campaignId, 'encounter.transient_effect_changed', {
        campaignId,
        encounterId,
        combatantId: r.combatantId,
        effectId: r.id,
        kind: r.kind,
        removed: true,
      });
    }
  }

  if (!isHit) {
    await consumeAttackerEffects();
    await publish(campaignId, 'encounter.attack_missed', {
      campaignId, encounterId,
      attackerId: body.attackerId,
      targetId: body.targetId,
      d20, attackTotal, targetAc: targetEffectiveAc,
      advantage,
      attackName: chosen.name,
    });
    return res.json({
      phase: 'resolved',
      hit: false, d20, attackTotal, targetAc, targetEffectiveAc, advantage,
      attackId: chosen.id,
      attackName: chosen.name,
      attackRollDice,
      attackRollDiceTotal,
      targetCoverAcBonus: rulesResolution.targetCoverAcBonus,
      modifierReasons,
      inspirationUsed: attackRoll.inspirationUsed,
      inspirationD20: attackRoll.inspirationD20,
    });
  }

  // Phase-1 "to-hit only" hit: report hit + what damage the client should
  // roll next, then wait for a phase-2 call with damageDice to apply it.
  if (toHitOnly) {
    // Load attacker's active features so we can tell the client about extra dice
    // (e.g. Hunter's Mark d6) that should be rolled alongside the weapon dice.
    const { activeFeatures: ph1Features } =
      await loadAttackerActiveFeatures(body.attackerId, encounterId);
    const featureExtraDice = collectFeatureExtraDice(
      ph1Features, chosen.damageType ?? '', body.targetId,
    );
    const extraDice = [
      ...featureExtraDice.map((d) => ({ ...d, source: 'feature' })),
      ...rulesResolution.extraDice,
    ];
    return res.json({
      phase: 'to_hit',
      hit: true,
      critical: isCritical,
      d20,
      attackTotal,
      targetAc,
      targetEffectiveAc,
      advantage,
      attackId: chosen.id,
      attackName: chosen.name,
      damageType: chosen.damageType ?? null,
      damageSpec,
      damageDiceCount,
      damageDiceSides,
      damageBonus,
      featureExtraDice: extraDice,
      attackRollDice,
      attackRollDiceTotal,
      targetCoverAcBonus: rulesResolution.targetCoverAcBonus,
      modifierReasons,
      inspirationUsed: attackRoll.inspirationUsed,
      inspirationD20: attackRoll.inspirationD20,
    });
  }

  await consumeAttackerEffects();

  const damageDice = body.damageDice ?? [];
  // The sheet attack flow is explicitly two-phase: after phase 1, the client
  // asks the player for every damage die that should be rolled, including crit
  // dice and rule/feature riders. Do not duplicate submitted dice here.
  const diceFaces = damageDice;
  let damage = diceFaces.reduce((s, v) => s + v, 0) + damageBonus;
  damage += rulesResolution.damageBonus;

  // Class feature damage bonuses (Rage +2/3/4, etc.)
  const { activeFeatures: attackerFeatures2, characterLevel: attackerLevel2 } =
    await loadAttackerActiveFeatures(body.attackerId, encounterId);
  const dtype = (chosen.damageType ?? '').toLowerCase();
  damage += computeFeatureDamageBonus(attackerFeatures2, dtype, attackerLevel2, body.targetId);

  // Combine static resistances with feature-granted ones (e.g. Rage resistance)
  const resistances:     string[] = [
    ...(target.damageResistances ?? []),
    ...await loadTargetActiveFeatureResistances(body.targetId, encounterId),
  ];
  const immunities:      string[] = target.damageImmunities      ?? [];
  const vulnerabilities: string[] = target.damageVulnerabilities ?? [];
  if (immunities.includes(dtype)) damage = 0;
  else if (vulnerabilities.includes(dtype)) damage = damage * 2;
  else if (resistances.includes(dtype)) damage = Math.floor(damage / 2);
  damage = Math.max(0, damage);

  let hpTemp = target.hpTemp ?? 0;
  let hpCurrent = target.hpCurrent ?? 0;
  const absorbed = Math.min(hpTemp, damage);
  hpTemp = hpTemp - absorbed;
  hpCurrent = Math.max(0, hpCurrent - (damage - absorbed));

  const shouldDefeat = hpCurrent === 0 && target.type === 'enemy';
  const resetDeathSaves = shouldResetDeathSaves(target.hpCurrent, hpCurrent);

  await query(
    `UPDATE encounter_combatants
       SET hp_current = $1,
           hp_temp = $2,
           is_defeated = CASE WHEN $4::boolean THEN TRUE ELSE is_defeated END,
           ${deathSaveResetCase('$5')}
     WHERE id = $3`,
    [hpCurrent, hpTemp, body.targetId, shouldDefeat, resetDeathSaves]
  );
  await recordDamage({
    encounterId,
    sourceCombatantId: body.attackerId,
    targetCombatantId: body.targetId,
    targetType: target.type,
    amount: damage,
    damageType: chosen.damageType ?? null,
    origin: 'sheet_attack',
    hpBefore: target.hpCurrent ?? null,
    hpAfter: hpCurrent,
    critical: isCritical,
  });
  const syncedCharacterId = await syncLinkedCharacterHpFromCombatant(body.targetId);

  await publish(campaignId, 'combatant.hp_updated', {
    campaignId, encounterId,
    combatantId: body.targetId,
    characterId: syncedCharacterId ?? target.characterId ?? null,
    hpCurrent,
    hpTemp,
    hpMax: target.hpMax,
  });
  if (syncedCharacterId) {
    await publish(campaignId, 'character.resources_updated', {
      campaignId,
      characterId: syncedCharacterId,
    });
  }

  if (hpCurrent === 0 && target.type !== 'enemy') {
    await publish(campaignId, 'combatant.death_save_started', {
      campaignId, encounterId, combatantId: body.targetId,
    });
  }
  if (shouldDefeat) {
    await publish(campaignId, 'combatant.defeated', {
      campaignId, encounterId, combatantId: body.targetId,
    });
    void maybeAutoEndIfAllEnemiesDefeated(campaignId, encounterId);
  }

  if (damage > 0) {
    await maybeTriggerConcentrationCheck(campaignId, encounterId, body.targetId, damage);
  }

  res.json({
    phase: 'resolved',
    hit: true,
    critical: isCritical,
    d20,
    attackTotal,
    targetAc,
    targetEffectiveAc,
    advantage,
    attackId: chosen.id,
    attackName: chosen.name,
    damageType: chosen.damageType ?? null,
    finalDamage: damage,
    attackRollDice,
    attackRollDiceTotal,
    targetCoverAcBonus: rulesResolution.targetCoverAcBonus,
    hpCurrent,
    hpTemp,
    modifierReasons,
    inspirationUsed: attackRoll.inspirationUsed,
    inspirationD20: attackRoll.inspirationD20,
  });
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/concentration-save
router.post('/:encounterId/combatants/:combatantId/concentration-save', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId, combatantId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { roll } = z.object({ roll: z.number().int().min(1).max(20) }).parse(req.body);

  // Get CON save modifier from character sheet + pending DC from concentration
  const { rows: [combatant] } = await query(
    `SELECT ch.id AS "characterId",
            ch.con,
            ch.proficiency_bonus,
            ch.saving_throws,
            ct.spell_name AS "spellName",
            ct.pending_dc AS "pendingDc"
     FROM encounter_combatants ec
     JOIN characters ch ON ec.character_id = ch.id
     LEFT JOIN concentration_tracking ct ON ct.combatant_id = ec.id AND ct.encounter_id = $2 AND ct.is_active = true
     WHERE ec.id = $1`,
    [combatantId, encounterId]
  );

  const conMod = combatant
    ? conSaveModifierFromSheet({
      con: combatant.con,
      proficiency_bonus: combatant.proficiency_bonus,
      saving_throws: combatant.saving_throws,
    })
    : 0;
  const resolvedRoll = await resolveD20WithInspiration({
    campaignId,
    characterId: combatant?.characterId ?? null,
    primaryD20: roll,
    reason: 'Automatic inspiration on concentration save',
    actionContext: {
      campaignId,
      actorUserId: req.user!.userId,
      originatedVia: 'player_action',
    },
  });
  const total = resolvedRoll.d20 + conMod;

  // DC set when concentration_check_required fired after damage.
  const dc = combatant?.pendingDc ?? 10;
  const saved = total >= dc;
  const spellName = combatant?.spellName ?? null;

  if (!saved) {
    await query(
      `UPDATE concentration_tracking SET is_active = false, pending_dc = NULL WHERE combatant_id = $1 AND encounter_id = $2 AND is_active = true`,
      [combatantId, encounterId]
    );
    await publish(campaignId, 'combatant.concentration_changed', { campaignId, encounterId, combatantId, spellName, isActive: false });
  } else {
    await query(
      `UPDATE concentration_tracking SET pending_dc = NULL WHERE combatant_id = $1 AND encounter_id = $2 AND is_active = true`,
      [combatantId, encounterId]
    );
  }

  res.json({
    saved,
    dc,
    totalWithModifier: total,
    spellName,
    concentrationDropped: !saved,
    d20: resolvedRoll.d20,
    inspirationUsed: resolvedRoll.inspirationUsed,
    inspirationD20: resolvedRoll.inspirationD20,
  });
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/use-item
//
// Consumes an item from either the party-shared `party_inventory` table or
// the acting character's on-sheet `characters.inventory` JSONB. Healing items
// let the player roll dice on the client and send `healingDice` (list of face
// values); the endpoint adds the total (bounded by hp_max) and publishes a
// `combatant.hp_updated` event with `changeType='heal'`.
//
// Either `partyItemId` OR `characterItemName` (matched case-insensitive
// against character.inventory[].definition.name) must be supplied.
router.post('/:encounterId/combatants/:combatantId/use-item', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId, combatantId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');
  await assertEncounterActive(encounterId);

  const body = z.object({
    partyItemId:       z.string().uuid().optional(),
    characterItemName: z.string().min(1).optional(),
    healingDice:       z.array(z.number().int().min(1)).optional(),
    targetCombatantId: z.string().uuid().optional(),
    isHealing:         z.boolean().optional(),
  }).parse(req.body);
  if (!body.partyItemId && !body.characterItemName) {
    throw new AppError(400, 'partyItemId or characterItemName is required');
  }

  const { rows: [combatant] } = await query<{
    characterId: string | null;
    type: string;
    ownerUserId: string | null;
  }>(
    `SELECT ec.character_id AS "characterId", ec.type, COALESCE(ch.assigned_user_id, ch.owner_user_id) AS "ownerUserId"
       FROM encounter_combatants ec
       LEFT JOIN characters ch ON ch.id = ec.character_id
      WHERE ec.id = $1 AND ec.encounter_id = $2`,
    [combatantId, encounterId]
  );
  if (!combatant) throw new AppError(404, 'Combatant not found');
  if (role !== 'dm' && combatant.ownerUserId !== req.user!.userId) {
    throw new AppError(403, 'Not your combatant');
  }

  const client = await getClient();
  try {
    await client.query('BEGIN');

    let consumedName = '';
    let detectedHealing = false;

    if (body.partyItemId) {
      const { rows: [item] } = await client.query<{
        id: string; name: string; quantity: number; slug: string | null; description: string | null;
      }>(
        `SELECT id, name, quantity, slug, description FROM party_inventory
          WHERE id = $1 AND campaign_id = $2`,
        [body.partyItemId, campaignId]
      );
      if (!item) throw new AppError(404, 'Party inventory item not found');
      if (item.quantity <= 0) throw new AppError(409, 'Item has zero quantity');
      consumedName = item.name;
      detectedHealing = looksLikeHealing(item.name, item.slug, item.description);

      const nextQty = item.quantity - 1;
      if (nextQty <= 0) {
        await client.query(`DELETE FROM party_inventory WHERE id = $1`, [item.id]);
      } else {
        await client.query(
          `UPDATE party_inventory SET quantity = $1 WHERE id = $2`,
          [nextQty, item.id]
        );
      }
    } else if (body.characterItemName) {
      if (!combatant.characterId) throw new AppError(400, 'Combatant has no character sheet');
      const { rows: [charRow] } = await client.query<{ inventory: unknown }>(
        `SELECT inventory FROM characters WHERE id = $1 FOR UPDATE`,
        [combatant.characterId]
      );
      if (!charRow) throw new AppError(404, 'Character not found');
      const inventory = Array.isArray(charRow.inventory)
        ? (charRow.inventory as Array<Record<string, unknown>>)
        : [];
      const target = body.characterItemName.trim().toLowerCase();
      const idx = inventory.findIndex((entry) => {
        const name = (entry as { definition?: { name?: string }; name?: string }).definition?.name
          ?? (entry as { name?: string }).name;
        return typeof name === 'string' && name.toLowerCase() === target;
      });
      if (idx < 0) throw new AppError(404, `Item "${body.characterItemName}" not on character sheet`);
      const entry = inventory[idx] as { quantity?: number; definition?: { name?: string; description?: string; slug?: string } };
      const qty = typeof entry.quantity === 'number' ? entry.quantity : 1;
      if (qty <= 0) throw new AppError(409, 'Item has zero quantity');
      consumedName = entry.definition?.name ?? body.characterItemName;
      detectedHealing = looksLikeHealing(
        entry.definition?.name ?? null,
        entry.definition?.slug ?? null,
        entry.definition?.description ?? null
      );
      if (qty - 1 <= 0) {
        inventory.splice(idx, 1);
      } else {
        inventory[idx] = { ...entry, quantity: qty - 1 };
      }
      await client.query(
        `UPDATE characters SET inventory = $1::jsonb WHERE id = $2`,
        [JSON.stringify(inventory), combatant.characterId]
      );
    }

    const shouldHeal = body.isHealing ?? detectedHealing;
    let healedAmount = 0;
    let hpAfter: { hpCurrent: number | null; hpMax: number | null; hpTemp: number | null } | null = null;

    if (shouldHeal && body.healingDice && body.healingDice.length > 0) {
      const healTargetId = body.targetCombatantId ?? combatantId;
      const { rows: [targetRow] } = await client.query<{
        id: string; hpCurrent: number | null; hpMax: number | null; hpTemp: number | null;
      }>(
        `SELECT id, hp_current AS "hpCurrent", hp_max AS "hpMax", hp_temp AS "hpTemp"
           FROM encounter_combatants
          WHERE id = $1 AND encounter_id = $2`,
        [healTargetId, encounterId]
      );
      if (!targetRow) throw new AppError(404, 'Heal target not found');

      const healRoll = body.healingDice.reduce((sum, v) => sum + v, 0);
      const hpMax = targetRow.hpMax ?? 0;
      const hpCurrent = targetRow.hpCurrent ?? 0;
      const newHp = hpMax > 0 ? Math.min(hpMax, hpCurrent + healRoll) : hpCurrent + healRoll;
      healedAmount = newHp - hpCurrent;
      const resetDeathSaves = shouldResetDeathSaves(hpCurrent, newHp);

      await client.query(
        `UPDATE encounter_combatants
            SET hp_current = $1,
                ${deathSaveResetCase('$3')}
          WHERE id = $2`,
        [newHp, healTargetId, resetDeathSaves]
      );
      await recordHealing({
        encounterId,
        sourceCombatantId: combatantId,
        targetCombatantId: healTargetId,
        amount: healedAmount,
        origin: 'item',
        hpBefore: targetRow.hpCurrent,
        hpAfter: newHp,
      }, client);

      hpAfter = { hpCurrent: newHp, hpMax, hpTemp: targetRow.hpTemp };

      await publish(campaignId, 'combatant.hp_updated', {
        campaignId,
        encounterId,
        combatantId: healTargetId,
        hpCurrent: newHp,
        hpMax,
        hpTemp: targetRow.hpTemp,
        changeType: 'heal',
        delta: healedAmount,
      });
    }

    await client.query('COMMIT');

    if (body.partyItemId) {
      await publish(campaignId, 'world.inventory_updated', {
        changeType: 'consumed',
        itemId: body.partyItemId,
        name: consumedName,
      });
    } else {
      await publish(campaignId, 'character.inventory_updated', {
        campaignId,
        characterId: combatant.characterId,
        itemName: consumedName,
        changeType: 'consumed',
      });
    }

    await publish(campaignId, 'encounter.item_used', {
      campaignId,
      encounterId,
      combatantId,
      itemName: consumedName,
      healed: healedAmount,
    });

    res.json({
      consumed: consumedName,
      healed: healedAmount,
      hp: hpAfter,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

function looksLikeHealing(
  name: string | null,
  slug: string | null,
  description: string | null,
): boolean {
  const haystack = [name, slug, description]
    .filter((x): x is string => typeof x === 'string' && x.length > 0)
    .map((s) => s.toLowerCase())
    .join(' ');
  if (!haystack) return false;
  if (haystack.includes('potion of healing')) return true;
  if (haystack.includes('potion-of-healing')) return true;
  if (haystack.includes('healing potion')) return true;
  if (haystack.includes('cure wounds')) return true;
  if (/restore\w*\s+\w+\s+hit\s+points/.test(haystack)) return true;
  if (/regains?\s+\w+\s+hit\s+points/.test(haystack)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Shared in-transaction HP helpers (spells, custom actions). Resistances,
// temp HP, defeat, death-save reset and the combat ledger are applied the same
// way for every caller. HP events publish immediately; callers commit.
// ---------------------------------------------------------------------------

async function applyDamageInTx(client: PoolClient, opts: {
  campaignId: string;
  encounterId: string;
  sourceCombatantId: string | null;
  targetId: string;
  amount: number;
  damageType: string;
  origin: HpChangeOrigin;
}): Promise<{ applied: number; defeated: boolean }> {
  const { campaignId, encounterId, targetId, amount, damageType } = opts;
  const { rows: [tgt] } = await client.query<{
    id: string; type: string;
    hpCurrent: number | null; hpMax: number | null; hpTemp: number | null;
    damageResistances: string[] | null;
    damageImmunities: string[] | null;
    damageVulnerabilities: string[] | null;
  }>(
    `SELECT id, type, hp_current AS "hpCurrent", hp_max AS "hpMax", hp_temp AS "hpTemp",
            damage_resistances AS "damageResistances",
            damage_immunities AS "damageImmunities",
            damage_vulnerabilities AS "damageVulnerabilities"
       FROM encounter_combatants WHERE id = $1 AND encounter_id = $2`,
    [targetId, encounterId]
  );
  if (!tgt) return { applied: 0, defeated: false };
  let damage = amount;
  const dtype = damageType.toLowerCase();
  const res = tgt.damageResistances ?? [];
  const imm = tgt.damageImmunities ?? [];
  const vul = tgt.damageVulnerabilities ?? [];
  if (imm.includes(dtype)) damage = 0;
  else if (vul.includes(dtype)) damage = damage * 2;
  else if (res.includes(dtype)) damage = Math.floor(damage / 2);
  damage = Math.max(0, damage);

  let hpTemp = tgt.hpTemp ?? 0;
  let hpCurrent = tgt.hpCurrent ?? 0;
  const absorbed = Math.min(hpTemp, damage);
  hpTemp -= absorbed;
  hpCurrent = Math.max(0, hpCurrent - (damage - absorbed));
  const shouldDefeat = hpCurrent === 0 && tgt.type === 'enemy';
  const resetDeathSaves = shouldResetDeathSaves(tgt.hpCurrent, hpCurrent);
  await client.query(
    `UPDATE encounter_combatants
        SET hp_current = $1, hp_temp = $2,
            is_defeated = CASE WHEN $4::boolean THEN TRUE ELSE is_defeated END,
            ${deathSaveResetCase('$5')}
      WHERE id = $3`,
    [hpCurrent, hpTemp, targetId, shouldDefeat, resetDeathSaves]
  );
  await recordDamage({
    encounterId,
    sourceCombatantId: opts.sourceCombatantId,
    targetCombatantId: targetId,
    targetType: tgt.type,
    amount: damage,
    damageType,
    origin: opts.origin,
    hpBefore: tgt.hpCurrent,
    hpAfter: hpCurrent,
  }, client);
  await publish(campaignId, 'combatant.hp_updated', {
    campaignId, encounterId, combatantId: targetId,
    hpCurrent, hpTemp, hpMax: tgt.hpMax,
    changeType: 'damage', delta: amount,
  });
  if (hpCurrent === 0 && tgt.type !== 'enemy') {
    await publish(campaignId, 'combatant.death_save_started', { campaignId, encounterId, combatantId: targetId });
  }
  if (shouldDefeat) {
    await publish(campaignId, 'combatant.defeated', { campaignId, encounterId, combatantId: targetId });
  }
  if (damage > 0) {
    await maybeTriggerConcentrationCheck(campaignId, encounterId, targetId, damage);
  }
  return { applied: damage, defeated: shouldDefeat };
}

async function applyHealInTx(client: PoolClient, opts: {
  campaignId: string;
  encounterId: string;
  sourceCombatantId: string | null;
  targetId: string;
  amount: number;
  origin: HpChangeOrigin;
}): Promise<number> {
  const { campaignId, encounterId, targetId, amount } = opts;
  const { rows: [tgt] } = await client.query<{
    hpCurrent: number | null; hpMax: number | null; hpTemp: number | null;
  }>(
    `SELECT hp_current AS "hpCurrent", hp_max AS "hpMax", hp_temp AS "hpTemp"
       FROM encounter_combatants WHERE id = $1 AND encounter_id = $2`,
    [targetId, encounterId]
  );
  if (!tgt) return 0;
  const hpMax = tgt.hpMax ?? 0;
  const hpCurrent = tgt.hpCurrent ?? 0;
  const newHp = hpMax > 0 ? Math.min(hpMax, hpCurrent + amount) : hpCurrent + amount;
  const delta = newHp - hpCurrent;
  const resetDeathSaves = shouldResetDeathSaves(hpCurrent, newHp);
  await client.query(
    `UPDATE encounter_combatants
        SET hp_current = $1,
            ${deathSaveResetCase('$3')}
      WHERE id = $2`,
    [newHp, targetId, resetDeathSaves]
  );
  await recordHealing({
    encounterId,
    sourceCombatantId: opts.sourceCombatantId,
    targetCombatantId: targetId,
    amount: delta,
    origin: opts.origin,
    hpBefore: tgt.hpCurrent,
    hpAfter: newHp,
  }, client);
  await publish(campaignId, 'combatant.hp_updated', {
    campaignId, encounterId, combatantId: targetId,
    hpCurrent: newHp, hpMax, hpTemp: tgt.hpTemp,
    changeType: 'heal', delta,
  });
  return delta;
}

async function startConcentrationInTx(
  client: PoolClient,
  combatantId: string,
  encounterId: string,
  spellName: string,
) {
  await client.query(
    `UPDATE concentration_tracking SET is_active = false WHERE combatant_id = $1 AND encounter_id = $2 AND is_active = true`,
    [combatantId, encounterId]
  );
  await client.query(
    `INSERT INTO concentration_tracking (combatant_id, encounter_id, spell_name, is_active)
     VALUES ($1, $2, $3, true)`,
    [combatantId, encounterId, spellName]
  );
}

// POST /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/cast-spell
//
// Consumes a spell slot and (for registered SRD spells) auto-resolves the
// mechanical effect — damage, healing, save-for-half, etc. Unknown spells
// still cast and burn the slot but fall through to a narration-only path.
router.post('/:encounterId/combatants/:combatantId/cast-spell', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId, combatantId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');
  await assertEncounterActive(encounterId);

  const body = z.object({
    spellName:   z.string().min(1),
    slotLevel:   z.number().int().min(0).max(9),
    actionSlot:  z.enum(['action', 'bonus_action']).default('action'),
    targetIds:   z.array(z.string().uuid()).optional(),
    d20FaceValues: z.array(z.number().int().min(1).max(20)).optional(),
    damageDice:    z.array(z.number().int().min(1)).optional(),
    targetSaves:   z.array(z.object({
      targetId: z.string().uuid(),
      roll:     z.number().int().min(1).max(20),
      modifier: z.number().int().default(0),
    })).optional(),
    healingDice:   z.array(z.number().int().min(1)).optional(),
    useConcentration: z.boolean().optional(),
    // Manual resolution for spells not in the SRD registry.
    manualDamage: z.object({
      total:          z.number().int().min(0),
      damageType:     z.string().min(1),
      savedTargetIds: z.array(z.string().uuid()).optional(),
      halfOnSave:     z.boolean().optional().default(true),
    }).optional(),
    manualHeal: z.object({
      total: z.number().int().min(0),
    }).optional(),
  }).parse(req.body);

  const { rows: [combatant] } = await query<{
    characterId: string | null;
    type: string;
    ownerUserId: string | null;
  }>(
    `SELECT ec.character_id AS "characterId", ec.type, COALESCE(ch.assigned_user_id, ch.owner_user_id) AS "ownerUserId"
       FROM encounter_combatants ec
       LEFT JOIN characters ch ON ch.id = ec.character_id
      WHERE ec.id = $1 AND ec.encounter_id = $2`,
    [combatantId, encounterId]
  );
  if (!combatant) throw new AppError(404, 'Combatant not found');
  if (role !== 'dm' && combatant.ownerUserId !== req.user!.userId) {
    throw new AppError(403, 'Not your combatant');
  }
  if (!combatant.characterId) throw new AppError(400, 'Combatant has no character sheet; cast via DM');

  const client = await getClient();
  try {
    await client.query('BEGIN');

    // Read the character sheet we need for slot accounting + spellcasting
    // modifiers. FOR UPDATE prevents concurrent slot writes from this PC.
    const { rows: [character] } = await client.query<{
      id: string;
      level: number | null;
      spells: Array<{ name?: string; level?: number }> | null;
      spellSlots: Record<string, number> | null;
      spellcasting: Array<{ ability?: string; attackBonus?: number; saveDc?: number; dc?: number; mod?: number }> | null;
      abilities: { str?: number; dex?: number; con?: number; int?: number; wis?: number; cha?: number } | null;
      proficiencyBonus: number | null;
    }>(
      `SELECT id,
              level,
              spells,
              spell_slots AS "spellSlots",
              spellcasting,
              jsonb_build_object('str', str, 'dex', dex, 'con', con, 'int', int, 'wis', wis, 'cha', cha) AS abilities,
              proficiency_bonus AS "proficiencyBonus"
         FROM characters WHERE id = $1 FOR UPDATE`,
      [combatant.characterId]
    );
    if (!character) throw new AppError(404, 'Character not found');

    // Consume a slot for leveled spells (cantrips are slot 0 and skip this).
    if (body.slotLevel > 0) {
      const slots = character.spellSlots ?? {};
      const remaining = Number(slots[String(body.slotLevel)] ?? 0);
      if (remaining <= 0) throw new AppError(409, `No level ${body.slotLevel} slots remaining`);
      const nextSlots = { ...slots, [String(body.slotLevel)]: remaining - 1 };
      await client.query(
        `UPDATE characters SET spell_slots = $1::jsonb WHERE id = $2`,
        [JSON.stringify(nextSlots), character.id]
      );
    }

    const resolver = resolveSpell(body.spellName) ?? await resolveSpellFromDb(body.spellName, client);
    const casterLevel = character.level ?? 1;
    // Prefer the character-sheet spellcasting block for attack/save math.
    const sc = (character.spellcasting ?? [])[0];
    const spellAttackBonus = Number(sc?.attackBonus ?? 0);
    const spellSaveDc = Number(sc?.saveDc ?? sc?.dc ?? 8 + (character.proficiencyBonus ?? 2));
    const spellMod = sc?.attackBonus != null
      ? Number(sc.attackBonus) - (character.proficiencyBonus ?? 2)
      : 0;

    const targets = body.targetIds ?? [];
    const damageDiceProvided = body.damageDice ?? [];
    const d20Rolls = body.d20FaceValues ?? [];

    type TargetOutcome = {
      targetId: string;
      hit?: boolean;
      saved?: boolean;
      damage?: number;
      healed?: number;
      critical?: boolean;
      d20?: number;
      inspirationUsed?: boolean;
      inspirationD20?: number | null;
    };
    const outcomes: TargetOutcome[] = [];
    let enemyDefeatedThisCast = false;

    async function applyDamage(targetId: string, amount: number, damageType: string) {
      const result = await applyDamageInTx(client, {
        campaignId, encounterId, sourceCombatantId: combatantId,
        targetId, amount, damageType, origin: 'spell',
      });
      if (result.defeated) enemyDefeatedThisCast = true;
      return result.applied;
    }

    async function applyHeal(targetId: string, amount: number) {
      return applyHealInTx(client, {
        campaignId, encounterId, sourceCombatantId: combatantId,
        targetId, amount, origin: 'spell',
      });
    }

    // Totals entered at the table (physical dice) take precedence over the SRD
    // auto-resolver, which expects individual die faces instead.
    const manualResolution = Boolean(body.manualDamage || body.manualHeal);
    if (resolver && !manualResolution) {
      switch (resolver.kind) {
        case 'attack_roll': {
          const dice = resolver.dice(body.slotLevel, casterLevel);
          let dieIdx = 0;
          for (let i = 0; i < targets.length; i++) {
            const targetId = targets[i];
            const submittedD20 = d20Rolls[i];
            if (submittedD20 === undefined) { outcomes.push({ targetId }); continue; }
            const spellRoll = await resolveD20WithInspiration({
              campaignId,
              characterId: combatant.characterId,
              primaryD20: submittedD20,
              reason: 'Automatic inspiration on spell attack roll',
              actionContext: {
                campaignId,
                actorUserId: req.user!.userId,
                originatedVia: 'player_action',
              },
            });
            const d20 = spellRoll.d20;
            const { rows: [tgt] } = await client.query<{ ac: number | null; charAc: number | null }>(
              `SELECT ec.ac, ch.ac AS "charAc"
                 FROM encounter_combatants ec
                 LEFT JOIN characters ch ON ch.id = ec.character_id
                WHERE ec.id = $1`,
              [targetId]
            );
            const targetAc = tgt?.ac ?? tgt?.charAc ?? null;
            const attackTotal = d20 + spellAttackBonus;
            const critical = d20 === 20;
            const autoMiss = d20 === 1;
            const hit = !autoMiss && (targetAc === null || critical || attackTotal >= targetAc);
            if (!hit) {
              outcomes.push({
                targetId,
                hit: false,
                d20,
                inspirationUsed: spellRoll.inspirationUsed,
                inspirationD20: spellRoll.inspirationD20,
              });
              continue;
            }
            const expected = critical ? dice.count * 2 : dice.count;
            const faces = damageDiceProvided.slice(dieIdx, dieIdx + expected);
            dieIdx += expected;
            const damage = faces.reduce((s, v) => s + v, 0);
            const applied = await applyDamage(targetId, damage, resolver.damageType);
            outcomes.push({
              targetId,
              hit: true,
              critical,
              damage: applied,
              d20,
              inspirationUsed: spellRoll.inspirationUsed,
              inspirationD20: spellRoll.inspirationD20,
            });
          }
          break;
        }
        case 'save_half':
        case 'save_none': {
          const dice = resolver.kind === 'save_half'
            ? resolver.dice(body.slotLevel)
            : resolver.dice(body.slotLevel, casterLevel);
          const faces = damageDiceProvided.slice(0, dice.count);
          const baseDamage = faces.reduce((s, v) => s + v, 0);
          for (const targetId of targets) {
            const saveEntry = body.targetSaves?.find((s) => s.targetId === targetId);
            let saveD20: number | undefined;
            let inspirationUsed = false;
            let inspirationD20: number | null = null;
            if (saveEntry) {
              const { rows: [targetCharacter] } = await client.query<{ characterId: string | null }>(
                `SELECT character_id AS "characterId"
                   FROM encounter_combatants
                  WHERE id = $1 AND encounter_id = $2`,
                [targetId, encounterId]
              );
              const saveRoll = await resolveD20WithInspiration({
                campaignId,
                characterId: targetCharacter?.characterId,
                primaryD20: saveEntry.roll,
                reason: 'Automatic inspiration on saving throw',
                actionContext: {
                  campaignId,
                  actorUserId: req.user!.userId,
                  originatedVia: 'player_action',
                },
              });
              saveD20 = saveRoll.d20;
              inspirationUsed = saveRoll.inspirationUsed;
              inspirationD20 = saveRoll.inspirationD20;
            }
            const saved = saveEntry ? ((saveD20 ?? saveEntry.roll) + saveEntry.modifier) >= spellSaveDc : false;
            let amount = baseDamage;
            if (saved) amount = resolver.kind === 'save_half' ? Math.floor(baseDamage / 2) : 0;
            const applied = await applyDamage(targetId, amount, resolver.damageType);
            outcomes.push({ targetId, saved, damage: applied, d20: saveD20, inspirationUsed, inspirationD20 });
          }
          break;
        }
        case 'auto_hit': {
          // Each entry in targets is one dart aimed at that creature (IDs may repeat
          // when a player assigns multiple darts to the same target). damageDice is
          // one face value per dart, index-aligned with targets.
          for (let i = 0; i < targets.length; i++) {
            const targetId = targets[i];
            const faceValue = damageDiceProvided[i];
            if (faceValue === undefined) { outcomes.push({ targetId }); continue; }
            const amount = faceValue + (resolver.perDartBonus ?? 0);
            const applied = await applyDamage(targetId, amount, resolver.damageType);
            outcomes.push({ targetId, hit: true, damage: applied });
          }
          break;
        }
        case 'heal': {
          const dice = resolver.dice(body.slotLevel);
          const healFaces = body.healingDice ?? damageDiceProvided.slice(0, dice.count);
          const base = healFaces.reduce((s, v) => s + v, 0) + (resolver.addsSpellMod ? spellMod : 0);
          for (const targetId of targets) {
            const delta = await applyHeal(targetId, base);
            outcomes.push({ targetId, healed: delta });
          }
          break;
        }
        case 'narration_only':
          break;
      }
    } else if (body.manualDamage && body.targetIds && body.targetIds.length > 0) {
      // Manually-entered damage total (or no SRD resolver) — apply to each target.
      const { total, damageType, savedTargetIds = [], halfOnSave } = body.manualDamage;
      for (const targetId of body.targetIds) {
        const saved = savedTargetIds.includes(targetId);
        const amount = saved ? (halfOnSave ? Math.floor(total / 2) : 0) : total;
        const applied = await applyDamage(targetId, amount, damageType);
        outcomes.push({ targetId, saved, damage: applied });
      }
    } else if (body.manualHeal && body.targetIds && body.targetIds.length > 0) {
      for (const targetId of body.targetIds) {
        const delta = await applyHeal(targetId, body.manualHeal.total);
        outcomes.push({ targetId, healed: delta });
      }
    }


    // Optional: start concentration tracking if the caller flagged it.
    if (body.useConcentration) {
      await startConcentrationInTx(client, combatantId, encounterId, body.spellName);
    }

    await client.query('COMMIT');

    if (enemyDefeatedThisCast) {
      void maybeAutoEndIfAllEnemiesDefeated(campaignId, encounterId);
    }

    // Notify all clients that this character's resources changed so the
    // character sheet refreshes its spell slot pips in real time.
    if (body.slotLevel > 0) {
      await publish(campaignId, 'character.resources_updated', {
        campaignId,
        characterId: combatant.characterId,
      });
    }

    // Mark the action economy slot consumed so the UI disables further actions.
    const slotCol = body.actionSlot === 'bonus_action' ? 'bonus_action_used' : 'action_used';
    await query(
      `UPDATE encounter_combatants SET ${slotCol} = TRUE WHERE id = $1`,
      [combatantId]
    );
    await publish(campaignId, 'combatant.action_used', {
      campaignId, encounterId, combatantId, slot: body.actionSlot,
    });

    if (body.useConcentration) {
      await publish(campaignId, 'combatant.concentration_changed', {
        campaignId, encounterId, combatantId, spellName: body.spellName, isActive: true,
      });
    }

    await publish(campaignId, 'encounter.spell_cast', {
      campaignId,
      encounterId,
      casterId: combatantId,
      spellName: body.spellName,
      slotLevel: body.slotLevel,
      resolver: manualResolution ? 'manual' : (resolver?.kind ?? 'narration_only'),
      outcomes,
    });

    await emitTimelineEvent({
      campaignId,
      category: 'combat',
      eventType: 'spell_cast',
      actor: { userId: req.user!.userId, combatantId },
      visibility: 'public',
      originatedVia: 'player_action',
      summary: `Cast ${body.spellName}${body.slotLevel ? ` (lvl ${body.slotLevel})` : ''}.`,
      data: {
        encounterId,
        spellName: body.spellName,
        slotLevel: body.slotLevel,
        resolver: manualResolution ? 'manual' : (resolver?.kind ?? 'narration_only'),
        targets,
        outcomes,
        concentration: !!body.useConcentration,
      },
      refs: [
        { entityType: 'spell', entityId: combatantId, label: body.spellName },
        ...targets.map((targetId: string) => ({
          entityType: 'combatant' as const,
          entityId: targetId,
        })),
      ],
    });

    res.json({
      spellName: body.spellName,
      slotLevel: body.slotLevel,
      resolver: manualResolution ? 'manual' : (resolver?.kind ?? 'narration_only'),
      outcomes,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/custom-actions/:actionId/use
//
// Uses a DM-authored custom action from the character's profile. Atomically
// checks + spends the action/bonus action, limited uses and (for spells) a
// slot, then applies the effect:
//   attack  — damage was already applied hit-by-hit via /attacks; this call
//             only spends resources and logs the action
//   save    — damageTotal to each target; saved targets take half (or none)
//   heal    — healTotal to each target (self when the action is self-only)
//   utility — nothing to apply; spends resources and logs
router.post('/:encounterId/combatants/:combatantId/custom-actions/:actionId/use', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId, combatantId, actionId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');
  await assertEncounterActive(encounterId);

  const body = z.object({
    targets: z.array(z.object({
      targetId: z.string().uuid(),
      saved:    z.boolean().optional(),
    })).max(50).optional().default([]),
    damageTotal: z.number().int().min(0).max(1000).optional(),
    damageType:  z.string().trim().max(30).optional(),
    healTotal:   z.number().int().min(0).max(1000).optional(),
    slotLevel:   z.number().int().min(0).max(9).optional(),
  }).parse(req.body);

  const { rows: [combatant] } = await query<{
    characterId: string | null;
    name: string;
    ownerUserId: string | null;
  }>(
    `SELECT ec.character_id AS "characterId", ec.name,
            COALESCE(ch.assigned_user_id, ch.owner_user_id) AS "ownerUserId"
       FROM encounter_combatants ec
       LEFT JOIN characters ch ON ch.id = ec.character_id
      WHERE ec.id = $1 AND ec.encounter_id = $2`,
    [combatantId, encounterId]
  );
  if (!combatant) throw new AppError(404, 'Combatant not found');
  if (!combatant.characterId) throw new AppError(400, 'Combatant has no character sheet');
  if (role !== 'dm' && combatant.ownerUserId !== req.user!.userId) {
    throw new AppError(403, 'Not your combatant');
  }

  type Outcome = { targetId: string; damage?: number; healed?: number; saved?: boolean };
  const outcomes: Outcome[] = [];
  let enemyDefeated = false;
  let spentSlotLevel = 0;
  let usesRemaining: number | null = null;
  let action: NonNullable<Awaited<ReturnType<typeof loadCustomActionForUpdate>>>;

  const client = await getClient();
  try {
    await client.query('BEGIN');

    const { rows: [state] } = await client.query<{
      actionUsed: boolean; bonusActionUsed: boolean; round: number;
    }>(
      `SELECT ec.action_used AS "actionUsed", ec.bonus_action_used AS "bonusActionUsed",
              e.current_round AS round
         FROM encounter_combatants ec
         JOIN encounters e ON e.id = ec.encounter_id
        WHERE ec.id = $1 AND ec.encounter_id = $2
        FOR UPDATE OF ec`,
      [combatantId, encounterId]
    );
    if (!state) throw new AppError(404, 'Combatant not found');

    const loaded = await loadCustomActionForUpdate(client, actionId, combatant.characterId);
    if (!loaded) throw new AppError(404, 'Custom action not found');
    action = loaded;

    const isBonus = action.actionSlot === 'bonus_action';
    if (isBonus ? state.bonusActionUsed : state.actionUsed) {
      throw new AppError(409, `${isBonus ? 'Bonus action' : 'Action'} already used this turn`);
    }

    // Limited uses
    if (action.usesMax !== null) {
      const remaining = action.usesRemaining ?? 0;
      if (remaining <= 0) throw new AppError(409, `No uses of ${action.name} remaining`);
      usesRemaining = remaining - 1;
      await client.query(
        `UPDATE character_custom_actions SET uses_remaining = $1, updated_at = NOW() WHERE id = $2`,
        [usesRemaining, action.id]
      );
    }

    // Spell slot (cantrips and non-spells are free)
    const spellLevel = action.spellName ? (action.spellLevel ?? 0) : 0;
    if (spellLevel > 0) {
      const slotLevel = body.slotLevel ?? spellLevel;
      if (slotLevel < spellLevel) {
        throw new AppError(400, `${action.spellName} needs at least a level ${spellLevel} slot`);
      }
      const { rows: [ch] } = await client.query<{ spellSlots: Record<string, number> | null }>(
        `SELECT spell_slots AS "spellSlots" FROM characters WHERE id = $1 FOR UPDATE`,
        [combatant.characterId]
      );
      const slots = ch?.spellSlots ?? {};
      const left = Number(slots[String(slotLevel)] ?? 0);
      if (left <= 0) throw new AppError(409, `No level ${slotLevel} slots remaining`);
      await client.query(
        `UPDATE characters SET spell_slots = $1::jsonb, updated_at = NOW() WHERE id = $2`,
        [JSON.stringify({ ...slots, [String(slotLevel)]: left - 1 }), combatant.characterId]
      );
      spentSlotLevel = slotLevel;
    }

    // Effect
    if (action.effect === 'save') {
      if (body.damageTotal === undefined) throw new AppError(400, 'damageTotal is required');
      if (body.targets.length === 0) throw new AppError(400, 'Choose at least one target');
      const damageType = (body.damageType ?? action.damageType ?? '').toLowerCase();
      for (const t of body.targets) {
        const saved = t.saved === true;
        const amount = saved ? (action.halfOnSave ? Math.floor(body.damageTotal / 2) : 0) : body.damageTotal;
        const result = await applyDamageInTx(client, {
          campaignId, encounterId, sourceCombatantId: combatantId,
          targetId: t.targetId, amount, damageType, origin: 'custom_action',
        });
        if (result.defeated) enemyDefeated = true;
        outcomes.push({ targetId: t.targetId, saved, damage: result.applied });
      }
    } else if (action.effect === 'heal') {
      if (body.healTotal === undefined) throw new AppError(400, 'healTotal is required');
      const targetIds = action.selfOnly || body.targets.length === 0
        ? [combatantId]
        : body.targets.map((t) => t.targetId);
      for (const targetId of targetIds) {
        const healed = await applyHealInTx(client, {
          campaignId, encounterId, sourceCombatantId: combatantId,
          targetId, amount: body.healTotal, origin: 'custom_action',
        });
        outcomes.push({ targetId, healed });
      }
    }

    if (action.spellName && action.concentration) {
      await startConcentrationInTx(client, combatantId, encounterId, action.spellName);
    }

    // Spend the action / bonus action and log it in the turn's action list.
    await client.query(
      `UPDATE encounter_combatants SET ${isBonus ? 'bonus_action_used' : 'action_used'} = TRUE WHERE id = $1`,
      [combatantId]
    );
    const { rows: [turn] } = await client.query<{ turnIndex: number }>(
      `SELECT COUNT(*)::int AS "turnIndex" FROM encounter_turn_actions
        WHERE encounter_id = $1 AND round_number = $2 AND combatant_id = $3`,
      [encounterId, state.round, combatantId]
    );
    await client.query(
      `INSERT INTO encounter_turn_actions
         (encounter_id, combatant_id, round_number, turn_index, action_slot, action_kind, payload)
       VALUES ($1, $2, $3, $4, $5, 'custom_action', $6::jsonb)`,
      [encounterId, combatantId, state.round, turn?.turnIndex ?? 0, action.actionSlot,
       JSON.stringify({ customActionId: action.id, name: action.name, effect: action.effect, outcomes })]
    );

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  res.json({
    actionId: action.id,
    name: action.name,
    effect: action.effect,
    slotLevel: spentSlotLevel,
    usesRemaining,
    outcomes,
  });

  // Side effects after responding: a failure here must not look like the
  // action failed (resources and HP are already committed).
  try {
    if (enemyDefeated) void maybeAutoEndIfAllEnemiesDefeated(campaignId, encounterId);

    await publish(campaignId, 'combatant.action_used', {
      campaignId, encounterId, combatantId, slot: action.actionSlot,
    });
    if (action.usesMax !== null || spentSlotLevel > 0) {
      await publish(campaignId, 'character.resources_updated', {
        campaignId, characterId: combatant.characterId,
      });
    }
    if (action.spellName && action.concentration) {
      await publish(campaignId, 'combatant.concentration_changed', {
        campaignId, encounterId, combatantId, spellName: action.spellName, isActive: true,
      });
    }

    const slotLabel = action.actionSlot === 'bonus_action' ? 'bonus action' : 'action';
    const verb = action.spellName ? 'cast' : 'used';
    const label = action.spellName && action.spellName !== action.name
      ? `${action.name} (${action.spellName})`
      : action.name;
    const totalDamage = outcomes.reduce((sum, o) => sum + (o.damage ?? 0), 0);
    const totalHealed = outcomes.reduce((sum, o) => sum + (o.healed ?? 0), 0);
    const detail = totalDamage > 0
      ? ` — ${totalDamage} damage`
      : totalHealed > 0 ? ` — healed ${totalHealed}` : '';
    await emitTimelineEvent({
      campaignId,
      category: 'combat',
      eventType: action.spellName ? 'spell_cast' : 'custom_action',
      actor: { userId: req.user!.userId, combatantId },
      visibility: 'public',
      originatedVia: 'player_action',
      summary: `${combatant.name} ${verb} ${label}${spentSlotLevel ? ` (lvl ${spentSlotLevel})` : ''} as a ${slotLabel}${detail}.`,
      data: {
        encounterId,
        customActionId: action.id,
        name: action.name,
        effect: action.effect,
        actionSlot: action.actionSlot,
        ...(action.spellName ? { spellName: action.spellName, slotLevel: spentSlotLevel, resolver: 'custom_action' } : {}),
        targets: outcomes.map((o) => o.targetId),
        outcomes,
      },
      refs: [
        { entityType: 'combatant', entityId: combatantId },
        ...outcomes
          .filter((o) => o.targetId !== combatantId)
          .map((o) => ({ entityType: 'combatant' as const, entityId: o.targetId })),
      ],
    });
  } catch (err) {
    console.error('[custom-action] post-commit side effects failed:', err);
  }
});

export default router;
