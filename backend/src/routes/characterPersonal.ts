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
import { reindexCharacter } from './characters';
import { emitTimelineEvent } from '../services/timeline';
import { applyAction, WorldActionSchema } from '../services/worldActions';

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
//
// Item shape (all gameplay metadata is optional so manual quick-adds remain
// frictionless; SRD-prefilled items fill in the structured blocks below):
//   {
//     itemId: uuid, name, quantity,
//     weight?, equipped?, slug?, description?,
//     source?: 'srd-equipment' | 'srd-magic-item' | 'manual',
//     category?, rarity?, cost?,
//     attunement?, equipable?, consumable?,
//     itemType?: 'weapon' | 'armor' | 'gear' | 'tool' | 'magic' | 'consumable' | 'other',
//     usage?: 'action' | 'bonus' | 'reaction' | 'free' | 'passive' | 'ritual' | 'consumable',
//     charges?: { current, max, recharge? },
//     weapon?: { ... }, armor?: { ... },
//     tags?: string[], notes?: string
//   }
//
// NOTE: This column is the app's source of truth. DDB sync NEVER writes here.
// See backend/src/routes/characters.ts and members.ts.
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

const ChargesSchema = z.object({
  current: z.number().int().min(0),
  max:     z.number().int().min(1),
  recharge: z.enum(['short_rest', 'long_rest', 'dawn', 'dusk', 'never']).optional(),
});

const WeaponBlockSchema = z.object({
  category:    z.string().optional(),
  range:       z.string().optional(),
  damage:      z.string().optional(),
  damageType:  z.string().optional(),
  rangeNormal: z.number().optional(),
  rangeLong:   z.number().optional(),
  properties:  z.array(z.string()).default([]),
});

const ArmorBlockSchema = z.object({
  category:            z.string().optional(),
  baseAc:              z.number().optional(),
  dexBonus:            z.boolean().optional(),
  maxBonus:            z.number().optional(),
  strMinimum:          z.number().optional(),
  stealthDisadvantage: z.boolean().optional(),
});

const ItemTypeSchema = z.enum(['weapon', 'armor', 'gear', 'tool', 'magic', 'consumable', 'other']);
const UsageSchema = z.enum(['action', 'bonus', 'reaction', 'free', 'passive', 'ritual', 'consumable']);

const InventoryItemSchema = z.object({
  name:        z.string().min(1).max(200),
  quantity:    z.number().int().min(1).default(1),
  weight:      z.number().optional(),
  equipped:    z.boolean().optional(),
  slug:        z.string().optional(),
  description: z.string().max(4000).optional(),
  source:      z.string().max(50).optional(),
  category:    z.string().max(100).optional(),
  rarity:      z.string().max(50).optional(),
  cost:        z.string().max(50).optional(),
  attunement:  z.boolean().optional(),
  equipable:   z.boolean().optional(),
  consumable:  z.boolean().optional(),
  itemType:    ItemTypeSchema.optional(),
  usage:       UsageSchema.optional(),
  charges:     ChargesSchema.optional(),
  weapon:      WeaponBlockSchema.optional(),
  armor:       ArmorBlockSchema.optional(),
  tags:        z.array(z.string().max(50)).max(20).optional(),
  notes:       z.string().max(1000).optional(),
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

  await publish(campaignId, 'character.resources_updated', { campaignId, characterId });
  await reindexCharacter(campaignId, characterId);

  await emitTimelineEvent({
    campaignId,
    category: 'adventuring',
    eventType: 'item_awarded',
    actor: { userId: req.user!.userId, characterId },
    visibility: 'public',
    originatedVia: 'player_action',
    summary: `Acquired ${body.quantity > 1 ? `${body.quantity}× ` : ''}${body.name}.`,
    data: { itemId, name: body.name, quantity: body.quantity },
    refs: [{ entityType: 'character', entityId: characterId }],
  });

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
    description: z.string().max(4000).optional(),
    source:      z.string().max(50).optional(),
    category:    z.string().max(100).optional(),
    rarity:      z.string().max(50).optional(),
    cost:        z.string().max(50).optional(),
    attunement:  z.boolean().optional(),
    equipable:   z.boolean().optional(),
    consumable:  z.boolean().optional(),
    itemType:    ItemTypeSchema.optional(),
    usage:       UsageSchema.optional(),
    charges:     ChargesSchema.optional(),
    weapon:      WeaponBlockSchema.optional(),
    armor:       ArmorBlockSchema.optional(),
    tags:        z.array(z.string().max(50)).max(20).optional(),
    notes:       z.string().max(1000).optional(),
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

  await publish(campaignId, 'character.resources_updated', { campaignId, characterId });
  await reindexCharacter(campaignId, characterId);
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

  const removed = items.find((it) => it.itemId === itemId);
  await query(
    `UPDATE characters SET inventory = $1::jsonb, updated_at = NOW()
     WHERE id = $2 AND campaign_id = $3`,
    [JSON.stringify(filtered), characterId, campaignId]
  );

  await publish(campaignId, 'character.resources_updated', { campaignId, characterId });
  await reindexCharacter(campaignId, characterId);

  await emitTimelineEvent({
    campaignId,
    category: 'adventuring',
    eventType: 'item_used',
    actor: { userId: req.user!.userId, characterId },
    visibility: 'public',
    originatedVia: 'player_action',
    summary: `Removed ${removed?.name ?? 'item'}.`,
    data: { itemId, name: removed?.name },
    refs: [{ entityType: 'character', entityId: characterId }],
  });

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
  note: z.string().max(500).optional(),
});

