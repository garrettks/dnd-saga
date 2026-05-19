// Shared campaign-context assembly for conversational AI endpoints.
//
// Used by:
//   - POST /v1/campaigns/:campaignId/dm-ai/ask   (DM, includeDm: true)
//   - POST /v1/campaigns/:campaignId/characters/:characterId/advisor
//       (player, includeDm: false, viewerCharacterId set)
//
// DM-only data (dm_notes, dm_only timeline events) is gated behind
// `includeDm`. Player contexts never see it.
//
// Phase 1 note: legacy narrative tables were dropped in migration 021 and
// replaced by `campaign_timeline_events` (visibility-filtered below).
//
// Budgeting strategy:
//   - When a question is supplied we lean on vector retrieval for
//     narrative detail and only include trimmed roster/state slabs.
//   - Every free-text field is clamped before insertion so one verbose
//     NPC or location note can't dominate the prompt.
//   - Sections are appended in priority order (retrieval → party →
//     location/NPCs/quests → factions/inventory → sessions → DM-only).
//     Once the running token estimate exceeds `tokenBudget` we skip the
//     remaining lower-priority sections rather than truncating mid-row.
//
// The returned struct includes the realized token estimate so callers
// can log drift as a campaign grows without re-counting the string.
import { query } from '../db/client';
import { searchCampaignEmbeddings } from './campaignEmbeddings';
import { clampText, estimateTokens } from './chatContext';
import { normalizeTraitDisplayName } from './traitNames';
import { partyCharacterPredicate } from './partyRoster';

export interface CampaignContextOptions {
  includeDm: boolean;
  viewerCharacterId?: string;
  // When provided, the builder runs a vector search over campaign_embeddings
  // and prepends the top-k semantically relevant chunks to the structured
  // context. Safe to omit — the structured slabs still give decent coverage.
  question?: string;
  searchLimit?: number;
  // Callers that already embedded the question can pass the vector here to
  // skip the extra embedding round-trip inside searchCampaignEmbeddings.
  questionVector?: number[];
  // Soft token budget for the assembled context. Once exceeded, remaining
  // sections are skipped. Defaults to ~5000 which leaves room for system
  // instructions + chat history + response on an 8k-window model.
  tokenBudget?: number;
  // Max chars per inline retrieval chunk. Lower = smaller prompt. Default 350.
  inlineChunkChars?: number;
}

export interface CampaignContextResult {
  text: string;
  estimatedTokens: number;
  sectionsOmitted: string[];
}

interface CampaignRow {
  name: string;
  description: string | null;
}

interface CharacterRow {
  id: string;
  name: string;
  class: string;
  subclass: string | null;
  race: string | null;
  level: number;
  background: string | null;
  ownerUserId: string;
  hpCurrent: number | null;
  hpMax: number | null;
  ac: number | null;
  spells: unknown;
  inventory: unknown;
  currency: unknown;
  traits: unknown;
  proficiencies: unknown;
  multiclass: unknown;
}

interface NpcRow {
  name: string;
  description: string | null;
  status: string | null;
  notes: string | null;
  dmNotes: string | null;
  factionName: string | null;
  locationName: string | null;
}

interface LocationRow {
  name: string;
  description: string | null;
  notes: string | null;
  dmNotes: string | null;
  isCurrent: boolean;
}

interface QuestRow {
  id: string;
  title: string;
  status: string;
  description: string | null;
}

interface QuestObjectiveRow {
  questId: string;
  description: string;
  status: string;
}

interface FactionRow {
  name: string;
  description: string | null;
  standingValue: number;
  standingLabel: string | null;
}

interface InventoryRow {
  name: string;
  quantity: number;
  description: string | null;
}

interface CurrencyRow {
  cp: number;
  sp: number;
  ep: number;
  gp: number;
  pp: number;
}

interface SessionRow {
  name: string | null;
  summary: string | null;
  startedAt: string;
  endedAt: string | null;
}

