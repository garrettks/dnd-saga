// Thin helpers that compose the embedding payloads for each entity type.
// Routes call the relevant helper after INSERT/UPDATE/DELETE; embedding work
// happens asynchronously via scheduleUpsertEmbedding / scheduleDeleteEmbedding
// so it never blocks the user-facing response.

import {
  scheduleUpsertEmbedding,
  scheduleDeleteEmbedding,
  scheduleDeleteEmbeddingsByPrefix,
} from './campaignEmbeddings';
import { query } from '../db/client';
import { normalizeTraitDisplayName } from './traitNames';

// ---- timeline events (structured narrative log) ----------------------------
//
// Indexes timeline rows for RAG. One row
// per `campaign_timeline_events` insert; the embedding visibility tracks the
// row's `visibility` so DM-only events stay out of player-facing RAG hits.

export function indexTimelineEvent(params: {
  campaignId: string;
  eventId: string;
  category: 'combat' | 'adventuring' | 'interaction';
  eventType: string;
  summary: string;
  visibility: 'public' | 'dm_only';
  sessionLabel?: string | null;
  sceneName?: string | null;
}): void {
  const headerParts = [
    `Timeline (${params.category}/${params.eventType})`,
    params.sessionLabel ? `Session: ${params.sessionLabel}` : null,
    params.sceneName ? `Scene: ${params.sceneName}` : null,
  ].filter(Boolean);

  const content = [headerParts.join(' · '), params.summary].filter(Boolean).join('\n');

  scheduleUpsertEmbedding({
    campaignId: params.campaignId,
    sourceType: 'timeline_event',
    sourceId: params.eventId,
    visibility: params.visibility === 'public' ? 'player' : 'dm',
    label: `Timeline: ${params.eventType.replace(/_/g, ' ')}`,
    content,
  });
}

export function removeTimelineEvent(eventId: string): void {
  scheduleDeleteEmbedding('timeline_event', eventId);
}

// ---- NPCs (split: public row + optional dm_notes row) ---------------------

export function indexNpc(params: {
  campaignId: string;
  npcId: string;
  name: string;
  description?: string | null;
  status?: string | null;
  notes?: string | null;
  dmNotes?: string | null;
  factionName?: string | null;
  locationName?: string | null;
  /** Party-wide + per-PC attitudes; included so Ask-mode RAG finds disposition answers. */
  dispositionSummary?: string | null;
}): void {
  const publicParts = [
    `NPC: ${params.name}`,
    params.status ? `Status: ${params.status}` : null,
    params.factionName ? `Faction: ${params.factionName}` : null,
    params.locationName ? `Location: ${params.locationName}` : null,
    params.description ? `Description: ${params.description}` : null,
    params.notes ? `Notes: ${params.notes}` : null,
    params.dispositionSummary?.trim()
      ? `Dispositions / attitudes: ${params.dispositionSummary.trim()}`
      : null,
  ].filter(Boolean);

  scheduleUpsertEmbedding({
    campaignId: params.campaignId,
    sourceType: 'npc',
    sourceId: params.npcId,
    visibility: 'player',
    label: `NPC: ${params.name}`,
    content: publicParts.join('\n'),
  });

  if (params.dmNotes && params.dmNotes.trim()) {
    const dmParts = [
      `NPC: ${params.name}`,
      params.dispositionSummary?.trim()
        ? `Dispositions / attitudes: ${params.dispositionSummary.trim()}`
        : null,
      `DM notes: ${params.dmNotes}`,
    ].filter(Boolean);
    scheduleUpsertEmbedding({
      campaignId: params.campaignId,
      sourceType: 'npc_dm',
      sourceId: params.npcId,
      visibility: 'dm',
      label: `NPC (DM notes): ${params.name}`,
      content: dmParts.join('\n'),
    });
  } else {
    scheduleDeleteEmbedding('npc_dm', params.npcId);
  }
}

