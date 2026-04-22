import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import pool from '../db/client';
import { getSpellInfoFromDb } from '../services/spellResolvers';

const router = Router();

// GET /v1/spells/resolver?names[]=Fire+Bolt&names[]=Fireball
//
// Returns serializable resolver data for the given spell names so the
// frontend can drive its cast-spell UI without a hand-written registry.
// Unauthenticated — SRD data is public.
router.get('/resolver', async (req: Request, res: Response) => {
  const rawNames = req.query['names[]'] ?? req.query.names;
  const names = z
    .array(z.string().min(1).max(200))
    .max(50)
    .parse(Array.isArray(rawNames) ? rawNames : rawNames ? [rawNames] : []);

  const spells = await getSpellInfoFromDb(names, pool);
  res.json(spells);
});

export default router;