interface InteractionSceneRow {
  id: string;
  name: string;
  status: 'active' | 'ended';
  startedAt: string;
  endedAt: string | null;
  finalSummary: string | null;
  locationName: string | null;
}

interface DispositionRow {
  npcId: string;
  npcName: string;
  characterName: string | null;
  disposition: string;
}

interface CharacterConditionRow {
  characterName: string;
  condition: string;
  source: string | null;
  notes: string | null;
  expiresAt: string | null;
}

interface TimelineRow {
  category: string;
  eventType: string;
  summary: string;
  occurredAt: string;
  sessionName: string | null;
  visibility: 'public' | 'dm_only';
}

function safeJson(value: unknown): string {
  if (value === null || value === undefined) return 'none';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function formatClassLine(c: CharacterRow): string {
  const mc = Array.isArray(c.multiclass) ? c.multiclass : null;
  if (mc && mc.length > 1) {
    const parts = mc.map((e) => {
      const o = e as Record<string, unknown>;
      const cls = typeof o.class === 'string' ? o.class : 'Unknown';
      const sub = typeof o.subclass === 'string' ? o.subclass : null;
      const lvl = typeof o.level === 'number' ? o.level : 0;
      return `${cls}${sub ? ` (${sub})` : ''} ${lvl}`;
    });
    return parts.join(' / ');
  }
  return `${c.class}${c.subclass ? ` / ${c.subclass}` : ''}, level ${c.level}`;
}

function summarizeTraitNames(value: unknown, limit = 40): string {
  if (!Array.isArray(value) || value.length === 0) return '';
  const names: string[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const name = (item as Record<string, unknown>).name;
    if (typeof name === 'string') names.push(normalizeTraitDisplayName(name));
    if (names.length >= limit) break;
  }
  return names.join(', ');
}

function summarizeProficiencyGroups(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  const p = value as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of ['skills', 'savingThrows', 'expertise', 'languages'] as const) {
    const arr = p[key];
    if (Array.isArray(arr) && arr.length > 0) {
      parts.push(`${key} ${arr.slice(0, 15).join('/')}`);
    }
  }
  return parts.join(' | ');
}

function formatCharacter(c: CharacterRow, fullSheet: boolean): string {
  const header = `- ${c.name} (${c.race ?? 'unknown race'} ${formatClassLine(c)})`;
  if (!fullSheet) {
    return `${header}, HP ${c.hpCurrent ?? '?'} / ${c.hpMax ?? '?'}, AC ${c.ac ?? '?'}`;
  }
  const lines = [
    header,
    c.background ? `  Background: ${c.background}` : null,
    `  HP: ${c.hpCurrent ?? '?'} / ${c.hpMax ?? '?'} | AC: ${c.ac ?? '?'}`,
  ].filter(Boolean) as string[];
  const traitNames = summarizeTraitNames(c.traits, 40);
  if (traitNames) lines.push(`  Features & traits: ${traitNames}`);
  const profSummary = summarizeProficiencyGroups(c.proficiencies);
  if (profSummary) lines.push(`  Proficiencies — ${profSummary}`);
  lines.push(`  Spells: ${safeJson(c.spells)}`);
  lines.push(`  Inventory: ${safeJson(c.inventory)}`);
  lines.push(`  Currency: ${safeJson(c.currency)}`);
  return lines.join('\n');
}

// Per-field caps for free-text columns. Budgets here are deliberately
// tight because the section limits already cap *row count*; without
// field caps one verbose NPC or location can still dominate the prompt.
const FIELD_CAPS = {
  description: 400,
  notes: 300,
  dmNotes: 300,
  questDescription: 300,
  sessionSummary: 400,
  timelineSummary: 500,
  eventData: 300,
} as const;

// Ordered append helper: tracks running token budget and drops sections
// once the budget is blown. Returns the final text and stats.
class SectionBuffer {
  private lines: string[] = [];
  private tokens = 0;
  private readonly budget: number;
  readonly omitted: string[] = [];

  constructor(budget: number) {
    this.budget = budget;
  }

  get exhausted(): boolean {
    return this.tokens >= this.budget;
  }