/** Reload NPC row + disposition rows from DB and refresh embeddings (async-safe). */
export async function reindexNpcFromDatabase(
  campaignId: string,
  npcId: string
): Promise<void> {
  const { rows: [npc] } = await query<{
    name: string;
    description: string | null;
    status: string | null;
    notes: string | null;
    dmNotes: string | null;
    factionName: string | null;
    locationName: string | null;
  }>(
    `SELECT n.name, n.description, n.status, n.notes,
            n.dm_notes AS "dmNotes",
            f.name AS "factionName",
            l.name AS "locationName"
       FROM npcs n
       LEFT JOIN factions f ON f.id = n.faction_id
       LEFT JOIN locations l ON l.id = n.location_id
      WHERE n.id = $1 AND n.campaign_id = $2`,
    [npcId, campaignId]
  );
  if (!npc) return;

  const { rows: dispRows } = await query<{
    disposition: string;
    characterId: string | null;
    characterName: string | null;
  }>(
    `SELECT d.disposition,
            d.character_id AS "characterId",
            ch.name AS "characterName"
       FROM npc_dispositions d
       LEFT JOIN characters ch ON ch.id = d.character_id
      WHERE d.npc_id = $1
      ORDER BY d.character_id NULLS FIRST`,
    [npcId]
  );

  const dispositionSummary =
    dispRows.length === 0
      ? null
      : dispRows
          .map((d) => {
            const aud = d.characterId
              ? `toward ${d.characterName ?? 'PC'}`
              : 'toward party';
            return `${d.disposition} ${aud}`;
          })
          .join('; ');

  indexNpc({
    campaignId,
    npcId,
    name: npc.name,
    description: npc.description,
    status: npc.status,
    notes: npc.notes,
    dmNotes: npc.dmNotes,
    factionName: npc.factionName,
    locationName: npc.locationName,
    dispositionSummary,
  });
}

export function removeNpc(npcId: string): void {
  scheduleDeleteEmbedding('npc', npcId);
  scheduleDeleteEmbedding('npc_dm', npcId);
}

// ---- Locations (same split) ------------------------------------------------

export function indexLocation(params: {
  campaignId: string;
  locationId: string;
  name: string;
  description?: string | null;
  notes?: string | null;
  dmNotes?: string | null;
  isCurrent?: boolean;
}): void {
  const publicParts = [
    `Location: ${params.name}${params.isCurrent ? ' (current party location)' : ''}`,
    params.description ? `Description: ${params.description}` : null,
    params.notes ? `Notes: ${params.notes}` : null,
  ].filter(Boolean);

  scheduleUpsertEmbedding({
    campaignId: params.campaignId,
    sourceType: 'location',
    sourceId: params.locationId,
    visibility: 'player',
    label: `Location: ${params.name}`,
    content: publicParts.join('\n'),
  });

  if (params.dmNotes && params.dmNotes.trim()) {
    scheduleUpsertEmbedding({
      campaignId: params.campaignId,
      sourceType: 'location_dm',
      sourceId: params.locationId,
      visibility: 'dm',
      label: `Location (DM notes): ${params.name}`,
      content: `Location: ${params.name}\nDM notes: ${params.dmNotes}`,
    });
  } else {
    scheduleDeleteEmbedding('location_dm', params.locationId);
  }
}

export function removeLocation(locationId: string): void {
  scheduleDeleteEmbedding('location', locationId);
  scheduleDeleteEmbedding('location_dm', locationId);
}

// ---- Quests ----------------------------------------------------------------

export function indexQuest(params: {
  campaignId: string;
  questId: string;
  title: string;
  status: string;
  description?: string | null;
}): void {
  const parts = [
    `Quest: ${params.title}`,
    `Status: ${params.status}`,
    params.description ? `Description: ${params.description}` : null,
  ].filter(Boolean);

  scheduleUpsertEmbedding({
    campaignId: params.campaignId,
    sourceType: 'quest',
    sourceId: params.questId,
    visibility: 'player',
    label: `Quest: ${params.title}`,
    content: parts.join('\n'),
  });
}

export function removeQuest(questId: string): void {
  scheduleDeleteEmbedding('quest', questId);
}

// ---- Factions --------------------------------------------------------------

export function indexFaction(params: {
  campaignId: string;
  factionId: string;
  name: string;
  description?: string | null;
  standingLabel?: string | null;
  standingValue?: number | null;
}): void {
  const parts = [
    `Faction: ${params.name}`,
    params.standingLabel || params.standingValue !== null
      ? `Standing: ${params.standingLabel ?? ''} (${params.standingValue ?? 0})`
      : null,
    params.description ? `Description: ${params.description}` : null,
  ].filter(Boolean);

  scheduleUpsertEmbedding({
    campaignId: params.campaignId,
    sourceType: 'faction',
    sourceId: params.factionId,
    visibility: 'player',
    label: `Faction: ${params.name}`,
    content: parts.join('\n'),
  });
}

export function removeFaction(factionId: string): void {
  scheduleDeleteEmbedding('faction', factionId);
}

// ---- Characters (split: public identity + full sheet for DM) -------------

