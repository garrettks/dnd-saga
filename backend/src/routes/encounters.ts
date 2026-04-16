import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query, getClient } from '../db/client';
import { assertRole } from './campaigns';
import { publish } from '../events';

const router = Router({ mergeParams: true });

// POST /v1/campaigns/:campaignId/encounters
router.post('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const { name, sessionId } = z.object({
    name: z.string().max(100).optional(),
    sessionId: z.string().uuid(),
  }).parse(req.body);

  const { rows: [encounter] } = await query(
    `INSERT INTO encounters (campaign_id, session_id, name, status, current_round)
     VALUES ($1,$2,$3,'active',1)
     RETURNING id AS "encounterId", name, status, current_round AS "round", session_id AS "sessionId"`,
    [campaignId, sessionId, name ?? null]
  );

  await query(
    `UPDATE campaigns SET active_encounter_id = $1, current_mode = 'combat' WHERE id = $2`,
    [encounter.encounterId, campaignId]
  );

  await publish(campaignId, 'encounter.started', { encounterId: encounter.encounterId, name, sessionId });
  res.status(201).json(encounter);
});

// GET /v1/campaigns/:campaignId/encounters
router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');

  const { rows } = await query(
    role === 'dm'
      ? `SELECT id AS "encounterId", name, session_id AS "sessionId", status, current_round AS "round", started_at AS "startedAt", ended_at AS "endedAt"
         FROM encounters WHERE campaign_id = $1 ORDER BY started_at DESC`
      : `SELECT id AS "encounterId", name, session_id AS "sessionId", status, current_round AS "round", started_at AS "startedAt"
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
    `SELECT id AS "encounterId", name, status, current_round AS "round",
            current_turn_combatant_id AS "currentTurnCombatantId", started_at AS "startedAt"
     FROM encounters WHERE id = $1 AND campaign_id = $2`,
    [encounterId, campaignId]
  );
  if (!encounter) throw new AppError(404, 'Encounter not found');

  const { rows: combatants } = await query(
    `SELECT id AS "combatantId", character_id AS "characterId", type, name,
            hp_current AS "hpCurrent", hp_max AS "hpMax", hp_temp AS "hpTemp",
            initiative, turn_order AS "turnOrder", is_defeated AS "isDefeated",
            death_save_successes AS "deathSaveSuccesses", death_save_failures AS "deathSaveFailures",
            is_stable AS "isStable"
     FROM encounter_combatants WHERE encounter_id = $1 ORDER BY turn_order NULLS LAST, initiative DESC NULLS LAST`,
    [encounterId]
  );

  // Redact enemy HP for players
  const sanitized = role === 'dm'
    ? combatants
    : combatants.map((c) => c.type === 'enemy' ? { ...c, hpCurrent: null, hpMax: null, hpTemp: null } : c);

  res.json({ ...encounter, combatants: sanitized });
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/end
router.post('/:encounterId/end', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const client = await getClient();
  try {
    await client.query('BEGIN');
    const { rows: [encounter] } = await client.query(
      `UPDATE encounters SET status = 'ended', ended_at = NOW()
       WHERE id = $1 AND campaign_id = $2 AND status = 'active'
       RETURNING id AS "encounterId", ended_at AS "endedAt"`,
      [encounterId, campaignId]
    );
    if (!encounter) throw new AppError(404, 'Active encounter not found');

    // Drop all concentration
    await client.query(
      `UPDATE concentration_tracking SET is_active = false WHERE encounter_id = $1 AND is_active = true`,
      [encounterId]
    );

    // Clear active encounter from campaign
    await client.query(
      `UPDATE campaigns SET active_encounter_id = NULL, current_mode = 'exploration' WHERE id = $1`,
      [campaignId]
    );

    await client.query('COMMIT');
    await publish(campaignId, 'encounter.ended', { encounterId, endedAt: encounter.endedAt });
    res.json({ ...encounter, status: 'ended' });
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
    name:                   z.string().max(100).optional(),
    hpMax:                  z.number().int().min(1).optional(),
    ac:                     z.number().int().optional(),
    initiativeModifier:     z.number().int().optional(),
    damageResistances:      z.array(z.string()).optional(),
    damageImmunities:       z.array(z.string()).optional(),
    damageVulnerabilities:  z.array(z.string()).optional(),
  }).parse(req.body);

  if (role !== 'dm' && body.type !== 'player_character') throw new AppError(403, 'Players can only add themselves');

  let name = body.name;
  let hpMax = body.hpMax;
  let ac = body.ac;
  if (body.characterId && !name) {
    const { rows: [ch] } = await query(
      `SELECT name, hp_max, ac FROM characters WHERE id = $1`,
      [body.characterId]
    );
    if (ch) { name = ch.name; hpMax = hpMax ?? ch.hp_max; ac = ac ?? ch.ac; }
  }
  if (!name) throw new AppError(400, 'name required');

  const { rows: [combatant] } = await query(
    `INSERT INTO encounter_combatants
       (encounter_id, character_id, type, name, hp_current, hp_max, ac, initiative_modifier,
        damage_resistances, damage_immunities, damage_vulnerabilities)
     VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8,$9,$10)
     RETURNING id AS "combatantId", name, type, hp_current AS "hpCurrent", hp_max AS "hpMax", ac`,
    [
      encounterId, body.characterId ?? null, body.type, name, hpMax ?? null,
      ac ?? null, body.initiativeModifier ?? 0,
      body.damageResistances     ?? [],
      body.damageImmunities      ?? [],
      body.damageVulnerabilities ?? [],
    ]
  );

  await publish(campaignId, 'encounter.combatant_added', { combatant });
  res.status(201).json(combatant);
});

// DELETE /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId
router.delete('/:encounterId/combatants/:combatantId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId, combatantId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  await query(`DELETE FROM encounter_combatants WHERE id = $1 AND encounter_id = $2`, [combatantId, encounterId]);
  await publish(campaignId, 'encounter.combatant_removed', { combatantId });
  res.status(204).send();
});

// PATCH /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/initiative
router.patch('/:encounterId/combatants/:combatantId/initiative', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId, combatantId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');
  const { initiative } = z.object({ initiative: z.number().int() }).parse(req.body);

  if (role !== 'dm') {
    // Players can only set their own combatant's initiative
    const { rows: [c] } = await query(
      `SELECT ec.id FROM encounter_combatants ec
       JOIN characters ch ON ec.character_id = ch.id
       WHERE ec.id = $1 AND ch.owner_user_id = $2`,
      [combatantId, req.user!.userId]
    );
    if (!c) throw new AppError(403, 'Cannot set initiative for this combatant');
  }

  await query(
    `UPDATE encounter_combatants SET initiative = $1 WHERE id = $2 AND encounter_id = $3`,
    [initiative, combatantId, encounterId]
  );

  // Re-sort turn order by initiative DESC (ties keep existing order)
  await query(
    `UPDATE encounter_combatants ec SET turn_order = sub.rn
     FROM (SELECT id, ROW_NUMBER() OVER (ORDER BY initiative DESC NULLS LAST) AS rn
           FROM encounter_combatants WHERE encounter_id = $1) sub
     WHERE ec.id = sub.id`,
    [encounterId]
  );

  await publish(campaignId, 'encounter.initiative_set', { combatantId, initiative });
  res.status(204).send();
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

  await publish(campaignId, 'encounter.turn_order_updated', { order });
  res.status(204).send();
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/turn/next
router.post('/:encounterId/turn/next', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');

  const { rows: [encounter] } = await query(
    `SELECT current_turn_combatant_id AS "currentId", current_round AS "round"
     FROM encounters WHERE id = $1`,
    [encounterId]
  );
  if (!encounter) throw new AppError(404, 'Encounter not found');

  // Players can only advance if it's their turn
  if (role !== 'dm' && encounter.currentId) {
    const { rows: [c] } = await query(
      `SELECT ec.id FROM encounter_combatants ec JOIN characters ch ON ec.character_id = ch.id
       WHERE ec.id = $1 AND ch.owner_user_id = $2`,
      [encounter.currentId, req.user!.userId]
    );
    if (!c) throw new AppError(403, 'Not your turn');
  }

  // Find next combatant in turn order
  const { rows: combatants } = await query(
    `SELECT id, turn_order FROM encounter_combatants
     WHERE encounter_id = $1 AND is_defeated = false ORDER BY turn_order NULLS LAST`,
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

  // Decrement condition durations and remove expired
  await query(
    `DELETE FROM combatant_conditions
     WHERE encounter_id = $1 AND expires_at_round IS NOT NULL AND expires_at_round <= $2`,
    [encounterId, newRound]
  );

  await publish(campaignId, 'encounter.turn_advanced', {
    round: updated.round,
    currentTurnCombatantId: updated.currentTurnCombatantId,
    turnIndex: nextIdx,
  });

  res.json({ ...updated, turnIndex: nextIdx });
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
      `SELECT 1 FROM characters WHERE id = $1 AND owner_user_id = $2`,
      [combatant.character_id, req.user!.userId]
    );
    if (!owns) throw new AppError(403, 'Not your combatant');
  }

  const hpMax = body.hpMax ?? combatant.hp_max;
  const hpCurrent = body.hpCurrent !== undefined
    ? Math.max(0, Math.min(body.hpCurrent, hpMax))
    : combatant.hp_current;

  const { rows: [updated] } = await query(
    `UPDATE encounter_combatants
     SET hp_current = $1, hp_temp = COALESCE($2, hp_temp), hp_max = $3
     WHERE id = $4
     RETURNING hp_current AS "hpCurrent", hp_max AS "hpMax", hp_temp AS "hpTemp"`,
    [hpCurrent, body.hpTemp ?? null, hpMax, combatantId]
  );

  await publish(campaignId, 'combatant.hp_updated', { combatantId, ...updated });

  if (hpCurrent === 0) {
    await publish(campaignId, 'combatant.death_save_started', { combatantId });
  }

  res.json(updated);
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/death-save
router.post('/:encounterId/combatants/:combatantId/death-save', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId, combatantId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { roll } = z.object({ roll: z.number().int().min(1).max(20) }).parse(req.body);

  const { rows: [c] } = await query(
    `SELECT death_save_successes AS successes, death_save_failures AS failures
     FROM encounter_combatants WHERE id = $1 AND encounter_id = $2`,
    [combatantId, encounterId]
  );
  if (!c) throw new AppError(404, 'Combatant not found');

  let { successes, failures } = c;
  let hpCurrent: number | null = null;
  let isStable = false;
  let isDead = false;

  if (roll === 20) {
    // Natural 20: restored to 1 HP
    isStable = true;
    hpCurrent = 1;
    await query(
      `UPDATE encounter_combatants SET hp_current = 1, is_stable = true, death_save_successes = 0, death_save_failures = 0
       WHERE id = $1`,
      [combatantId]
    );
  } else if (roll === 1) {
    failures = Math.min(failures + 2, 3);
    if (failures >= 3) isDead = true;
    await query(
      `UPDATE encounter_combatants SET death_save_failures = $1, is_dead = $2 WHERE id = $3`,
      [failures, isDead, combatantId]
    );
  } else if (roll >= 10) {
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
      `UPDATE encounter_combatants SET death_save_failures = $1, is_dead = $2 WHERE id = $3`,
      [failures, isDead, combatantId]
    );
  }

  const result = { successes, failures, isStable, isDead, hpCurrent };
  await publish(campaignId, 'combatant.death_save_recorded', { combatantId, ...result });
  if (isDead) {
    // TODO: publish DM alert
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

  await publish(campaignId, 'combatant.condition_applied', { combatantId, condition, durationRounds });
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
  await publish(campaignId, 'combatant.condition_removed', { combatantId, condition: conditionName });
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

  await publish(campaignId, 'combatant.concentration_changed', { combatantId, spellName, isActive: true });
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
  await publish(campaignId, 'combatant.concentration_changed', { combatantId, isActive: false });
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
    damageDice:    z.array(z.number().int().min(1)),           // individual die face values
    damageBonus:   z.number().int().default(0),
    damageType:    z.string().optional(),
    attackBonus:   z.number().int().default(0),
    advantage:     z.enum(['none', 'advantage', 'disadvantage']).default('none'),
  }).parse(req.body);

  // Load target to get AC and damage modifier columns
  const { rows: [target] } = await query(
    `SELECT ec.id, ec.type, ec.hp_current AS "hpCurrent", ec.hp_max AS "hpMax",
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

  // Resolve final d20 value applying advantage / disadvantage
  let d20: number = body.d20FaceValue;
  if (body.advantage !== 'none' && body.d20FaceValue2 !== undefined) {
    d20 = body.advantage === 'advantage'
      ? Math.max(body.d20FaceValue, body.d20FaceValue2)
      : Math.min(body.d20FaceValue, body.d20FaceValue2);
  }

  const attackTotal = d20 + body.attackBonus;
  const isCritical = d20 === 20;
  const isHit = targetAc === null || isCritical || attackTotal >= targetAc;

  if (!isHit) {
    await publish(campaignId, 'encounter.attack_missed', {
      encounterId, attackerId: body.attackerId, targetId: body.targetId,
      d20, attackTotal, targetAc,
    });
    return res.json({ hit: false, d20, attackTotal, targetAc });
  }

  // Compute raw damage
  const diceFaces = isCritical
    ? [...body.damageDice, ...body.damageDice]  // double dice on crit
    : body.damageDice;
  let damage = diceFaces.reduce((s, v) => s + v, 0) + body.damageBonus;

  // Apply damage modifiers based on type
  const dtype = (body.damageType ?? '').toLowerCase();
  const resistances:     string[] = target.damageResistances     ?? [];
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

  await query(
    `UPDATE encounter_combatants SET hp_current = $1, hp_temp = $2 WHERE id = $3`,
    [hpCurrent, hpTemp, body.targetId]
  );

  await publish(campaignId, 'combatant.hp_updated', {
    combatantId: body.targetId, hpCurrent, hpTemp, hpMax: target.hpMax,
  });

  if (hpCurrent === 0 && target.type !== 'enemy') {
    await publish(campaignId, 'combatant.death_save_started', { combatantId: body.targetId });
  }

  res.json({
    hit: true, critical: isCritical, d20, attackTotal, targetAc,
    rawDamage: diceFaces.reduce((s, v) => s + v, 0) + body.damageBonus,
    finalDamage: damage, damageType: body.damageType ?? null,
    hpCurrent, hpTemp,
  });
});