  get tokenEstimate(): number {
    return this.tokens;
  }

  // Append lines only when the remaining budget can cover them. `label`
  // is recorded in `omitted` when the section is skipped so we can log
  // what we dropped.
  push(label: string, lines: string[], opts: { force?: boolean } = {}): boolean {
    if (lines.length === 0) return false;
    const cost = lines.reduce((sum, l) => sum + estimateTokens(l), 0);
    if (!opts.force && this.tokens + cost > this.budget) {
      this.omitted.push(label);
      return false;
    }
    this.lines.push(...lines);
    this.tokens += cost;
    return true;
  }

  build(): string {
    return this.lines.join('\n');
  }
}

/** DM-only compact id ↔ name lines for structured LLM actions (UUIDs must match payloads). */
function buildDmEntityIdSection(
  characters: CharacterRow[],
  npcs: { id: string; name: string }[],
  locations: { id: string; name: string }[],
  factions: { id: string; name: string }[],
  quests: { id: string; name: string }[]
): string[] {
  const lines: string[] = [
    '',
    'ENTITY UUIDS (for <action> JSON and log_event.refs — copy exactly; never invent):',
  ];
  const pushBlock = (title: string, rows: { id: string; name: string }[], max: number) => {
    const sorted = [...rows].sort((a, b) => a.name.localeCompare(b.name));
    lines.push('', `${title} (${sorted.length}${sorted.length >= max ? '+' : ''}):`);
    const slice = sorted.slice(0, max);
    for (const r of slice) {
      lines.push(`  ${r.id}  ${r.name}`);
    }
    if (sorted.length > max) {
      lines.push(`  … and ${sorted.length - max} more not shown`);
    }
  };

  const partyChars = characters
    .map((c) => ({ id: c.id, name: c.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  pushBlock('Characters (party)', partyChars, 40);
  pushBlock('NPCs', npcs, 120);
  pushBlock('Locations', locations, 100);
  pushBlock('Factions', factions, 60);
  pushBlock('Quests', quests, 40);
  lines.push('');
  return lines;
}

export async function buildCampaignContext(
  campaignId: string,
  opts: CampaignContextOptions
): Promise<CampaignContextResult> {
  // When a question is supplied, vector retrieval carries the narrative
  // detail. In that mode the structured slabs only exist to provide roster
  // and state grounding, so we drop redundant long narrative slabs — the vector
  // chunks already cover them — and further trim roster tables.
  const hasRetrieval = Boolean(
    (opts.question && opts.question.trim()) || opts.questionVector
  );
  const limits = hasRetrieval
    ? {
        // When retrieval is on, structured slabs exist only to ground
        // the model in *current* state (who's in the party, where they
        // are, what's active). Narrative history is covered by vector
        // hits, so everything else can shrink.
        npcs: 6,
        locations: 4,
        quests: 5,
        factions: 4,
        inventory: 10,
        sessions: 3,
        timelinePublic: 0,
        timelineDm: 0,
      }
    : {
        npcs: 25,
        locations: 20,
        quests: 15,
        factions: 15,
        inventory: 30,
        sessions: 8,
        timelinePublic: 60,
        timelineDm: 30,
      };
  const tokenBudget = opts.tokenBudget ?? 5000;

  const [
    campaignRes,
    charactersRes,
    npcsRes,
    locationsRes,
    questsRes,
    questObjectivesRes,
    factionsRes,
    inventoryRes,
    currencyRes,
    sessionsRes,
    interactionScenesRes,
    dispositionsRes,
    characterConditionsRes,
    activeFeaturesRes,
    publicTimelineRes,
  ] = await Promise.all([
    query<CampaignRow>(
      `SELECT name, description FROM campaigns WHERE id = $1`,
      [campaignId]
    ),
    query<CharacterRow>(
      `SELECT id, name, class, subclass, race, level, background,
              owner_user_id AS "ownerUserId",
              hp_current AS "hpCurrent", hp_max AS "hpMax", ac,
              spells, inventory, currency,
              traits, proficiencies, multiclass
       FROM characters
       WHERE ${partyCharacterPredicate('characters')}
       ORDER BY name ASC`,
      [campaignId]
    ),
    query<NpcRow>(
      `SELECT n.name, n.description, n.status, n.notes,
              n.dm_notes AS "dmNotes",
              f.name AS "factionName",
              l.name AS "locationName"
       FROM npcs n
       LEFT JOIN factions f ON f.id = n.faction_id
       LEFT JOIN locations l ON l.id = n.location_id
       WHERE n.campaign_id = $1
       ORDER BY n.updated_at DESC
       LIMIT ${limits.npcs}`,
      [campaignId]
    ),
    query<LocationRow>(
      `SELECT name, description, notes, dm_notes AS "dmNotes",
              is_current_party_location AS "isCurrent"
       FROM locations
       WHERE campaign_id = $1
       ORDER BY is_current_party_location DESC, updated_at DESC
       LIMIT ${limits.locations}`,
      [campaignId]
    ),
    query<QuestRow>(
      `SELECT id, title, status, description
       FROM quests
       WHERE campaign_id = $1
       ORDER BY
         CASE status WHEN 'active' THEN 0 ELSE 1 END,
         updated_at DESC
       LIMIT ${limits.quests}`,
      [campaignId]
    ),
    query<QuestObjectiveRow>(
      `SELECT qo.quest_id AS "questId", qo.description, qo.status
       FROM quest_objectives qo
       JOIN quests q ON q.id = qo.quest_id
       WHERE q.campaign_id = $1
       ORDER BY qo.sort_order ASC`,
      [campaignId]
    ),
    query<FactionRow>(
      `SELECT name, description,
              standing_value AS "standingValue",
              standing_label AS "standingLabel"
       FROM factions
       WHERE campaign_id = $1
       ORDER BY updated_at DESC
       LIMIT ${limits.factions}`,
      [campaignId]
    ),
    query<InventoryRow>(
      `SELECT name, quantity, description
       FROM party_inventory
       WHERE campaign_id = $1
       ORDER BY added_at DESC
       LIMIT ${limits.inventory}`,
      [campaignId]
    ),
    query<CurrencyRow>(
      `SELECT cp, sp, ep, gp, pp
       FROM party_currency
       WHERE campaign_id = $1`,
      [campaignId]
    ),
    query<SessionRow>(
      `SELECT name, summary,
              started_at AS "startedAt",
              ended_at AS "endedAt"
       FROM sessions
       WHERE campaign_id = $1
       ORDER BY started_at DESC
       LIMIT ${limits.sessions}`,
      [campaignId]
    ),
    query<InteractionSceneRow>(
      `SELECT s.id,
              s.name,
              s.status,
              s.started_at AS "startedAt",
              s.ended_at AS "endedAt",
              s.final_summary AS "finalSummary",
              l.name AS "locationName"
         FROM interaction_scenes s
         LEFT JOIN locations l ON l.id = s.location_id
        WHERE s.campaign_id = $1
        ORDER BY s.started_at DESC
        LIMIT 20`,
      [campaignId]
    ),
    query<DispositionRow>(
      `SELECT n.id AS "npcId",
              n.name AS "npcName",
              ch.name AS "characterName",
              d.disposition
         FROM npc_dispositions d
         JOIN npcs n ON n.id = d.npc_id
         LEFT JOIN characters ch ON ch.id = d.character_id
        WHERE n.campaign_id = $1
        ORDER BY d.updated_at DESC
        LIMIT 40`,
      [campaignId]
    ),
    query<CharacterConditionRow>(
      `SELECT c.name AS "characterName",
              cc.condition,
              cc.source,
              cc.notes,
              cc.expires_at AS "expiresAt"
         FROM character_conditions cc
         JOIN characters c ON c.id = cc.character_id
        WHERE c.campaign_id = $1
        ORDER BY cc.applied_at DESC
        LIMIT 60`,
      [campaignId]
    ),
    query<{ characterName: string; featureName: string; expiresAtRound: number | null }>(
      `SELECT ch.name AS "characterName",
              caf.feature_name AS "featureName",
              caf.expires_at_round AS "expiresAtRound"
         FROM combatant_active_features caf
         JOIN encounter_combatants ec ON ec.id = caf.combatant_id
         JOIN characters ch ON ch.id = ec.character_id
         JOIN encounters e ON e.id = caf.encounter_id
        WHERE e.campaign_id = $1 AND caf.is_active = TRUE AND e.status = 'active'
        ORDER BY ch.name ASC`,
      [campaignId]
    ),
    limits.timelinePublic > 0
      ? query<TimelineRow>(
          `SELECT te.category,
                  te.event_type AS "eventType",
                  te.summary,
                  te.occurred_at AS "occurredAt",
                  te.visibility,
                  s.name AS "sessionName"
           FROM campaign_timeline_events te
           LEFT JOIN sessions s ON s.id = te.session_id
           WHERE te.campaign_id = $1
             AND te.visibility = 'public'
           ORDER BY te.occurred_at DESC
           LIMIT ${limits.timelinePublic}`,
          [campaignId]
        )
      : Promise.resolve({ rows: [] as TimelineRow[] }),
  ]);

  const campaign = campaignRes.rows[0];
  if (!campaign) {
    const fallback = 'No campaign record available.';
    return { text: fallback, estimatedTokens: estimateTokens(fallback), sectionsOmitted: [] };
  }

  // Run DM entity ID queries, DM timeline, and vector search in parallel with
  // each other (the main 14-query batch above already completed).
  const [dmIdResults, dmTimelineRes, relevantChunks] = await Promise.all([
    opts.includeDm
      ? Promise.all([
          query<{ id: string; name: string }>(
            `SELECT id, name FROM npcs WHERE campaign_id = $1 ORDER BY name ASC LIMIT 120`,
            [campaignId]
          ),
          query<{ id: string; name: string }>(
            `SELECT id, name FROM locations WHERE campaign_id = $1 ORDER BY name ASC LIMIT 100`,
            [campaignId]
          ),
          query<{ id: string; name: string }>(
            `SELECT id, name FROM factions WHERE campaign_id = $1 ORDER BY name ASC LIMIT 60`,
            [campaignId]
          ),
          query<{ id: string; title: string }>(
            `SELECT id, title FROM quests WHERE campaign_id = $1 ORDER BY updated_at DESC LIMIT 40`,
            [campaignId]
          ),
        ])
      : Promise.resolve(null),

    opts.includeDm && limits.timelineDm > 0
      ? query<TimelineRow>(
          `SELECT te.category,
                  te.event_type AS "eventType",
                  te.summary,
                  te.occurred_at AS "occurredAt",
                  te.visibility,
                  s.name AS "sessionName"
           FROM campaign_timeline_events te
           LEFT JOIN sessions s ON s.id = te.session_id
           WHERE te.campaign_id = $1
             AND te.visibility = 'dm_only'
           ORDER BY te.occurred_at DESC
           LIMIT ${limits.timelineDm}`,
          [campaignId]
        )
      : Promise.resolve(null),

    // Vector retrieval — failures are non-fatal; fall back to structured context.
    hasRetrieval
      ? searchCampaignEmbeddings({
          campaignId,
          question: opts.question ?? '',
          includeDm: opts.includeDm,
          limit: opts.searchLimit ?? 8,
          queryVector: opts.questionVector,
        }).catch((err) => {
          console.error('campaign embedding search failed; falling back to structured context only', err);
          return [] as Awaited<ReturnType<typeof searchCampaignEmbeddings>>;
        })
      : Promise.resolve([] as Awaited<ReturnType<typeof searchCampaignEmbeddings>>),
  ]);

  const dmTimeline: TimelineRow[] = dmTimelineRes?.rows ?? [];

  let dmEntityIdLines: string[] | null = null;
  if (dmIdResults) {
    const [npcIdRows, locIdRows, facIdRows, questIdRows] = dmIdResults;
    dmEntityIdLines = buildDmEntityIdSection(
      charactersRes.rows,
      npcIdRows.rows,
      locIdRows.rows,
      facIdRows.rows,
      questIdRows.rows.map((q) => ({ id: q.id, name: q.title }))
    );
  }

  // ---- Build text blocks ---------------------------------------------------
  //
  // Sections are pushed in priority order. Once the running budget is
  // blown, `SectionBuffer.push` starts dropping sections and recording
  // them in `omitted`. Highest priority lives at the top; lowest (stale
  // faction/inventory/session tail, full DM narrative) at the bottom.

  const buf = new SectionBuffer(tokenBudget);

  // Campaign header — always forced through, it's tiny and orienting.
  const headerLines: string[] = [`Campaign: ${campaign.name}`];
  const clampedAbout = clampText(campaign.description, FIELD_CAPS.description);
  if (clampedAbout) headerLines.push(`About: ${clampedAbout}`);
  buf.push('header', headerLines, { force: true });

  // Vector-retrieval hits. Highest signal per token when present.
  if (relevantChunks.length > 0) {
    // Stored chunks can be up to MAX_CONTENT_CHARS (1600). Trim aggressively
    // for prompt-eval cost — 350 chars is enough for the model to match entity IDs.
    const INLINE_CHUNK_CHARS = opts.inlineChunkChars ?? 350;
    const retrievalLines: string[] = ['', 'Most relevant records for this question (semantic search):'];
    for (const hit of relevantChunks) {
      const content = hit.content.length > INLINE_CHUNK_CHARS
        ? `${hit.content.slice(0, INLINE_CHUNK_CHARS)}…`
        : hit.content;
      retrievalLines.push(`- [${hit.label}] ${content}`);
    }
    // Forced: retrieval hits exist specifically because they match the
    // question. Skipping them defeats the whole point of the search.
    buf.push('retrieval', retrievalLines, { force: true });
  }

  // Party roster.
  // - DM sees every character's full sheet.
  // - Each player sees their own character's full sheet; other PCs are
  //   summarized (public stats only) to keep other players' sheets private.
  const partyLines: string[] = ['', 'Party members:'];
  if (charactersRes.rows.length === 0) {
    partyLines.push('- (no characters)');
  } else {
    for (const c of charactersRes.rows) {
      const fullSheet = opts.includeDm || opts.viewerCharacterId === c.id;
      partyLines.push(formatCharacter(c, fullSheet));
    }
  }
  // Forced: the model needs the roster to reason about "who's in the party".
  buf.push('party', partyLines, { force: true });

  if (dmEntityIdLines) {
    buf.push('entity-ids', dmEntityIdLines, { force: true });
  }

  // Current location callout — short and essential for "where are we?"
  // questions. Forced through.
  const currentLoc = locationsRes.rows.find((l) => l.isCurrent);
  if (currentLoc) {
    const locLines = ['', `Current party location: ${currentLoc.name}`];
    const clampedDesc = clampText(currentLoc.description, FIELD_CAPS.description);
    if (clampedDesc) locLines.push(`  ${clampedDesc}`);
    buf.push('current-location', locLines, { force: true });
  }

  // Locations list.
  const locationLines: string[] = ['', 'Locations:'];
  if (locationsRes.rows.length === 0) {
    locationLines.push('- (none recorded)');
  } else {
    for (const l of locationsRes.rows) {
      const desc = clampText(l.description, FIELD_CAPS.description);
      locationLines.push(`- ${l.name}${desc ? `: ${desc}` : ''}`);
      const notes = clampText(l.notes, FIELD_CAPS.notes);
      if (notes) locationLines.push(`  notes: ${notes}`);
      if (opts.includeDm) {
        const dmNotes = clampText(l.dmNotes, FIELD_CAPS.dmNotes);
        if (dmNotes) locationLines.push(`  [DM] ${dmNotes}`);
      }
    }
  }
  buf.push('locations', locationLines);

  // NPCs.
  const npcLines: string[] = ['', 'NPCs:'];
  if (npcsRes.rows.length === 0) {
    npcLines.push('- (none recorded)');
  } else {
    for (const n of npcsRes.rows) {
      const loc = n.locationName ? ` @ ${n.locationName}` : '';
      const fac = n.factionName ? ` [${n.factionName}]` : '';
      npcLines.push(`- ${n.name}${loc}${fac}${n.status ? ` (${n.status})` : ''}`);
      const desc = clampText(n.description, FIELD_CAPS.description);
      if (desc) npcLines.push(`  ${desc}`);
      const notes = clampText(n.notes, FIELD_CAPS.notes);
      if (notes) npcLines.push(`  notes: ${notes}`);
      if (opts.includeDm) {
        const dmNotes = clampText(n.dmNotes, FIELD_CAPS.dmNotes);
        if (dmNotes) npcLines.push(`  [DM] ${dmNotes}`);
      }
    }
  }
  buf.push('npcs', npcLines);

  // Quests + objectives.
  const questLines: string[] = ['', 'Quests:'];
  if (questsRes.rows.length === 0) {
    questLines.push('- (none)');
  } else {
    const objectivesByQuest = new Map<string, QuestObjectiveRow[]>();
    for (const o of questObjectivesRes.rows) {
      const existing = objectivesByQuest.get(o.questId) ?? [];
      existing.push(o);
      objectivesByQuest.set(o.questId, existing);
    }
    for (const q of questsRes.rows) {
      const desc = clampText(q.description, FIELD_CAPS.questDescription);
      questLines.push(`- [${q.status}] ${q.title}${desc ? ` — ${desc}` : ''}`);
      const objs = objectivesByQuest.get(q.id) ?? [];
      for (const o of objs) {
        questLines.push(`  • (${o.status}) ${o.description}`);
      }
    }
  }
  buf.push('quests', questLines);

  // Factions.
  const factionLines: string[] = ['', 'Factions:'];
  if (factionsRes.rows.length === 0) {
    factionLines.push('- (none)');
  } else {
    for (const f of factionsRes.rows) {
      const stand = f.standingLabel ? `${f.standingLabel} (${f.standingValue})` : `${f.standingValue}`;
      const desc = clampText(f.description, FIELD_CAPS.description);
      factionLines.push(`- ${f.name} — standing: ${stand}${desc ? ` — ${desc}` : ''}`);
    }
  }
  buf.push('factions', factionLines);

  // Party pool (currency + shared inventory).
  const currency = currencyRes.rows[0];
  const inventoryLines: string[] = [];
  if (currency) {
    inventoryLines.push(
      '',
      `Party currency: ${currency.pp} pp, ${currency.gp} gp, ${currency.ep} ep, ${currency.sp} sp, ${currency.cp} cp`
    );
  }
  inventoryLines.push('Party inventory:');
  if (inventoryRes.rows.length === 0) {
    inventoryLines.push('- (empty)');
  } else {
    for (const i of inventoryRes.rows) {
      const desc = clampText(i.description, FIELD_CAPS.notes);
      inventoryLines.push(`- ${i.quantity}× ${i.name}${desc ? ` — ${desc}` : ''}`);
    }
  }
  buf.push('party-pool', inventoryLines);

  // Sessions (headline entries only — full narratives live in embeddings).
  const sessionLines: string[] = ['', 'Recent sessions (newest first):'];
  if (sessionsRes.rows.length === 0) {
    sessionLines.push('- (none)');
  } else {
    for (const s of sessionsRes.rows) {
      const label = s.name ?? new Date(s.startedAt).toISOString().slice(0, 10);
      const summary = clampText(s.summary, FIELD_CAPS.sessionSummary) ?? 'no summary';
      sessionLines.push(`- ${label}${s.endedAt ? '' : ' (active)'}: ${summary}`);
    }
  }
  buf.push('sessions', sessionLines);

  const sceneLines: string[] = ['', 'Interaction scenes (newest first):'];
  if (interactionScenesRes.rows.length === 0) {
    sceneLines.push('- (none)');
  } else {
    for (const s of interactionScenesRes.rows) {
      const locationPart = s.locationName ? ` @ ${s.locationName}` : '';
      const summary = clampText(s.finalSummary, FIELD_CAPS.sessionSummary);
      sceneLines.push(`- [${s.status}] ${s.name}${locationPart}${summary ? ` — ${summary}` : ''}`);
    }
  }
  buf.push('interaction-scenes', sceneLines);

  const dispositionLines: string[] = ['', 'NPC dispositions (current attitudes):'];
  if (dispositionsRes.rows.length === 0) {
    dispositionLines.push('- (none recorded)');
  } else {
    for (const d of dispositionsRes.rows) {
      const audience = d.characterName ? `toward ${d.characterName}` : 'toward party';
      dispositionLines.push(
        `- ${d.npcName} (ENTITY UUID: ${d.npcId}): ${d.disposition} (${audience})`
      );
    }
  }
  buf.push('npc-dispositions', dispositionLines, { force: true });

  const conditionLines: string[] = ['', 'Character conditions:'];
  if (characterConditionsRes.rows.length === 0) {
    conditionLines.push('- (none)');
  } else {
    for (const c of characterConditionsRes.rows) {
      const source = c.source ? ` from ${c.source}` : '';
      const notes = c.notes ? ` — ${clampText(c.notes, FIELD_CAPS.notes)}` : '';
      const expires = c.expiresAt ? ` (expires ${new Date(c.expiresAt).toISOString().slice(0, 16).replace('T', ' ')})` : '';
      conditionLines.push(`- ${c.characterName}: ${c.condition}${source}${expires}${notes}`);
    }
  }
  buf.push('character-conditions', conditionLines);

  if (activeFeaturesRes.rows.length > 0) {
    const activeFeatLines: string[] = ['', 'Active features in combat:'];
    for (const af of activeFeaturesRes.rows) {
      const expiry = af.expiresAtRound != null ? ` (ends round ${af.expiresAtRound})` : '';
      activeFeatLines.push(`- ${af.characterName} — ${af.featureName}${expiry}`);
    }
    buf.push('active-combat-features', activeFeatLines);
  }

  // Public timeline (replaces legacy session_events).
  // Skipped entirely when vector retrieval is active — semantic hits already
  // surface the relevant entries.
  if (limits.timelinePublic > 0) {
    const timelineLines: string[] = ['', 'Timeline (public events, newest first):'];
    if (publicTimelineRes.rows.length === 0) {
      timelineLines.push('- (none)');
    } else {
      for (const e of publicTimelineRes.rows) {
        const when = new Date(e.occurredAt).toISOString().slice(0, 16).replace('T', ' ');
        const sess = e.sessionName ? ` [${e.sessionName}]` : '';
        const summary = clampText(e.summary, FIELD_CAPS.timelineSummary) ?? '';
        timelineLines.push(`- ${when}${sess} ${e.category}/${e.eventType}: ${summary}`);
      }
    }
    buf.push('timeline-public', timelineLines);
  }

  // DM-only timeline events (replaces legacy DM narrative tables).
  // slabs). Lowest priority — vector retrieval already surfaces relevant
  // entries when a question is supplied.
  if (opts.includeDm && limits.timelineDm > 0) {
    const dmLines: string[] = ['', '[DM ONLY] Timeline (private events, newest first):'];
    if (dmTimeline.length === 0) {
      dmLines.push('- (none)');
    } else {
      for (const e of dmTimeline) {
        const when = new Date(e.occurredAt).toISOString().slice(0, 16).replace('T', ' ');
        const summary = clampText(e.summary, FIELD_CAPS.timelineSummary) ?? '';
        dmLines.push(`- ${when} ${e.category}/${e.eventType}: ${summary}`);
      }
    }
    buf.push('timeline-dm', dmLines);
  }

  return {
    text: buf.build(),
    estimatedTokens: buf.tokenEstimate,
    sectionsOmitted: buf.omitted,
  };
}
