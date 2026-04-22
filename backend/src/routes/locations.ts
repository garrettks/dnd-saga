import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';
import { publish } from '../events';
import { indexLocation, removeLocation } from '../services/campaignEmbeddingWrites';
import { emitTimelineEvent } from '../services/timeline';
import { applyAction, WorldActionSchema } from '../services/worldActions';
import { locationDetailsNestedRouter } from './locationDetails';

const router = Router({ mergeParams: true });

const LocationSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().optional(),
  parentLocationId: z.string().uuid().optional(),
  notes: z.string().optional(),
  dmNotes: z.string().optional(),
  isCurrentPartyLocation: z.boolean().optional(),
  showInWorldRoster: z.boolean().optional(),
});

// GET /v1/campaigns/:campaignId/locations
router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');

  const visibility =
    role === 'dm' ? '' : ' AND show_in_world_roster = TRUE';

  const { rows } = await query(
    `SELECT id AS "locationId", name, parent_location_id AS "parentLocationId",
            is_current_party_location AS "isCurrentPartyLocation",
            show_in_world_roster AS "showInWorldRoster"
     FROM locations WHERE campaign_id = $1${visibility} ORDER BY name`,
    [campaignId]
  );
  res.json(rows);
});

// POST /v1/campaigns/:campaignId/locations
router.post('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const body = LocationSchema.parse(req.body);
  const showWorld = body.showInWorldRoster ?? false;
  const { rows: [location] } = await query<{ locationId: string; name: string }>(
    `INSERT INTO locations (campaign_id, name, description, parent_location_id, notes, dm_notes, is_current_party_location, show_in_world_roster)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     RETURNING id AS "locationId", name`,
    [campaignId, body.name, body.description ?? null, body.parentLocationId ?? null,
     body.notes ?? null, body.dmNotes ?? null, body.isCurrentPartyLocation ?? false, showWorld]
  );

  indexLocation({
    campaignId,
    locationId: location.locationId,
    name: body.name,
    description: body.description ?? null,
    notes: body.notes ?? null,
    dmNotes: body.dmNotes ?? null,
    isCurrent: body.isCurrentPartyLocation ?? false,
  });

  // CRUD on locations are DM-internal until the DM marks them current /
  // promotes them to public via the timeline UI. Setting "current party
  // location" here is a player-facing event though.
  await emitTimelineEvent({
    campaignId,
    category: 'adventuring',
    eventType: body.isCurrentPartyLocation ? 'location_set' : 'dm_note',
    actor: { userId: req.user!.userId },
    visibility: body.isCurrentPartyLocation ? 'public' : 'dm_only',
    originatedVia: 'dm_direct',
    summary: body.isCurrentPartyLocation
      ? `Party arrived at ${body.name}.`
      : `DM created location: ${body.name}`,
    data: { locationId: location.locationId },
    refs: [{ entityType: 'location', entityId: location.locationId, label: body.name }],
  });

  res.status(201).json(location);
});

// POST /v1/campaigns/:campaignId/locations/:locationId/set-current
// (before generic /:locationId routes so paths like .../set-current are not captured by nested routers)
router.post('/:locationId/set-current', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, locationId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const action = WorldActionSchema.parse({
    kind: 'set_current_location',
    payload: { locationId },
  });
  const result = await applyAction(action, {
    campaignId,
    actorUserId: req.user!.userId,
    originatedVia: 'dm_direct',
  });
  await publish(campaignId, 'location.set_current', {
    campaignId,
    locationId,
    eventId: result.event.eventId,
  });
  res.json({ locationId, eventId: result.event.eventId });
});

// Location details nested under /locations/:locationId/details/...
router.use('/:locationId', locationDetailsNestedRouter);

// GET /v1/campaigns/:campaignId/locations/:locationId
router.get('/:locationId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, locationId } = req.params;
  const role = await assertRole(req.user!.userId, campaignId, 'any');

  const { rows: [location] } = await query<{
    locationId: string;
    showInWorldRoster: boolean;
    dmNotes?: string | null;
  }>(
    `SELECT id AS "locationId", name, description, parent_location_id AS "parentLocationId",
            is_current_party_location AS "isCurrentPartyLocation", notes, dm_notes AS "dmNotes",
            show_in_world_roster AS "showInWorldRoster"
     FROM locations WHERE id = $1 AND campaign_id = $2`,
    [locationId, campaignId]
  );
  if (!location) throw new AppError(404, 'Location not found');
  if (role !== 'dm') {
    if (!location.showInWorldRoster) {
      throw new AppError(404, 'Location not found');
    }
    delete location.dmNotes;
  }
  res.json(location);
});

const LocationPatchSchema = z.object({
  name:                   z.string().min(1).max(100).optional(),
  description:            z.string().optional(),
  parentLocationId:       z.string().uuid().nullable().optional(),
  isCurrentPartyLocation: z.boolean().optional(),
  notes:                  z.string().optional(),
  dmNotes:                z.string().optional(),
  showInWorldRoster:      z.boolean().optional(),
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
  if (body.showInWorldRoster      !== undefined) { sets.push(`show_in_world_roster = $${i++}`);         values.push(body.showInWorldRoster); }

  if (sets.length === 1) throw new AppError(400, 'No fields to update');

  values.push(locationId, campaignId);
  const { rows: [location] } = await query<{
    locationId: string;
    name: string;
    description: string | null;
    notes: string | null;
    dmNotes: string | null;
    isCurrentPartyLocation: boolean;
  }>(
    `UPDATE locations SET ${sets.join(', ')}
     WHERE id = $${i} AND campaign_id = $${i + 1}
     RETURNING id AS "locationId", name, description, notes,
               dm_notes AS "dmNotes",
               is_current_party_location AS "isCurrentPartyLocation"`,
    values
  );
  if (!location) throw new AppError(404, 'Location not found');

  indexLocation({
    campaignId,
    locationId: location.locationId,
    name: location.name,
    description: location.description,
    notes: location.notes,
    dmNotes: location.dmNotes,
    isCurrent: location.isCurrentPartyLocation,
  });

  await publish(campaignId, 'world.location_updated', { locationId, ...body });

  await emitTimelineEvent({
    campaignId,
    category: 'adventuring',
    eventType: 'dm_note',
    actor: { userId: req.user!.userId },
    visibility: 'dm_only',
    originatedVia: 'dm_direct',
    summary: `DM updated location: ${location.name}`,
    data: { locationId, fields: Object.keys(body) },
    refs: [{ entityType: 'location', entityId: location.locationId, label: location.name }],
  });

  res.json({
    locationId: location.locationId,
    name: location.name,
    isCurrentPartyLocation: location.isCurrentPartyLocation,
  });
});

// DELETE /v1/campaigns/:campaignId/locations/:locationId
router.delete('/:locationId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, locationId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  await query(`DELETE FROM locations WHERE id = $1 AND campaign_id = $2`, [locationId, campaignId]);
  removeLocation(locationId);
  res.status(204).send();
});

export default router;
