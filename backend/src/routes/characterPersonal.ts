// Personal character routes: inventory CRUD, currency PATCH + history GET, notes PATCH.
// Mounted under /v1/campaigns/:campaignId/characters/:characterId by campaigns.ts.

import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';
import { publish } from '../events';

const router = Router({ mergeParams: true });

// ---------------------------------------------------------------------------
// Ownership guard helper — caller must own the character (or be DM)
// ---------------------------------------------------------------------------
async function assertOwnsCharacter(
  userId: string,
  campaignId: string,
  characterId: string
): Promise<void> {
  const role = await assertRole(userId, campaignId, 'any');
  if (role === 'dm') return;
  const { rows: [ch] } = await query(
    `SELECT 1 FROM characters WHERE id = $1 AND campaign_id = $2 AND owner_user_id = $3`,
    [characterId, campaignId, userId]
  );
  if (!ch) throw new AppError(403, 'Not your character');
}

// ---------------------------------------------------------------------------
// Personal Inventory  (stored as JSONB array on characters.inventory)
// Item shape: { itemId: uuid, name, quantity, weight?, equipped?, slug?, description? }
// ---------------------------------------------------------------------------

// GET /v1/campaigns/:campaignId/characters/:characterId/inventory
router.get('/inventory', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  await assertOwnsCharacter(req.user!.userId, campaignId, characterId);

  const { rows: [ch] } = await query(
    `SELECT inventory FROM characters WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!ch) throw new AppError(404, 'Character not found');
  res.json(ch.inventory ?? []);
});

const InventoryItemSchema = z.object({
  name:        z.string().min(1).max(200),
  quantity:    z.number().int().min(1).default(1),
  weight:      z.number().optional(),
  equipped:    z.boolean().optional(),
  slug:        z.string().optional(),
  description: z.string().optional(),
});

// POST /v1/campaigns/:campaignId/characters/:characterId/inventory
router.post('/inventory', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  await assertOwnsCharacter(req.user!.userId, campaignId, characterId);

  const body = InventoryItemSchema.parse(req.body);
  const itemId = crypto.randomUUID();
  const item = { itemId, ...body };

  await query(
    `UPDATE characters
     SET inventory = COALESCE(inventory, '[]'::jsonb) || $1::jsonb, updated_at = NOW()
     WHERE id = $2 AND campaign_id = $3`,
    [JSON.stringify([item]), characterId, campaignId]
  );

  await publish(campaignId, 'character.resources_updated', { characterId });
  res.status(201).json(item);
});

// PATCH /v1/campaigns/:campaignId/characters/:characterId/inventory/:itemId
router.patch('/inventory/:itemId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId, itemId } = req.params;
  await assertOwnsCharacter(req.user!.userId, campaignId, characterId);

  const body = z.object({
    name:        z.string().min(1).max(200).optional(),
    quantity:    z.number().int().min(0).optional(),
    weight:      z.number().optional(),
    equipped:    z.boolean().optional(),
    description: z.string().optional(),
  }).parse(req.body);

  // Use jsonb_set to update the matching item in the array
  const { rows: [ch] } = await query(
    `SELECT inventory FROM characters WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!ch) throw new AppError(404, 'Character not found');

  const items: Array<Record<string, unknown>> = ch.inventory ?? [];
  const idx = items.findIndex((it) => it.itemId === itemId);
  if (idx === -1) throw new AppError(404, 'Item not found');

  items[idx] = { ...items[idx], ...body };

  await query(
    `UPDATE characters SET inventory = $1::jsonb, updated_at = NOW()
     WHERE id = $2 AND campaign_id = $3`,
    [JSON.stringify(items), characterId, campaignId]
  );

  await publish(campaignId, 'character.resources_updated', { characterId });
  res.json(items[idx]);
});

