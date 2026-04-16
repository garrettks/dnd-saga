import { Router, Request, Response } from 'express';
import { requireAuth } from '../middleware/auth';
import { AuthRequest } from '../types';

// Rules data proxied from dnd5eapi.co /api/2024 with local caching.
// These endpoints do not touch the app database.

const router = Router();
const DND_API = 'https://www.dnd5eapi.co/api/2024';

// Simple in-process cache (TTL: 24h). In production, use ElastiCache.
const cache = new Map<string, { data: unknown; expiresAt: number }>();
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

async function cachedFetch(url: string): Promise<unknown> {
  const now = Date.now();
  const cached = cache.get(url);
  if (cached && cached.expiresAt > now) return cached.data;

  const res = await fetch(url);
  if (!res.ok) {
    const err = new Error(`Upstream API error: ${res.status}`);
    (err as NodeJS.ErrnoException).code = String(res.status);
    throw err;
  }
  const data = await res.json();
  cache.set(url, { data, expiresAt: now + CACHE_TTL_MS });
  return data;
}

// GET /v1/rules/search?q=
router.get('/search', requireAuth, async (req: Request, res: Response) => {
  const q = String(req.query.q ?? '').trim();
  if (!q) return res.json({ results: [] });
  const data = await cachedFetch(`${DND_API}/spells?name=${encodeURIComponent(q)}`);
  res.json({ results: data });
});

// GET /v1/rules/spells
router.get('/spells', requireAuth, async (req: Request, res: Response) => {
  const params = new URLSearchParams();
  if (req.query.level) params.set('level', String(req.query.level));
  if (req.query.class) params.set('classes', String(req.query.class));
  if (req.query.school) params.set('school', String(req.query.school));
  const data = await cachedFetch(`${DND_API}/spells?${params}`);
  res.json(data);
});

// GET /v1/rules/spells/:slug
router.get('/spells/:slug', requireAuth, async (req: Request, res: Response) => {
  const data = await cachedFetch(`${DND_API}/spells/${req.params.slug}`);
  res.json(data);
});

// GET /v1/rules/classes
router.get('/classes', requireAuth, async (_req, res: Response) => {
  const data = await cachedFetch(`${DND_API}/classes`);
  res.json(data);
});

// GET /v1/rules/classes/:slug
router.get('/classes/:slug', requireAuth, async (req: Request, res: Response) => {
  const data = await cachedFetch(`${DND_API}/classes/${req.params.slug}`);
  res.json(data);
});

// GET /v1/rules/conditions
router.get('/conditions', requireAuth, async (_req, res: Response) => {
  const data = await cachedFetch(`${DND_API}/conditions`);
  res.json(data);
});

// GET /v1/rules/conditions/:slug
router.get('/conditions/:slug', requireAuth, async (req: Request, res: Response) => {
  const data = await cachedFetch(`${DND_API}/conditions/${req.params.slug}`);
  res.json(data);
});

// GET /v1/rules/equipment
router.get('/equipment', requireAuth, async (_req, res: Response) => {
  const data = await cachedFetch(`${DND_API}/equipment`);
  res.json(data);
});

// GET /v1/rules/equipment/:slug
router.get('/equipment/:slug', requireAuth, async (req: Request, res: Response) => {
  const data = await cachedFetch(`${DND_API}/equipment/${req.params.slug}`);
  res.json(data);
});

// GET /v1/rules/feats
router.get('/feats', requireAuth, async (_req, res: Response) => {
  const data = await cachedFetch(`${DND_API}/feats`);
  res.json(data);
});

// GET /v1/rules/feats/:slug
router.get('/feats/:slug', requireAuth, async (req: Request, res: Response) => {
  const data = await cachedFetch(`${DND_API}/feats/${req.params.slug}`);
  res.json(data);
});

// POST /v1/rules/assistant
router.post('/assistant', requireAuth, async (req: AuthRequest, res: Response) => {
  // TODO: Call AI model with SRD context and optional character data
  res.status(501).json({ error: 'AI rules assistant not yet implemented' });
});

export default router;