export interface CharacterIndexInput {
  campaignId: string;
  characterId: string;
  name: string;
  race?: string | null;
  class: string;
  subclass?: string | null;
  level: number;
  background?: string | null;
  hpCurrent?: number | null;
  hpMax?: number | null;
  ac?: number | null;
  spells?: unknown;
  features?: unknown;
  inventory?: unknown;
  currency?: unknown;
  // New, from DDB sync / link (see ddb.ts `collect*`).
  traits?: unknown;         // CharacterTrait[]
  proficiencies?: unknown;  // CharacterProficiencies
  multiclass?: unknown;     // MulticlassEntry[]
  personality?: unknown;    // { alignment, personalityTraits, ideals, bonds, flaws }
}

interface ParsedTrait {
  source: string;
  className?: string;
  subclass?: string;
  name: string;
  slug: string;
  description: string;
  level?: number | null;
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
      className: typeof o.className === 'string' ? o.className : undefined,
      subclass: typeof o.subclass === 'string' ? o.subclass : undefined,
      name: normalizeTraitDisplayName(name),
      slug: typeof o.slug === 'string' && o.slug ? o.slug : name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      description: typeof o.description === 'string' ? o.description : '',
      level: typeof o.level === 'number' ? o.level : null,
    });
  }
  return out;
}

function parseJson(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return null; }
  }
  return value;
}

function summarizeMulticlass(value: unknown): string {
  const parsed = parseJson(value);
  if (!Array.isArray(parsed) || parsed.length === 0) return '';
  return parsed
    .map((e) => {
      const o = e as Record<string, unknown>;
      const cls = typeof o.class === 'string' ? o.class : 'Unknown';
      const sub = typeof o.subclass === 'string' ? o.subclass : null;
      const lvl = typeof o.level === 'number' ? o.level : 0;
      return `${cls}${sub ? ` (${sub})` : ''} ${lvl}`;
    })
    .join(' / ');
}

function summarizeProficiencies(value: unknown): string[] {
  const p = parseJson(value) as Record<string, unknown> | null;
  if (!p || typeof p !== 'object') return [];
  const lines: string[] = [];
  for (const key of ['skills', 'savingThrows', 'expertise', 'languages', 'armor', 'weapons', 'tools'] as const) {
    const arr = p[key];
    if (Array.isArray(arr) && arr.length > 0) {
      lines.push(`${key}: ${arr.slice(0, 30).join(', ')}`);
    }
  }
  return lines;
}

function summarizePersonality(value: unknown): string[] {
  const p = parseJson(value) as Record<string, unknown> | null;
  if (!p || typeof p !== 'object') return [];
  const lines: string[] = [];
  if (typeof p.alignment === 'string' && p.alignment) lines.push(`Alignment: ${p.alignment}`);
  if (typeof p.personalityTraits === 'string' && p.personalityTraits) lines.push(`Personality: ${p.personalityTraits}`);
  if (typeof p.ideals === 'string' && p.ideals) lines.push(`Ideals: ${p.ideals}`);
  if (typeof p.bonds === 'string' && p.bonds) lines.push(`Bonds: ${p.bonds}`);
  if (typeof p.flaws === 'string' && p.flaws) lines.push(`Flaws: ${p.flaws}`);
  return lines;
}

// Summaries must fit the embedding model's context window (mxbai-embed-large
// is ~512 tokens). Raw character JSON blows past that, so we extract just the
// names/labels — good for semantic recall and cheap to embed.
export function summarizeNamedArray(value: unknown, limit = 60): string {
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
    // Grouped by level: { "1": [{name}, ...], ... } or { known: [...], prepared: [...] }
    const parts: string[] = [];
    for (const [key, val] of Object.entries(spells as Record<string, unknown>)) {
      const group = summarizeNamedArray(val, 40);
      if (group) parts.push(`${key}: ${group}`);
    }
    return parts.join(' | ');
  }
  return '';
}