// DELETE /v1/campaigns/:campaignId/characters/:characterId/inventory/:itemId
router.delete('/inventory/:itemId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId, itemId } = req.params;
  await assertOwnsCharacter(req.user!.userId, campaignId, characterId);

  const { rows: [ch] } = await query(
    `SELECT inventory FROM characters WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!ch) throw new AppError(404, 'Character not found');

  const items: Array<Record<string, unknown>> = ch.inventory ?? [];
  const filtered = items.filter((it) => it.itemId !== itemId);
  if (filtered.length === items.length) throw new AppError(404, 'Item not found');

  await query(
    `UPDATE characters SET inventory = $1::jsonb, updated_at = NOW()
     WHERE id = $2 AND campaign_id = $3`,
    [JSON.stringify(filtered), characterId, campaignId]
  );

  await publish(campaignId, 'character.resources_updated', { characterId });
  res.status(204).send();
});

// ---------------------------------------------------------------------------
// Personal Currency  (stored as JSONB on characters.currency)
// Shape: { cp, sp, ep, gp, pp }
// ---------------------------------------------------------------------------

// GET /v1/campaigns/:campaignId/characters/:characterId/currency
router.get('/currency', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  await assertOwnsCharacter(req.user!.userId, campaignId, characterId);

  const { rows: [ch] } = await query(
    `SELECT currency FROM characters WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!ch) throw new AppError(404, 'Character not found');
  res.json(ch.currency ?? { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 });
});

const CurrencySchema = z.object({
  cp: z.number().int().min(0).optional(),
  sp: z.number().int().min(0).optional(),
  ep: z.number().int().min(0).optional(),
  gp: z.number().int().min(0).optional(),
  pp: z.number().int().min(0).optional(),
});

// PATCH /v1/campaigns/:campaignId/characters/:characterId/currency
router.patch('/currency', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  await assertOwnsCharacter(req.user!.userId, campaignId, characterId);

  const body = CurrencySchema.parse(req.body);
  if (!Object.keys(body).length) throw new AppError(400, 'No fields to update');

  const { rows: [ch] } = await query(
    `SELECT currency FROM characters WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!ch) throw new AppError(404, 'Character not found');

  const current = ch.currency ?? { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 };
  const updated = {
    cp: body.cp ?? current.cp ?? 0,
    sp: body.sp ?? current.sp ?? 0,
    ep: body.ep ?? current.ep ?? 0,
    gp: body.gp ?? current.gp ?? 0,
    pp: body.pp ?? current.pp ?? 0,
  };

  await query(
    `UPDATE characters SET currency = $1::jsonb, updated_at = NOW()
     WHERE id = $2 AND campaign_id = $3`,
    [JSON.stringify(updated), characterId, campaignId]
  );

  await publish(campaignId, 'character.resources_updated', { characterId });
  res.json(updated);
});

// GET /v1/campaigns/:campaignId/characters/:characterId/currency/history
// Returns session_events of type 'currency_change' for this character's campaign
router.get('/currency/history', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  await assertOwnsCharacter(req.user!.userId, campaignId, characterId);

  const { rows } = await query(
    `SELECT se.id AS "eventId", se.event_type AS "eventType", se.event_data AS "eventData",
            se.created_at AS "createdAt"
     FROM session_events se
     WHERE se.session_id IN (SELECT id FROM sessions WHERE campaign_id = $1)
       AND se.event_type = 'currency_change'
       AND se.event_data->>'characterId' = $2
     ORDER BY se.created_at DESC
     LIMIT 50`,
    [campaignId, characterId]
  );
  res.json(rows);
});

// ---------------------------------------------------------------------------
// Personal Notes
// ---------------------------------------------------------------------------

// PATCH /v1/campaigns/:campaignId/characters/:characterId/notes
router.patch('/notes', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  await assertOwnsCharacter(req.user!.userId, campaignId, characterId);

  const { notes } = z.object({ notes: z.string() }).parse(req.body);

  const { rows: [ch] } = await query(
    `UPDATE characters SET notes = $1, updated_at = NOW()
     WHERE id = $2 AND campaign_id = $3
     RETURNING id AS "characterId", notes`,
    [notes, characterId, campaignId]
  );
  if (!ch) throw new AppError(404, 'Character not found');

  res.json(ch);
});

export default router;