const DENOM_LABELS: Record<string, string> = { cp: 'Copper', sp: 'Silver', ep: 'Electrum', gp: 'Gold', pp: 'Platinum' };

// PATCH /v1/campaigns/:campaignId/characters/:characterId/currency
router.patch('/currency', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  await assertOwnsCharacter(req.user!.userId, campaignId, characterId);

  const body = CurrencySchema.parse(req.body);
  const { note, ...denomUpdates } = body;
  if (!Object.keys(denomUpdates).length) throw new AppError(400, 'No fields to update');

  const { rows: [ch] } = await query(
    `SELECT currency FROM characters WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!ch) throw new AppError(404, 'Character not found');

  const current = ch.currency ?? { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 };
  const updated = {
    cp: denomUpdates.cp ?? current.cp ?? 0,
    sp: denomUpdates.sp ?? current.sp ?? 0,
    ep: denomUpdates.ep ?? current.ep ?? 0,
    gp: denomUpdates.gp ?? current.gp ?? 0,
    pp: denomUpdates.pp ?? current.pp ?? 0,
  };

  await query(
    `UPDATE characters SET currency = $1::jsonb, updated_at = NOW()
     WHERE id = $2 AND campaign_id = $3`,
    [JSON.stringify(updated), characterId, campaignId]
  );

  // Emit one timeline event per denomination that changed so history is queryable.
  const denoms = ['cp', 'sp', 'ep', 'gp', 'pp'] as const;
  for (const d of denoms) {
    const delta = updated[d] - (current[d] ?? 0);
    if (delta === 0) continue;
    const label = DENOM_LABELS[d];
    const sign = delta > 0 ? '+' : '';
    await emitTimelineEvent({
      campaignId,
      category: 'adventuring',
      eventType: 'currency_awarded',
      actor: { userId: req.user!.userId, characterId },
      originatedVia: 'player_action',
      summary: `${sign}${delta} ${label}${note ? ` — ${note}` : ''}`,
      data: { denomination: d, amount: delta, note: note ?? null },
      refs: [{ entityType: 'character', entityId: characterId }],
    });
  }

  await publish(campaignId, 'character.resources_updated', { campaignId, characterId });
  await reindexCharacter(campaignId, characterId);
  res.json(updated);
});

// GET /v1/campaigns/:campaignId/characters/:characterId/currency/history
//
// Reads currency_awarded events from the structured timeline (replaces the
// legacy session_events query). We filter to events that reference this
// character via `timeline_event_refs` so DM-driven loot drops show up here
// regardless of who triggered them.
router.get('/currency/history', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  await assertOwnsCharacter(req.user!.userId, campaignId, characterId);

  const { rows } = await query(
    `SELECT te.event_data->>'denomination' AS denomination,
            (te.event_data->>'amount')::int  AS amount,
            te.event_data->>'note'           AS note,
            te.occurred_at                   AS "createdAt"
       FROM campaign_timeline_events te
       LEFT JOIN timeline_event_refs r
         ON r.event_id = te.id AND r.entity_type = 'character'
      WHERE te.campaign_id = $1
        AND te.event_type = 'currency_awarded'
        AND (te.actor_character_id = $2 OR r.entity_id = $2)
      ORDER BY te.occurred_at DESC
      LIMIT 50`,
    [campaignId, characterId]
  );
  res.json(rows);
});

// POST /v1/campaigns/:campaignId/characters/:characterId/items/:itemId/use
router.post('/items/:itemId/use', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId, itemId } = req.params;
  await assertOwnsCharacter(req.user!.userId, campaignId, characterId);

  const action = WorldActionSchema.parse({
    kind: 'item_used',
    payload: { characterId, itemId },
  });

  const { rows: [camp] } = await query<{ sid: string | null }>(
    `SELECT active_session_id AS sid FROM campaigns WHERE id = $1`,
    [campaignId]
  );

  const out = await applyAction(action, {
    campaignId,
    sessionId: camp?.sid ?? null,
    actorUserId: req.user!.userId,
    originatedVia: 'player_action',
  });

  await reindexCharacter(campaignId, characterId);
  res.json({ eventId: out.event.eventId, summary: out.event.summary });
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