// POST /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/concentration-save
router.post('/:encounterId/combatants/:combatantId/concentration-save', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, encounterId, combatantId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { roll } = z.object({ roll: z.number().int().min(1).max(20) }).parse(req.body);

  // Get CON save modifier from character sheet
  const { rows: [combatant] } = await query(
    `SELECT ch.con, ch.proficiency_bonus, ch.saving_throws,
            ct.spell_name AS "spellName"
     FROM encounter_combatants ec
     JOIN characters ch ON ec.character_id = ch.id
     LEFT JOIN concentration_tracking ct ON ct.combatant_id = ec.id AND ct.encounter_id = $2 AND ct.is_active = true
     WHERE ec.id = $1`,
    [combatantId, encounterId]
  );

  // Simplified CON save: (CON - 10) / 2 rounded down
  const conMod = combatant ? Math.floor((combatant.con - 10) / 2) : 0;
  const total = roll + conMod;

  // DC was stored when concentration_check_required was published — re-derive from damage
  // For now, use DC 10 as baseline (minimum). TODO: pass dc from event or session context
  const dc = 10;
  const saved = total >= dc;
  const spellName = combatant?.spellName ?? null;

  if (!saved) {
    await query(
      `UPDATE concentration_tracking SET is_active = false WHERE combatant_id = $1 AND encounter_id = $2 AND is_active = true`,
      [combatantId, encounterId]
    );
    await publish(campaignId, 'combatant.concentration_changed', { combatantId, spellName, isActive: false });
  }

  res.json({ saved, dc, totalWithModifier: total, spellName, concentrationDropped: !saved });
});

export default router;
