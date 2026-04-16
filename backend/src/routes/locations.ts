import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';
import { publish } from '../events';

const router = Router({ mergeParams: true });

const LocationSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().optional(),
  parentLocationId: z.string().uuid().optional(),
  notes: z.string().optional(),
  dmNotes: z.string().optional(),
  isCurrentPartyLocation: z.boolean().optional(),
});

// GET /v1/campaigns/:campaignId/locations
router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { rows } = await query(
    `SELECT id AS "locationId", name, parent_location_id AS "parentLocationId",
            is_current_party_location AS "isCurrentPartyLocation"
     FROM locations WHERE campaign_id = $1 ORDER BY name`,
    [campaignId]
  );
  res.json(rows);
});

// POST /v1/campaigns/:campaignId/locations
router.post('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const body = LocationSchema.parse(req.body);
  const { rows: [location] } = await query(
    `INSERT INTO locations (campaign_id, name, description, parent_location_id, notes, dm_notes, is_current_party_location)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     RETURNING id AS "locationId", name`,
    [campaignId, body.name, body.description ?? null, body.parentLocationId ?? null,
     body.notes ?? null, body.dmNotes ?? null, body.isCurrentPartyLocation ?? false]
  );
  res.status(201).json(location);
});

// GET /v1/campaigns/:campaignId/locations/:locationId
router.get('/:locationId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, locationId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');

  const { rows: [location] } = await query(
    `SELECT id AS "locationId", name, description, parent_location_id AS "parentLocationId",
            is_current_party_location AS "isCurrentPartyLocation", notes, dm_notes AS "dmNotes"
     FROM locations WHERE id = $1 AND campaign_id = $2`,
    [locationId, campaignId]
  );
  if (!location) throw new AppError(404, 'Location not found');
  if (role !== 'dm') delete location.dmNotes;
  res.json(location);
});

const LocationPatchSchema = z.object({
  name:                   z.string().min(1).max(100).optional(),
  description:            z.string().optional(),
  parentLocationId:       z.string().uuid().nullable().optional(),
  isCurrentPartyLocation: z.boolean().optional(),
  notes:                  z.string().optional(),
  dmNotes:                z.string().optional(),
});

// PATCH /v1/campaigns/:campaignId/locations/:locationId
router.patch('/:locationId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, locationId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const body = LocationPatchSchema.parse(req.body);
  const sets: string[] = ['updated_at = NOW()'];
  const values: unknown[] = [];
  let i = 1;

  if (body.name                   !== undefined) { sets.push(`name = $${i++}`);                          values.push(body.name); }
  if (body.description            !== undefined) { sets.push(`description = $${i++}`);                   values.push(body.description); }
  if (body.parentLocationId       !== undefined) { sets.push(`parent_location_id = $${i++}`);            values.push(body.parentLocationId); }
  if (body.isCurrentPartyLocation !== undefined) { sets.push(`is_current_party_location = $${i++}`);     values.push(body.isCurrentPartyLocation); }
  if (body.notes                  !== undefined) { sets.push(`notes = $${i++}`);                         values.push(body.notes); }
  if (body.dmNotes                !== undefined) { sets.push(`dm_notes = $${i++}`);                      values.push(body.dmNotes); }

  if (sets.length === 1) throw new AppError(400, 'No fields to update');

  values.push(locationId, campaignId);
  const { rows: [location] } = await query(
    `UPDATE locations SET ${sets.join(', ')}
     WHERE id = $${i} AND campaign_id = $${i + 1}
     RETURNING id AS "locationId", name, is_current_party_location AS "isCurrentPartyLocation"`,
    values
  );
  if (!location) throw new AppError(404, 'Location not found');

  await publish(campaignId, 'world.location_updated', { locationId, ...body });
  res.json(location);
});

// DELETE /v1/campaigns/:campaignId/locations/:locationId
router.delete('/:locationId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, locationId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  await query(`DELETE FROM locations WHERE id = $1 AND campaign_id = $2`, [locationId, campaignId]);
  res.status(204).send();
});

export default router;