export function indexCharacter(params: CharacterIndexInput): void {
  const traits = parseTraits(params.traits);
  const multiclassLine = summarizeMulticlass(params.multiclass);
  const classLine = multiclassLine
    || `${params.class}${params.subclass ? ` (${params.subclass})` : ''} ${params.level}`;

  // Public identity chunk — visible to all party members.
  const publicParts = [
    `Character: ${params.name}`,
    `Race: ${params.race ?? 'unknown'}`,
    `Class: ${classLine}`,
    params.background ? `Background: ${params.background}` : null,
    `HP: ${params.hpCurrent ?? '?'} / ${params.hpMax ?? '?'}`,
    `AC: ${params.ac ?? '?'}`,
  ].filter(Boolean) as string[];

  scheduleUpsertEmbedding({
    campaignId: params.campaignId,
    sourceType: 'character',
    sourceId: params.characterId,
    visibility: 'player',
    label: `Character: ${params.name}`,
    content: publicParts.join('\n'),
  });

  // Full sheet — DM-visible. Keep it compact (names/labels only) so it fits
  // the embedding context window. Details for individual features live in
  // per-trait chunks below and are pulled in via vector search on demand.
  const spells = summarizeSpells(params.spells);
  const runtimeFeatures = summarizeNamedArray(params.features);
  const inventory = summarizeNamedArray(params.inventory, 80);
  const traitNames = traits.map((t) => t.name).slice(0, 80).join(', ');
  const profLines = summarizeProficiencies(params.proficiencies);
  const personaLines = summarizePersonality(params.personality);
  const currency = params.currency && typeof params.currency === 'object'
    ? Object.entries(params.currency as Record<string, unknown>)
        .filter(([, v]) => typeof v === 'number' && v > 0)
        .map(([k, v]) => `${v}${k}`)
        .join(' ')
    : '';

  const sheetParts = [
    `Character: ${params.name}`,
    `Class: ${classLine}`,
    params.race ? `Race: ${params.race}` : null,
    params.background ? `Background: ${params.background}` : null,
    traitNames ? `Features & traits: ${traitNames}` : null,
    profLines.length ? `Proficiencies — ${profLines.join(' | ')}` : null,
    runtimeFeatures ? `Limited-use: ${runtimeFeatures}` : null,
    spells ? `Spells: ${spells}` : null,
    inventory ? `Inventory: ${inventory}` : null,
    currency ? `Currency: ${currency}` : null,
    personaLines.length ? personaLines.join(' | ') : null,
  ].filter(Boolean);

  scheduleUpsertEmbedding({
    campaignId: params.campaignId,
    sourceType: 'character_sheet',
    sourceId: params.characterId,
    visibility: 'dm',
    label: `Character sheet: ${params.name}`,
    // Hard cap as a safety net (mxbai-embed-large ~512 tokens ≈ 2000 chars).
    content: sheetParts.join('\n').slice(0, 1800),
  });

  // Per-trait chunks — one embedding per class/subclass/racial/feat/background
  // feature. This is what makes questions like "what does my subclass's
  // Divine Fury do?" retrievable. Visibility is `player` so the player
  // (owner) and DM both see their own PC's features via vector hits.
  //
  // Sweep stale trait rows first (a resync may have dropped a feat / bumped
  // a level and changed the set), then upsert the current catalog.
  scheduleDeleteEmbeddingsByPrefix('character_trait', `${params.characterId}:`);

  for (const t of traits) {
    if (!t.description) continue; // Names-only gives nothing to semantic search.
    const sourceLabel = labelForTraitSource(t);
    const content = [
      `Character: ${params.name}`,
      `Feature: ${t.name} (${sourceLabel})`,
      t.level ? `Gained at level ${t.level}` : null,
      '',
      t.description,
    ].filter(Boolean).join('\n');

    scheduleUpsertEmbedding({
      campaignId: params.campaignId,
      sourceType: 'character_trait',
      sourceId: `${params.characterId}:${t.slug}`,
      visibility: 'player',
      label: `${params.name} — ${t.name}`,
      content,
    });
  }
}

function labelForTraitSource(t: ParsedTrait): string {
  switch (t.source) {
    case 'subclass': return t.subclass ? `${t.subclass} feature` : 'subclass feature';
    case 'class':    return t.className ? `${t.className} feature` : 'class feature';
    case 'race':     return 'racial trait';
    case 'feat':     return 'feat';
    case 'background': return 'background feature';
    default:         return t.source;
  }
}

export function removeCharacter(characterId: string): void {
  scheduleDeleteEmbedding('character', characterId);
  scheduleDeleteEmbedding('character_sheet', characterId);
  scheduleDeleteEmbeddingsByPrefix('character_trait', `${characterId}:`);
}

// ---- Session summaries -----------------------------------------------------

export function indexSessionSummary(params: {
  campaignId: string;
  sessionId: string;
  name?: string | null;
  summary: string;
}): void {
  const label = params.name ?? `Session ${params.sessionId.slice(0, 8)}`;
  scheduleUpsertEmbedding({
    campaignId: params.campaignId,
    sourceType: 'session_summary',
    sourceId: params.sessionId,
    visibility: 'player',
    label: `Session summary: ${label}`,
    content: `Session: ${label}\n${params.summary}`,
  });
}

export function removeSessionSummary(sessionId: string): void {
  scheduleDeleteEmbedding('session_summary', sessionId);
}
