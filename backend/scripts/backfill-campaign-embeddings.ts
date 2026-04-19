/**
 * Backfill campaign_embeddings for existing rows.
 *
 * Usage:
 *   npx tsx scripts/backfill-campaign-embeddings.ts
 *   npx tsx scripts/backfill-campaign-embeddings.ts --campaign <uuid>
 *
 * Safe to re-run — uses upsert semantics via the same service used at write time.
 */

import 'dotenv/config';
import { Pool } from 'pg';
import {
  upsertCampaignEmbedding,
  deleteCampaignEmbeddingsByPrefix,
  type CampaignEmbeddingInput,
} from '../src/services/campaignEmbeddings';

// Safety cap: mxbai-embed-large tops out around 512 tokens (~2000 chars).
const MAX_EMBEDDING_CHARS = 1800;

async function upsertCapped(input: CampaignEmbeddingInput): Promise<void> {
  await upsertCampaignEmbedding({
    ...input,
    content: input.content.slice(0, MAX_EMBEDDING_CHARS),
  });
}

function summarizeNamedArray(value: unknown, limit = 60): string {
  if (!Array.isArray(value) || value.length === 0) return '';
  const names: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') {
      names.push(item);
    } else if (item && typeof item === 'object') {
      const o = item as Record<string, unknown>;
      const name = (o.name ?? o.featureName ?? o.title ?? o.spellName) as string | undefined;
      if (name) names.push(name);
    }
    if (names.length >= limit) break;
  }
  return names.join(', ');
}

function summarizeSpells(spells: unknown): string {
  if (!spells) return '';
  if (Array.isArray(spells)) return summarizeNamedArray(spells);
  if (typeof spells === 'object') {
    const parts: string[] = [];
    for (const [key, val] of Object.entries(spells as Record<string, unknown>)) {
      const group = summarizeNamedArray(val, 40);
      if (group) parts.push(`${key}: ${group}`);
    }
    return parts.join(' | ');
  }
  return '';
}

const db = new Pool({ connectionString: process.env.DATABASE_URL });

const campaignFilterArgIndex = process.argv.indexOf('--campaign');
const campaignFilter =
  campaignFilterArgIndex >= 0 ? process.argv[campaignFilterArgIndex + 1] : null;

interface CampaignRow { id: string; name: string }
interface NpcRow {
  id: string; campaign_id: string; name: string;
  description: string | null; status: string | null;
  notes: string | null; dm_notes: string | null;
  faction_name: string | null; location_name: string | null;
}
interface LocationRow {
  id: string; campaign_id: string; name: string;
  description: string | null; notes: string | null;
  dm_notes: string | null; is_current: boolean;
}
interface QuestRow {
  id: string; campaign_id: string; title: string; status: string;
  description: string | null;
}
interface ObjectiveRow { quest_id: string; description: string; status: string }
interface FactionRow {
  id: string; campaign_id: string; name: string;
  description: string | null; standing_value: number;
  standing_label: string | null;
}
interface ScribeEntryRow {
  id: string; campaign_id: string; raw_text: string;
  session_name: string | null;
}
interface DmScribeEntryRow {
  id: string; campaign_id: string; raw_text: string;
}
interface SessionRow {
  id: string; campaign_id: string; name: string | null; summary: string | null;
}
interface CharacterRow {
  id: string; campaign_id: string; name: string;
  race: string | null; class: string; subclass: string | null;
  level: number; background: string | null;
  hp_current: number | null; hp_max: number | null; ac: number | null;
  spells: unknown; features: unknown; inventory: unknown; currency: unknown;
  traits: unknown; proficiencies: unknown; multiclass: unknown; personality: unknown;
}

interface ParsedTrait {
  source: string; name: string; slug: string;
  description: string; className?: string; subclass?: string;
  level: number | null;
}

