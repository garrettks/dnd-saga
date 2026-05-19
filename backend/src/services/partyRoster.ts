import type { QueryResultRow } from 'pg';
import { query } from '../db/client';

interface Queryable {
  query<T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

export function partyCharacterPredicate(alias = 'c'): string {
  return `${alias}.campaign_id = $1
    AND (
      (
        COALESCE(${alias}.kind, 'pc') = 'pc'
        AND EXISTS (
          SELECT 1
            FROM campaign_members cm
           WHERE cm.campaign_id = ${alias}.campaign_id
             AND cm.user_id = ${alias}.owner_user_id
             AND cm.role = 'player'
        )
      )
      OR COALESCE(${alias}.kind, 'pc') = 'companion'
    )`;
}

export async function listPartyCharacterIds(
  campaignId: string,
  db: Queryable = { query },
): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `SELECT c.id
       FROM characters c
      WHERE ${partyCharacterPredicate('c')}`,
    [campaignId]
  );
  return rows.map((r: { id: string }) => r.id);
}
