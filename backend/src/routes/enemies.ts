import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';

const router = Router({ mergeParams: true });

const SavedEnemySchema = z.object({
  name: z.string().min(1).max(100),
  hpMax: z.number().int().min(1),
  ac: z.number().int().min(0),
  initiativeModifier: z.number().int().default(0),
  speed: z.string().max(50).optional(),
  creatureType: z.string().max(50).optional(),
  cr: z.string().max(20).optional(),
  damageResistances: z.array(z.string()).optional(),
  damageImmunities: z.array(z.string()).optional(),
  damageVulnerabilities: z.array(z.string()).optional(),
  legendaryResistance: z.number().int().min(0).max(10).default(0),
  profile: z.record(z.unknown()).optional(),
  perceptionDc: z.number().int().min(1).max(40).nullable().optional(),
});

// GET /v1/campaigns/:campaignId/enemies
router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { rows } = await query(
    `SELECT id AS "enemyId", name,
            hp_max AS "hpMax", ac, initiative_modifier AS "initiativeModifier",
            speed, creature_type AS "creatureType", cr,
            damage_resistances AS "damageResistances",
            damage_immunities AS "damageImmunities",
            damage_vulnerabilities AS "damageVulnerabilities",
            legendary_resistance AS "legendaryResistance",
            profile, perception_dc AS "perceptionDc",
            created_at AS "createdAt", updated_at AS "updatedAt"
     FROM campaign_saved_enemies
     WHERE campaign_id = $1
     ORDER BY created_at DESC`,
    [campaignId]
  );
  res.json(rows);
});

// POST /v1/campaigns/:campaignId/enemies
router.post('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const body = SavedEnemySchema.parse(req.body);
  const { rows: [enemy] } = await query(
    `INSERT INTO campaign_saved_enemies (
       campaign_id, name, hp_max, ac, initiative_modifier, speed, creature_type, cr,
       damage_resistances, damage_immunities, damage_vulnerabilities, legendary_resistance,
       profile, perception_dc
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     RETURNING id AS "enemyId", name,
               hp_max AS "hpMax", ac, initiative_modifier AS "initiativeModifier",
               speed, creature_type AS "creatureType", cr,
               damage_resistances AS "damageResistances",
               damage_immunities AS "damageImmunities",
               damage_vulnerabilities AS "damageVulnerabilities",
               legendary_resistance AS "legendaryResistance",
               profile, perception_dc AS "perceptionDc",
               created_at AS "createdAt", updated_at AS "updatedAt"`,
    [
      campaignId,
      body.name,
      body.hpMax,
      body.ac,
      body.initiativeModifier,
      body.speed ?? null,
      body.creatureType ?? null,
      body.cr ?? null,
      body.damageResistances ?? [],
      body.damageImmunities ?? [],
      body.damageVulnerabilities ?? [],
      body.legendaryResistance,
      body.profile ?? {},
      body.perceptionDc ?? null,
    ]
  );

  res.status(201).json(enemy);
});

// PATCH /v1/campaigns/:campaignId/enemies/:enemyId
router.patch('/:enemyId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, enemyId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const body = SavedEnemySchema.partial().parse(req.body);
  const sets: string[] = ['updated_at = NOW()'];
  const values: unknown[] = [];
  let i = 1;
  if (body.name !== undefined) { sets.push(`name = $${i++}`); values.push(body.name); }
  if (body.hpMax !== undefined) { sets.push(`hp_max = $${i++}`); values.push(body.hpMax); }
  if (body.ac !== undefined) { sets.push(`ac = $${i++}`); values.push(body.ac); }
  if (body.initiativeModifier !== undefined) { sets.push(`initiative_modifier = $${i++}`); values.push(body.initiativeModifier); }
  if (body.speed !== undefined) { sets.push(`speed = $${i++}`); values.push(body.speed); }
  if (body.creatureType !== undefined) { sets.push(`creature_type = $${i++}`); values.push(body.creatureType); }
  if (body.cr !== undefined) { sets.push(`cr = $${i++}`); values.push(body.cr); }
  if (body.damageResistances !== undefined) { sets.push(`damage_resistances = $${i++}`); values.push(body.damageResistances); }
  if (body.damageImmunities !== undefined) { sets.push(`damage_immunities = $${i++}`); values.push(body.damageImmunities); }
  if (body.damageVulnerabilities !== undefined) { sets.push(`damage_vulnerabilities = $${i++}`); values.push(body.damageVulnerabilities); }
  if (body.legendaryResistance !== undefined) { sets.push(`legendary_resistance = $${i++}`); values.push(body.legendaryResistance); }
  if (body.profile !== undefined) { sets.push(`profile = $${i++}`); values.push(body.profile); }
  if (body.perceptionDc !== undefined) { sets.push(`perception_dc = $${i++}`); values.push(body.perceptionDc); }

  values.push(enemyId, campaignId);
  const { rows: [enemy] } = await query(
    `UPDATE campaign_saved_enemies
     SET ${sets.join(', ')}
     WHERE id = $${i} AND campaign_id = $${i + 1}
     RETURNING id AS "enemyId", name,
               hp_max AS "hpMax", ac, initiative_modifier AS "initiativeModifier",
               speed, creature_type AS "creatureType", cr,
               damage_resistances AS "damageResistances",
               damage_immunities AS "damageImmunities",
               damage_vulnerabilities AS "damageVulnerabilities",
               legendary_resistance AS "legendaryResistance",
               profile, perception_dc AS "perceptionDc",
               created_at AS "createdAt", updated_at AS "updatedAt"`,
    values
  );

  if (!enemy) {
    res.status(404).json({ error: 'Saved enemy not found' });
    return;
  }
  res.json(enemy);
});

// DELETE /v1/campaigns/:campaignId/enemies/:enemyId
router.delete('/:enemyId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, enemyId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  await query(`DELETE FROM campaign_saved_enemies WHERE id = $1 AND campaign_id = $2`, [enemyId, campaignId]);
  res.status(204).send();
});

export default router;