function parseTraits(value: unknown): ParsedTrait[] {
  if (!value) return [];
  let arr: unknown = value;
  if (typeof value === 'string') {
    try { arr = JSON.parse(value); } catch { return []; }
  }
  if (!Array.isArray(arr)) return [];
  const out: ParsedTrait[] = [];
  for (const t of arr) {
    if (!t || typeof t !== 'object') continue;
    const o = t as Record<string, unknown>;
    const name = typeof o.name === 'string' ? o.name : null;
    if (!name) continue;
    out.push({
      source: typeof o.source === 'string' ? o.source : 'other',
      name,
      slug: typeof o.slug === 'string' && o.slug ? o.slug : name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      description: typeof o.description === 'string' ? o.description : '',
      className: typeof o.className === 'string' ? o.className : undefined,
      subclass: typeof o.subclass === 'string' ? o.subclass : undefined,
      level: typeof o.level === 'number' ? o.level : null,
    });
  }
  return out;
}

function traitSourceLabel(t: ParsedTrait): string {
  switch (t.source) {
    case 'subclass': return t.subclass ? `${t.subclass} feature` : 'subclass feature';
    case 'class':    return t.className ? `${t.className} feature` : 'class feature';
    case 'race':     return 'racial trait';
    case 'feat':     return 'feat';
    case 'background': return 'background feature';
    default:         return t.source;
  }
}

async function fetchCampaigns(): Promise<CampaignRow[]> {
  const q = campaignFilter
    ? `SELECT id, name FROM campaigns WHERE id = $1`
    : `SELECT id, name FROM campaigns ORDER BY created_at ASC`;
  const args = campaignFilter ? [campaignFilter] : [];
  const { rows } = await db.query<CampaignRow>(q, args);
  return rows;
}

