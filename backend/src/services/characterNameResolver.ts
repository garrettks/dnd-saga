import { query } from '../db/client';

export type ResolveResult =
  | { id: string }
  | { candidates: { id: string; name: string }[] };

/**
 * Resolve a character name (or UUID) to a character ID within a campaign.
 *
 * Resolution order:
 * 1. If the input looks like a UUID and exists in this campaign, return it.
 * 2. Exact case-insensitive name match.
 * 3. Substring name match (LIKE %name%).
 * 4. Multiple matches → return candidates for disambiguation.
 *    Zero matches → return null.
 */
export async function resolveCharacterByName(
  campaignId: string,
  nameOrId: string
): Promise<ResolveResult | null> {
  const trimmed = nameOrId.trim();
  if (!trimmed) return null;

  // 1. UUID fast-path
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (uuidRe.test(trimmed)) {
    const { rows } = await query<{ id: string }>(
      `SELECT id FROM characters WHERE id = $1 AND campaign_id = $2`,
      [trimmed, campaignId]
    );
    if (rows.length === 1) return { id: rows[0].id };
    // UUID provided but not found — fall through to name search
  }

  // 2. Exact case-insensitive match
  const { rows: exact } = await query<{ id: string; name: string }>(
    `SELECT id, name FROM characters
      WHERE campaign_id = $1 AND LOWER(name) = LOWER($2)
      ORDER BY name ASC`,
    [campaignId, trimmed]
  );
  if (exact.length === 1) return { id: exact[0].id };
  if (exact.length > 1) return { candidates: exact };

  // 3. Substring match
  const { rows: fuzzy } = await query<{ id: string; name: string }>(
    `SELECT id, name FROM characters
      WHERE campaign_id = $1 AND LOWER(name) LIKE '%' || LOWER($2) || '%'
      ORDER BY name ASC`,
    [campaignId, trimmed]
  );
  if (fuzzy.length === 1) return { id: fuzzy[0].id };
  if (fuzzy.length > 1) return { candidates: fuzzy };

  return null;
}
