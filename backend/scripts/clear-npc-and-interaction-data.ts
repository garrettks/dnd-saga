/**
 * Remove NPC rows, interaction scenes, related timeline events, embeddings,
 * and scene-targeted skill checks for one campaign or (with confirmation)
 * all campaigns.
 *
 * Usage:
 *   npx tsx scripts/clear-npc-and-interaction-data.ts --campaign <uuid>
 *   I_CONFIRM_WIPE_NPC_DATA=all npx tsx scripts/clear-npc-and-interaction-data.ts --all-campaigns
 */
import 'dotenv/config';
import { Pool, type PoolClient } from 'pg';

const TIMELINE_NPC_EVENT_TYPES = [
  'disposition_changed',
  'npc_introduced',
  'npc_updated',
] as const;
const TIMELINE_SCENE_EVENT_TYPES = ['scene_started', 'scene_note', 'scene_ended'] as const;

/** Table log chat lives on open narration drafts; clear it after world wipes. */
async function clearOpenNarrationTableLogs(
  client: PoolClient,
  campaignId: string | null
): Promise<void> {
  if (campaignId) {
    await client.query(
      `UPDATE dm_draft_proposals p
          SET status = 'dismissed'
         FROM dm_narration_drafts d
        WHERE p.draft_id = d.id
          AND d.campaign_id = $1
          AND d.status = 'open'
          AND p.status IN ('pending', 'edited')`,
      [campaignId]
    );
    await client.query(
      `UPDATE dm_narration_drafts
          SET chat_history = '[]'::jsonb,
              scene_id = NULL
        WHERE campaign_id = $1 AND status = 'open'`,
      [campaignId]
    );
  } else {
    await client.query(
      `UPDATE dm_draft_proposals p
          SET status = 'dismissed'
         FROM dm_narration_drafts d
        WHERE p.draft_id = d.id
          AND d.status = 'open'
          AND p.status IN ('pending', 'edited')`
    );
    await client.query(
      `UPDATE dm_narration_drafts
          SET chat_history = '[]'::jsonb,
              scene_id = NULL
        WHERE status = 'open'`
    );
  }
}

async function clearForCampaign(client: PoolClient, campaignId: string): Promise<void> {
  await client.query(
    `DELETE FROM skill_check_requests
      WHERE campaign_id = $1 AND target_kind = 'scene'`,
    [campaignId]
  );

  await client.query(
    `DELETE FROM campaign_timeline_events e
      WHERE e.campaign_id = $1
        AND (
          e.category = 'interaction'
          OR e.event_type = ANY($2::varchar[])
          OR e.event_type = ANY($3::varchar[])
          OR EXISTS (
            SELECT 1 FROM timeline_event_refs r
            JOIN npcs n ON n.id = r.entity_id
            WHERE r.event_id = e.id
              AND r.entity_type = 'npc'
              AND n.campaign_id = $1
          )
          OR EXISTS (
            SELECT 1 FROM timeline_event_refs r
            JOIN interaction_scenes s ON s.id = r.entity_id
            WHERE r.event_id = e.id
              AND r.entity_type = 'scene'
              AND s.campaign_id = $1
          )
        )`,
    [campaignId, [...TIMELINE_NPC_EVENT_TYPES], [...TIMELINE_SCENE_EVENT_TYPES]]
  );

  await client.query(
    `DELETE FROM campaign_embeddings
      WHERE campaign_id = $1 AND source_type = 'npc'`,
    [campaignId]
  );

  await client.query(`DELETE FROM interaction_scenes WHERE campaign_id = $1`, [campaignId]);
  await client.query(`DELETE FROM npcs WHERE campaign_id = $1`, [campaignId]);
  await clearOpenNarrationTableLogs(client, campaignId);
}

async function clearAllCampaigns(client: PoolClient): Promise<void> {
  await client.query(`DELETE FROM skill_check_requests WHERE target_kind = 'scene'`);

  await client.query(
    `DELETE FROM campaign_timeline_events e
      WHERE e.category = 'interaction'
         OR e.event_type = ANY($1::varchar[])
         OR e.event_type = ANY($2::varchar[])
         OR EXISTS (
           SELECT 1 FROM timeline_event_refs r
           JOIN npcs n ON n.id = r.entity_id
           WHERE r.event_id = e.id AND r.entity_type = 'npc'
         )
         OR EXISTS (
           SELECT 1 FROM timeline_event_refs r
           JOIN interaction_scenes s ON s.id = r.entity_id
           WHERE r.event_id = e.id AND r.entity_type = 'scene'
         )`,
    [[...TIMELINE_NPC_EVENT_TYPES], [...TIMELINE_SCENE_EVENT_TYPES]]
  );

  await client.query(`DELETE FROM campaign_embeddings WHERE source_type = 'npc'`);
  await client.query(`DELETE FROM interaction_scenes`);
  await client.query(`DELETE FROM npcs`);
  await clearOpenNarrationTableLogs(client, null);
}

async function main() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) {
    console.error('DATABASE_URL is not set');
    process.exit(1);
  }

  const argv = process.argv.slice(2);
  const campaignIdx = argv.indexOf('--campaign');
  const campaignId = campaignIdx >= 0 ? argv[campaignIdx + 1] : null;
  const all = argv.includes('--all-campaigns');

  if ((all && campaignId) || (!all && !campaignId)) {
    console.error('Specify exactly one of: --campaign <uuid> | --all-campaigns');
    process.exit(1);
  }

  if (all && process.env.I_CONFIRM_WIPE_NPC_DATA !== 'all') {
    console.error('Refusing --all-campaigns without I_CONFIRM_WIPE_NPC_DATA=all');
    process.exit(1);
  }

  const pool = new Pool({ connectionString: dbUrl });
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    if (all) {
      console.warn('Wiping NPC + interaction data for ALL campaigns…');
      await clearAllCampaigns(client);
    } else {
      const { rowCount } = await client.query('SELECT 1 FROM campaigns WHERE id = $1', [
        campaignId,
      ]);
      if (!rowCount) {
        await client.query('ROLLBACK');
        console.error('Campaign not found:', campaignId);
        process.exit(1);
      }
      console.warn('Wiping NPC + interaction data for campaign', campaignId);
      await clearForCampaign(client, campaignId!);
    }
    await client.query('COMMIT');
    console.log('Done.');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