async function backfillCampaign(c: CampaignRow): Promise<void> {
  console.log(`\n--- Backfilling campaign: ${c.name} (${c.id}) ---`);

  // NPCs
  const npcs = await db.query<NpcRow>(
    `SELECT n.id, n.campaign_id, n.name, n.description, n.status,
            n.notes, n.dm_notes,
            f.name AS faction_name, l.name AS location_name
       FROM npcs n
       LEFT JOIN factions  f ON f.id = n.faction_id
       LEFT JOIN locations l ON l.id = n.location_id
      WHERE n.campaign_id = $1`,
    [c.id]
  );
  for (const n of npcs.rows) {
    const publicContent = [
      `NPC: ${n.name}`,
      n.status ? `Status: ${n.status}` : null,
      n.faction_name ? `Faction: ${n.faction_name}` : null,
      n.location_name ? `Location: ${n.location_name}` : null,
      n.description ? `Description: ${n.description}` : null,
      n.notes ? `Notes: ${n.notes}` : null,
    ].filter(Boolean).join('\n');
    await upsertCapped({
      campaignId: c.id,
      sourceType: 'npc',
      sourceId: n.id,
      visibility: 'player',
      label: `NPC: ${n.name}`,
      content: publicContent,
    });
    if (n.dm_notes && n.dm_notes.trim()) {
      await upsertCapped({
        campaignId: c.id,
        sourceType: 'npc_dm',
        sourceId: n.id,
        visibility: 'dm',
        label: `NPC (DM notes): ${n.name}`,
        content: `NPC: ${n.name}\nDM notes: ${n.dm_notes}`,
      });
    }
  }
  console.log(`  NPCs: ${npcs.rowCount}`);

  // Locations
  const locations = await db.query<LocationRow>(
    `SELECT id, campaign_id, name, description, notes, dm_notes,
            is_current_party_location AS is_current
       FROM locations WHERE campaign_id = $1`,
    [c.id]
  );
  for (const l of locations.rows) {
    const publicContent = [
      `Location: ${l.name}${l.is_current ? ' (current party location)' : ''}`,
      l.description ? `Description: ${l.description}` : null,
      l.notes ? `Notes: ${l.notes}` : null,
    ].filter(Boolean).join('\n');
    await upsertCapped({
      campaignId: c.id,
      sourceType: 'location',
      sourceId: l.id,
      visibility: 'player',
      label: `Location: ${l.name}`,
      content: publicContent,
    });
    if (l.dm_notes && l.dm_notes.trim()) {
      await upsertCapped({
        campaignId: c.id,
        sourceType: 'location_dm',
        sourceId: l.id,
        visibility: 'dm',
        label: `Location (DM notes): ${l.name}`,
        content: `Location: ${l.name}\nDM notes: ${l.dm_notes}`,
      });
    }
  }
  console.log(`  Locations: ${locations.rowCount}`);

  // Quests (with objectives)
  const quests = await db.query<QuestRow>(
    `SELECT id, campaign_id, title, status, description
       FROM quests WHERE campaign_id = $1`,
    [c.id]
  );
  if (quests.rowCount && quests.rowCount > 0) {
    const objectives = await db.query<ObjectiveRow>(
      `SELECT quest_id, description, status
         FROM quest_objectives
        WHERE quest_id = ANY($1::uuid[])
        ORDER BY sort_order`,
      [quests.rows.map((q) => q.id)]
    );
    const objByQuest = new Map<string, ObjectiveRow[]>();
    for (const o of objectives.rows) {
      const list = objByQuest.get(o.quest_id) ?? [];
      list.push(o);
      objByQuest.set(o.quest_id, list);
    }
    for (const q of quests.rows) {
      const objLines = (objByQuest.get(q.id) ?? [])
        .map((o) => `  • (${o.status}) ${o.description}`).join('\n');
      const content = [
        `Quest: ${q.title}`,
        `Status: ${q.status}`,
        q.description ? `Description: ${q.description}` : null,
        objLines || null,
      ].filter(Boolean).join('\n');
      await upsertCapped({
        campaignId: c.id,
        sourceType: 'quest',
        sourceId: q.id,
        visibility: 'player',
        label: `Quest: ${q.title}`,
        content,
      });
    }
  }
  console.log(`  Quests: ${quests.rowCount}`);

  // Factions
  const factions = await db.query<FactionRow>(
    `SELECT id, campaign_id, name, description, standing_value, standing_label
       FROM factions WHERE campaign_id = $1`,
    [c.id]
  );
  for (const f of factions.rows) {
    const content = [
      `Faction: ${f.name}`,
      `Standing: ${f.standing_label ?? ''} (${f.standing_value})`,
      f.description ? `Description: ${f.description}` : null,
    ].filter(Boolean).join('\n');
    await upsertCapped({
      campaignId: c.id,
      sourceType: 'faction',
      sourceId: f.id,
      visibility: 'player',
      label: `Faction: ${f.name}`,
      content,
    });
  }
  console.log(`  Factions: ${factions.rowCount}`);

  // Player scribe entries
  const scribe = await db.query<ScribeEntryRow>(
    `SELECT se.id, se.campaign_id, se.raw_text, s.name AS session_name
       FROM scribe_entries se
       LEFT JOIN sessions s ON s.id = se.session_id
      WHERE se.campaign_id = $1`,
    [c.id]
  );
  for (const e of scribe.rows) {
    const content = [
      e.session_name ? `Session: ${e.session_name}` : null,
      e.raw_text,
    ].filter(Boolean).join('\n');
    await upsertCapped({
      campaignId: c.id,
      sourceType: 'scribe_entry',
      sourceId: e.id,
      visibility: 'player',
      label: `Session log${e.session_name ? `: ${e.session_name}` : ''}`,
      content,
    });
  }
  console.log(`  Scribe entries: ${scribe.rowCount}`);

  // DM scribe entries
  const dmScribe = await db.query<DmScribeEntryRow>(
    `SELECT id, campaign_id, raw_text
       FROM dm_scribe_entries WHERE campaign_id = $1`,
    [c.id]
  );
  for (const e of dmScribe.rows) {
    await upsertCapped({
      campaignId: c.id,
      sourceType: 'dm_scribe_entry',
      sourceId: e.id,
      visibility: 'dm',
      label: 'DM note',
      content: e.raw_text,
    });
  }
  console.log(`  DM scribe entries: ${dmScribe.rowCount}`);

  // Session summaries
  const sessions = await db.query<SessionRow>(
    `SELECT id, campaign_id, name, summary
       FROM sessions
      WHERE campaign_id = $1 AND summary IS NOT NULL`,
    [c.id]
  );
  for (const s of sessions.rows) {
    if (!s.summary) continue;
    const label = s.name ?? `Session ${s.id.slice(0, 8)}`;
    await upsertCapped({
      campaignId: c.id,
      sourceType: 'session_summary',
      sourceId: s.id,
      visibility: 'player',
      label: `Session summary: ${label}`,
      content: `Session: ${label}\n${s.summary}`,
    });
  }
  console.log(`  Session summaries: ${sessions.rowCount}`);

  // Player characters (party roster + full sheets + per-trait chunks)
  const characters = await db.query<CharacterRow>(
    `SELECT id, campaign_id, name, race, class, subclass, level, background,
            hp_current, hp_max, ac, spells, features, inventory, currency,
            traits, proficiencies, multiclass, personality
       FROM characters
      WHERE campaign_id = $1`,
    [c.id]
  );
  let totalTraits = 0;
  for (const ch of characters.rows) {
    const multiclassSummary = Array.isArray(ch.multiclass) && ch.multiclass.length > 0
      ? (ch.multiclass as Array<Record<string, unknown>>).map((e) => {
          const cls = typeof e.class === 'string' ? e.class : 'Unknown';
          const sub = typeof e.subclass === 'string' ? e.subclass : null;
          const lvl = typeof e.level === 'number' ? e.level : 0;
          return `${cls}${sub ? ` (${sub})` : ''} ${lvl}`;
        }).join(' / ')
      : `${ch.class}${ch.subclass ? ` (${ch.subclass})` : ''} ${ch.level}`;

    const publicContent = [
      `Character: ${ch.name}`,
      `Race: ${ch.race ?? 'unknown'}`,
      `Class: ${multiclassSummary}`,
      ch.background ? `Background: ${ch.background}` : null,
      `HP: ${ch.hp_current ?? '?'} / ${ch.hp_max ?? '?'}`,
      `AC: ${ch.ac ?? '?'}`,
    ].filter(Boolean).join('\n');
    await upsertCapped({
      campaignId: c.id,
      sourceType: 'character',
      sourceId: ch.id,
      visibility: 'player',
      label: `Character: ${ch.name}`,
      content: publicContent,
    });

    const spells = summarizeSpells(ch.spells);
    const runtimeFeatures = summarizeNamedArray(ch.features);
    const inventory = summarizeNamedArray(ch.inventory, 80);
    const traits = parseTraits(ch.traits);
    const traitNames = traits.map((t) => t.name).slice(0, 80).join(', ');
    const currency = ch.currency && typeof ch.currency === 'object'
      ? Object.entries(ch.currency as Record<string, unknown>)
          .filter(([, v]) => typeof v === 'number' && v > 0)
          .map(([k, v]) => `${v}${k}`)
          .join(' ')
      : '';
    const sheetParts = [
      `Character: ${ch.name}`,
      `Class: ${multiclassSummary}`,
      ch.race ? `Race: ${ch.race}` : null,
      ch.background ? `Background: ${ch.background}` : null,
      traitNames ? `Features & traits: ${traitNames}` : null,
      runtimeFeatures ? `Limited-use: ${runtimeFeatures}` : null,
      spells ? `Spells: ${spells}` : null,
      inventory ? `Inventory: ${inventory}` : null,
      currency ? `Currency: ${currency}` : null,
    ].filter(Boolean);
    await upsertCapped({
      campaignId: c.id,
      sourceType: 'character_sheet',
      sourceId: ch.id,
      visibility: 'dm',
      label: `Character sheet: ${ch.name}`,
      content: sheetParts.join('\n'),
    });

    // Per-trait embeddings. Clear any stale ones first, then upsert the
    // current catalog.
    await deleteCampaignEmbeddingsByPrefix('character_trait', `${ch.id}:`);
    for (const t of traits) {
      if (!t.description) continue;
      const content = [
        `Character: ${ch.name}`,
        `Feature: ${t.name} (${traitSourceLabel(t)})`,
        t.level ? `Gained at level ${t.level}` : null,
        '',
        t.description,
      ].filter(Boolean).join('\n');
      await upsertCapped({
        campaignId: c.id,
        sourceType: 'character_trait',
        sourceId: `${ch.id}:${t.slug}`,
        visibility: 'player',
        label: `${ch.name} — ${t.name}`,
        content,
      });
      totalTraits += 1;
    }
  }
  console.log(`  Characters: ${characters.rowCount} (traits indexed: ${totalTraits})`);
}

async function main(): Promise<void> {
  const campaigns = await fetchCampaigns();
  console.log(`Backfilling ${campaigns.length} campaign(s)...`);
  for (const c of campaigns) {
    await backfillCampaign(c);
  }
  await db.end();
  console.log('\nDone.');
}

main().catch(async (err) => {
  console.error('Backfill failed:', err);
  await db.end().catch(() => void 0);
  process.exit(1);
});
