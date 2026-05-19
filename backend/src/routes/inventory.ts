import { Router, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';
import { publish } from '../events';

const router = Router({ mergeParams: true });

// GET /v1/campaigns/:campaignId/inventory
router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { rows } = await query(
    `SELECT id AS "itemId", name, quantity, description, slug, source, added_at AS "addedAt"
     FROM party_inventory WHERE campaign_id = $1 ORDER BY name`,
    [campaignId]
  );
  res.json(rows);
});

const ItemSchema = z.object({
  name: z.string().min(1).max(200),
  quantity: z.number().int().min(1).optional(),
  description: z.string().optional(),
  slug: z.string().optional(),
  source: z.enum(['manual', 'import']).optional(),
});

// POST /v1/campaigns/:campaignId/inventory
router.post('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const body = ItemSchema.parse(req.body);
  const { rows: [item] } = await query(
    `INSERT INTO party_inventory (campaign_id, name, quantity, description, slug, source)
     VALUES ($1,$2,$3,$4,$5,$6)
     RETURNING id AS "itemId", name, quantity, description, slug`,
    [campaignId, body.name, body.quantity ?? 1, body.description ?? null, body.slug ?? null, body.source ?? 'manual']
  );

  await publish(campaignId, 'world.inventory_updated', { changeType: 'added', ...item });
  res.status(201).json(item);
});

// PATCH /v1/campaigns/:campaignId/inventory/:itemId
router.patch('/:itemId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, itemId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const body = z.object({
    quantity: z.number().int().min(0).optional(),
    name: z.string().max(200).optional(),
    description: z.string().optional(),
  }).parse(req.body);

  const sets: string[] = [];
  const values: unknown[] = [];
  let i = 1;
  if (body.quantity !== undefined) { sets.push(`quantity = $${i++}`); values.push(body.quantity); }
  if (body.name !== undefined)     { sets.push(`name = $${i++}`); values.push(body.name); }
  if (body.description !== undefined) { sets.push(`description = $${i++}`); values.push(body.description); }
  if (!sets.length) throw new AppError(400, 'No fields to update');

  values.push(itemId, campaignId);
  const { rows: [item] } = await query(
    `UPDATE party_inventory SET ${sets.join(', ')} WHERE id = $${i} AND campaign_id = $${i + 1}
     RETURNING id AS "itemId", name, quantity`,
    values
  );
  if (!item) throw new AppError(404, 'Item not found');

  await publish(campaignId, 'world.inventory_updated', { changeType: 'updated', ...item });
  res.json(item);
});

// DELETE /v1/campaigns/:campaignId/inventory/:itemId
router.delete('/:itemId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, itemId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const { rows: [item] } = await query(
    `DELETE FROM party_inventory WHERE id = $1 AND campaign_id = $2 RETURNING id AS "itemId", name`,
    [itemId, campaignId]
  );
  if (!item) throw new AppError(404, 'Item not found');

  await publish(campaignId, 'world.inventory_updated', { changeType: 'removed', itemId, name: item.name });
  res.status(204).send();
});

// POST /v1/campaigns/:campaignId/inventory/transfer-from/:sourceCampaignId
// Moves all party inventory (and optionally currency) from the source campaign
// into this campaign. Caller must be DM of both campaigns.
router.post('/transfer-from/:sourceCampaignId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, sourceCampaignId } = req.params;
  const userId = req.user!.userId;

  if (campaignId === sourceCampaignId) throw new AppError(400, 'Source and destination must differ');

  await assertRole(userId, campaignId, 'dm');
  await assertRole(userId, sourceCampaignId, 'dm');

  const { includeCurrency } = z.object({
    includeCurrency: z.boolean().optional(),
  }).parse(req.body ?? {});

  const { getClient } = await import('../db/client');
  const client = await getClient();
  let itemsMoved = 0;

  try {
    await client.query('BEGIN');

    // Move items.
    const { rowCount } = await client.query(
      `INSERT INTO party_inventory (campaign_id, name, quantity, description, slug, source)
       SELECT $1, name, quantity, description, slug, source
         FROM party_inventory
        WHERE campaign_id = $2`,
      [campaignId, sourceCampaignId]
    );
    itemsMoved = rowCount ?? 0;

    await client.query(
      `DELETE FROM party_inventory WHERE campaign_id = $1`,
      [sourceCampaignId]
    );

    // Optionally move currency.
    if (includeCurrency) {
      await client.query(
        `INSERT INTO party_currency (campaign_id, cp, sp, ep, gp, pp)
         SELECT $1, cp, sp, ep, gp, pp FROM party_currency WHERE campaign_id = $2
         ON CONFLICT (campaign_id) DO UPDATE
           SET cp = EXCLUDED.cp, sp = EXCLUDED.sp, ep = EXCLUDED.ep,
               gp = EXCLUDED.gp, pp = EXCLUDED.pp, updated_at = NOW()`,
        [campaignId, sourceCampaignId]
      );
      await client.query(
        `UPDATE party_currency SET cp=0, sp=0, ep=0, gp=0, pp=0, updated_at=NOW()
          WHERE campaign_id = $1`,
        [sourceCampaignId]
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  await publish(campaignId, 'world.inventory_updated', { changeType: 'transferred', sourceCampaignId });
  res.json({ itemsMoved });
});

// GET /v1/campaigns/:campaignId/currency
router.get('/currency', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'any');

  const { rows: [currency] } = await query(
    `SELECT cp, sp, ep, gp, pp FROM party_currency WHERE campaign_id = $1`,
    [campaignId]
  );
  res.json(currency ?? { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 });
});

const CurrencySchema = z.object({
  cp: z.number().int().min(0).optional(),
  sp: z.number().int().min(0).optional(),
  ep: z.number().int().min(0).optional(),
  gp: z.number().int().min(0).optional(),
  pp: z.number().int().min(0).optional(),
});

// PATCH /v1/campaigns/:campaignId/currency
router.patch('/currency', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');

  const body = CurrencySchema.parse(req.body);
  const { rows: [currency] } = await query(
    `INSERT INTO party_currency (campaign_id, cp, sp, ep, gp, pp)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (campaign_id) DO UPDATE
       SET cp = COALESCE($2, party_currency.cp),
           sp = COALESCE($3, party_currency.sp),
           ep = COALESCE($4, party_currency.ep),
           gp = COALESCE($5, party_currency.gp),
           pp = COALESCE($6, party_currency.pp),
           updated_at = NOW()
     RETURNING cp, sp, ep, gp, pp`,
    [campaignId, body.cp ?? null, body.sp ?? null, body.ep ?? null, body.gp ?? null, body.pp ?? null]
  );

  await publish(campaignId, 'world.currency_updated', currency);
  res.json(currency);
});

export default router;
