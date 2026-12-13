import { Router, Response } from 'express';
import { z } from 'zod';
import multer from 'multer';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { AuthRequest } from '../types';
import { query } from '../db/client';
import { assertRole } from './campaigns';
import { publish } from '../events';
import { mapDdbToCharacter, syncDdbCombatConfig, type DdbCharacterData } from '../services/ddb';
import { saveCharacterAvatar, deleteCharacterAvatar } from '../services/avatarStorage';
import { createChatProvider, type ChatMessage } from '../services/chat';
import { buildCampaignContext } from '../services/campaignContext';
import {
  buildRetrievalQuery,
  clampHistory,
  PLAYER_ENEMY_HEALTH_RULE,
  redactEnemyHealthFromSrdContent,
} from '../services/chatContext';
import { createEmbeddingProvider } from '../services/embedding';
import {
  ACTION_SYSTEM_PROMPT,
  ActionSchema,
  StreamingActionFilter,
  applyAction,
  type ActionProposal,
} from '../services/characterActions';
import {
  indexCharacter,
  removeCharacter,
  summarizeNamedArray,
} from '../services/campaignEmbeddingWrites';
import { clampText } from '../services/chatContext';
import { normalizeTraitDisplayName } from '../services/traitNames';
import { getCharacterConditions } from '../services/worldActions';
import {
  assertCanEditCharacter,
  canViewFullCharacter,
} from '../services/characterAccess';
import { partyCharacterPredicate } from '../services/partyRoster';
import {
  CustomActionSchema,
  CUSTOM_ACTION_COLUMNS,
  customActionValues,
  listCustomActions,
} from '../services/customActions';
import { syncCompanionToLinkedNpc } from '../services/npcCompanionSync';
import { loadCharacterAttackOptions } from '../services/combatRulesEngine';

async function fetchOpen5eSubclassTraits(subclassName: string): Promise<object[]> {
  try {
    const url = `https://api.open5e.com/v2/classes/?name__icontains=${encodeURIComponent(subclassName)}&subclass_of__isnull=false&limit=10&fields=name,key,features,subclass_of`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    if (!res.ok) return [];
    const json = await res.json() as {
      results: Array<{
        name: string;
        features: Array<{ name: string; desc: string; gained_at: Array<{ level: number }> }>;
      }>;
    };
    const match = json.results.find(r => r.name.toLowerCase() === subclassName.toLowerCase())
                ?? json.results[0];
    if (!match) return [];
    const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    return match.features.map(f => ({
      source: 'subclass',
      name: f.name,
      slug: `subclass-${slug(subclassName)}-${slug(f.name)}`,
      description: f.desc,
      level: f.gained_at?.[0]?.level ?? null,
      subclass: match.name,
    }));
  } catch {
    return [];
  }
}

function isMissingColumnError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && err.code === '42703';
}

// Budget for the CHARACTER PROFILE section in the advisor system prompt.
// ~3000 chars ≈ 750 tokens. With ~5000 tokens for campaign context + ~1500
// for SRD + chat history, this leaves room on an 8k-window model.
const PROFILE_BLOCK_CHAR_BUDGET = 3000;
const PROFILE_TRAIT_CHAR_BUDGET = 240;

interface ProfileBlockInput {
  traits: unknown;
  proficiencies: unknown;
  multiclass: unknown;
  personality: unknown;
  defaultClassLine: string;
}

interface IdentityIntent {
  class: boolean;
  subclass: boolean;
  level: boolean;
}

function detectIdentityIntent(message: string): IdentityIntent | null {
  const text = message.toLowerCase().trim();
  if (!text) return null;

  const asksClass = /\bclass\b/.test(text);
  const asksSubclass = /\bsubclass\b|\barchetype\b/.test(text);
  const asksLevel = /\blevel\b/.test(text);
  if (!asksClass && !asksSubclass && !asksLevel) return null;

  const asksMechanics = /\b(feature|features|ability|abilities|work|works|mechanic|mechanics|do|does|use)\b/.test(
    text
  );
  if (asksMechanics) return null;

  const hasIdentityCue =
    /\b(what|which|tell me|remind|is|are)\b/.test(text) ||
    /\b(my|his|her|their)\s+(class|subclass|level)\b/.test(text) ||
    text.length <= 40;
  if (!hasIdentityCue) return null;

  return {
    class: asksClass && !asksSubclass,
    subclass: asksSubclass,
    level: asksLevel,
  };
}

function buildIdentityAnswer(
  character: { class: string; subclass: string | null; level: number },
  intent: IdentityIntent
): string {
  const lines: string[] = [];
  const includeAll = !intent.class && !intent.subclass && !intent.level;
  if (intent.class || includeAll) lines.push(`- Class: **${character.class}**`);
  if (intent.subclass || includeAll) {
    lines.push(
      `- Subclass: **${character.subclass ? character.subclass : 'None recorded'}**`
    );
  }
  if (intent.level || includeAll) lines.push(`- Level: **${character.level}**`);
  return lines.join('\n');
}

function parseProfileJson(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return null; }
  }
  return value;
}

// Assembles a compact, readable profile block for the viewer's own character.
function buildSpellSlotBlock(
  spellSlots:    Record<string, number> | null,
  spellSlotsMax: Record<string, number> | null,
): string | null {
  if (!spellSlots || !spellSlotsMax) return null;
  const levels = Object.keys(spellSlotsMax)
    .map(Number)
    .filter((n) => !isNaN(n) && (spellSlotsMax[String(n)] ?? 0) > 0)
    .sort((a, b) => a - b);
  if (levels.length === 0) return null;
  const rows = levels.map(
    (lvl) => `  L${lvl}: ${spellSlots[String(lvl)] ?? 0} / ${spellSlotsMax[String(lvl)]} remaining`
  );
  return `Spell slots:\n${rows.join('\n')}`;
}

// Order: class breakdown → racial/feat/background/subclass/class features with
// clamped descriptions → proficiencies → personality. Features with empty
// descriptions degrade to a name-only list so the model at least knows they
// exist. Total output is capped at PROFILE_BLOCK_CHAR_BUDGET; anything past
// the cap gets dropped (a note is appended so the model knows more exist).
function buildCharacterProfileBlock(input: ProfileBlockInput): string {
  const out: string[] = [];

  const mc = parseProfileJson(input.multiclass);
  if (Array.isArray(mc) && mc.length > 0) {
    const parts = mc.map((e) => {
      const o = e as Record<string, unknown>;
      const cls = typeof o.class === 'string' ? o.class : 'Unknown';
      const sub = typeof o.subclass === 'string' ? o.subclass : null;
      const lvl = typeof o.level === 'number' ? o.level : 0;
      return `${cls}${sub ? ` (${sub})` : ''} ${lvl}`;
    });
    out.push(`Class breakdown: ${parts.join(' / ')}`);
  } else {
    out.push(`Class: ${input.defaultClassLine}`);
  }

  const traits = parseProfileJson(input.traits);
  // Group by source so the model sees subclass features distinctly — that's
  // the most common "what does this feature do?" category.
  if (Array.isArray(traits) && traits.length > 0) {
    const groups: Record<string, Array<{ name: string; description: string; level: number | null; subclass?: string }>> = {
      subclass: [], race: [], feat: [], background: [], class: [],
    };
    for (const t of traits) {
      if (!t || typeof t !== 'object') continue;
      const o = t as Record<string, unknown>;
      const src = typeof o.source === 'string' ? o.source : 'other';
      const nameRaw = typeof o.name === 'string' ? o.name : null;
      const name = nameRaw ? normalizeTraitDisplayName(nameRaw) : null;
      if (!name) continue;
      const bucket = groups[src] ?? (groups[src] = []);
      bucket.push({
        name,
        description: typeof o.description === 'string' ? o.description : '',
        level: typeof o.level === 'number' ? o.level : null,
        subclass: typeof o.subclass === 'string' ? o.subclass : undefined,
      });
    }

    const headings: Record<string, string> = {
      subclass: 'Subclass features',
      race: 'Racial traits',
      feat: 'Feats',
      background: 'Background feature',
      class: 'Class features',
    };

    for (const key of ['subclass', 'race', 'feat', 'background', 'class']) {
      const items = groups[key];
      if (!items || items.length === 0) continue;
      out.push('', `${headings[key]}:`);
      for (const item of items) {
        const desc = clampText(item.description, PROFILE_TRAIT_CHAR_BUDGET);
        const header = `- ${item.name}${item.level ? ` (L${item.level})` : ''}${item.subclass && key === 'subclass' ? ` — ${item.subclass}` : ''}`;
        out.push(desc ? `${header}: ${desc}` : header);
      }
    }
  }

  const prof = parseProfileJson(input.proficiencies) as Record<string, unknown> | null;
  if (prof && typeof prof === 'object') {
    const profLines: string[] = [];
    const pushList = (label: string, key: string, limit = 30) => {
      const arr = prof[key];
      if (Array.isArray(arr) && arr.length > 0) {
        profLines.push(`- ${label}: ${arr.slice(0, limit).join(', ')}`);
      }
    };
    pushList('Skills', 'skills');
    pushList('Expertise', 'expertise');
    pushList('Saves', 'savingThrows');
    pushList('Languages', 'languages');
    pushList('Armor', 'armor');
    pushList('Weapons', 'weapons');
    pushList('Tools', 'tools');
    if (profLines.length > 0) {
      out.push('', 'Proficiencies:', ...profLines);
    }
  }

  const personality = parseProfileJson(input.personality) as Record<string, unknown> | null;
  if (personality && typeof personality === 'object') {
    const pLines: string[] = [];
    if (typeof personality.alignment === 'string' && personality.alignment) pLines.push(`- Alignment: ${personality.alignment}`);
    for (const [key, label] of [['personalityTraits', 'Personality'], ['ideals', 'Ideals'], ['bonds', 'Bonds'], ['flaws', 'Flaws']] as const) {
      const v = personality[key];
      if (typeof v === 'string' && v.trim()) pLines.push(`- ${label}: ${clampText(v, 200)}`);
    }
    if (pLines.length > 0) {
      out.push('', 'Personality:', ...pLines);
    }
  }

  const joined = out.join('\n');
  if (joined.length <= PROFILE_BLOCK_CHAR_BUDGET) return joined;
  return `${joined.slice(0, PROFILE_BLOCK_CHAR_BUDGET).trimEnd()}\n…[profile truncated; more details available via semantic search]`;
}

export async function reindexCharacter(
  campaignId: string,
  characterId: string
): Promise<void> {
  const { rows: [c] } = await query<{
    name: string;
    race: string | null;
    class: string;
    subclass: string | null;
    level: number;
    background: string | null;
    hpCurrent: number | null;
    hpMax: number | null;
    ac: number | null;
    spells: unknown;
    features: unknown;
    inventory: unknown;
    currency: unknown;
    traits: unknown;
    proficiencies: unknown;
    multiclass: unknown;
    personality: unknown;
  }>(
    `SELECT name, race, class, subclass, level, background,
            hp_current AS "hpCurrent",
            hp_max AS "hpMax",
            ac, spells, features, inventory, currency,
            traits, proficiencies, multiclass, personality
       FROM characters
      WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!c) return;
  indexCharacter({
    campaignId,
    characterId,
    name: c.name,
    race: c.race,
    class: c.class,
    subclass: c.subclass,
    level: c.level,
    background: c.background,
    hpCurrent: c.hpCurrent,
    hpMax: c.hpMax,
    ac: c.ac,
    spells: c.spells,
    features: c.features,
    inventory: c.inventory,
    currency: c.currency,
    traits: c.traits,
    proficiencies: c.proficiencies,
    multiclass: c.multiclass,
    personality: c.personality,
  });
}

const router = Router({ mergeParams: true });
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
});
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

// GET /v1/campaigns/:campaignId/characters
//
// Returns the party: player-owned PCs plus DM-created companion characters.
router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const { userId } = req.user!;
  const role = await assertRole(userId, campaignId, 'any');

  const { rows } = await query(
    `SELECT c.id AS "characterId", c.name, c.class, c.level,
            c.hp_current AS "hpCurrent", c.hp_max AS "hpMax",
            c.owner_user_id AS "ownerId",
            COALESCE(c.kind, 'pc') AS kind,
            c.linked_npc_id AS "linkedNpcId",
            c.assigned_user_id AS "assignedUserId"
       FROM characters c
      WHERE ${partyCharacterPredicate('c')}
      ORDER BY c.name ASC`,
    [campaignId]
  );

  // Players cannot see enemy HP — redact for non-DM
  const characters = role === 'dm'
    ? rows
    : rows.map((c) => (
        c.ownerId === userId || c.assignedUserId === userId
          ? c
          : { ...c, hpCurrent: null, hpMax: null }
      ));

  res.json(characters);
});

const CreateCharacterSchema = z.object({
  name: z.string().min(1).max(100),
  class: z.string().min(1).max(50),
  subclass: z.string().optional(),
  level: z.number().int().min(1).max(20).default(1),
  hpMax: z.number().int().min(1).optional(),
  ac: z.number().int().optional(),
  ddbCharacterId: z.string().optional(),
});

// POST /v1/campaigns/:campaignId/characters
router.post('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId } = req.params;
  const { userId } = req.user!;
  await assertRole(userId, campaignId, 'any');

  const body = CreateCharacterSchema.parse(req.body);
  const { rows: [character] } = await query<{
    characterId: string;
    name: string;
    class: string;
    level: number;
    hpCurrent: number | null;
    hpMax: number | null;
  }>(
    `INSERT INTO characters (campaign_id, owner_user_id, name, class, subclass, level, hp_current, hp_max, ac, ddb_character_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8, $9)
     RETURNING id AS "characterId", name, class, level, hp_current AS "hpCurrent", hp_max AS "hpMax"`,
    [campaignId, userId, body.name, body.class, body.subclass ?? null,
     body.level, body.hpMax ?? null, body.ac ?? null, body.ddbCharacterId ?? null]
  );

  await reindexCharacter(campaignId, character.characterId);

  res.status(201).json(character);
});

// GET /v1/campaigns/:campaignId/characters/:characterId
router.get('/:characterId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  const { userId } = req.user!;
  const role = await assertRole(userId, campaignId, 'any');

  const { rows: [character] } = await query(
    `SELECT
       id AS "characterId",
       campaign_id AS "campaignId",
       owner_user_id AS "ownerUserId",
       COALESCE(kind, 'pc') AS kind,
       linked_npc_id AS "linkedNpcId",
       assigned_user_id AS "assignedUserId",
       name,
       ddb_character_id AS "ddbCharacterId",
       class,
       subclass,
       level,
       race,
       background,
       str, dex, con, int, wis, cha,
       hp_current AS "hpCurrent",
       hp_max AS "hpMax",
       hp_temp AS "hpTemp",
       ac,
       speed,
       initiative_modifier AS "initiativeModifier",
       proficiency_bonus AS "proficiencyBonus",
       spell_slots AS "spellSlots",
       spell_slots_max AS "spellSlotsMax",
       features,
       spells,
       inventory,
       saving_throws AS "savingThrows",
       skills,
       currency,
       raw_ddb_json AS "rawDdbJson",
       last_synced_at AS "lastSyncedAt",
       notes,
       avatar_url AS "avatarUrl",
       avatar_storage_key AS "avatarStorageKey",
       traits,
       proficiencies,
       multiclass,
       personality,
       speeds,
       senses,
       passive_perception AS "passivePerception",
       passive_insight AS "passiveInsight",
       passive_investigation AS "passiveInvestigation",
       hit_dice AS "hitDice",
       death_save_successes AS "deathSaveSuccesses",
       death_save_failures AS "deathSaveFailures",
       damage_resistances AS "damageResistances",
       damage_immunities AS "damageImmunities",
       damage_vulnerabilities AS "damageVulnerabilities",
       condition_immunities AS "conditionImmunities",
       active_conditions AS "activeConditions",
       inspiration,
       spellcasting,
       attacks,
       hit_dice_current AS "hitDiceCurrent",
       arcane_recovery_used AS "arcaneRecoveryUsed",
       backstory,
       custom_subclass_traits AS "customSubclassTraits"
     FROM characters
     WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!character) throw new AppError(404, 'Character not found');

  // Only owner or DM gets full detail. Party members get a small public slice
  // — name/class/level/HP/AC plus CON, which the rest view needs to display
  // each PC's hit-die modifier on their card.
  if (!canViewFullCharacter({
    ownerUserId: character.ownerUserId as string,
    kind: character.kind as 'pc' | 'companion',
    assignedUserId: character.assignedUserId as string | null,
  }, userId, role)) {
    const { characterId: id, name, class: cls, level, hpCurrent, hpMax, ac, con, kind, linkedNpcId, assignedUserId } = character;
    return res.json({ characterId: id, name, class: cls, level, hpCurrent, hpMax, ac, con, kind, linkedNpcId, assignedUserId });
  }

  // Merge DDB-derived attacks with manually-authored attacks, custom attack
  // profiles, and custom weapons. Combat uses the same resolver so the sheet
  // and encounter attack picker stay in sync.
  character.attacks = await loadCharacterAttackOptions(characterId, campaignId);
  character.customActions = await listCustomActions(characterId, campaignId);

  // Supplement DDB traits with manually-imported subclass features when DDB didn't return any
  const hasDdbSubclassTraits = (character.traits ?? []).some(
    (t: { source: string }) => t.source === 'subclass'
  );
  if (!hasDdbSubclassTraits && character.customSubclassTraits?.length) {
    character.traits = [...(character.traits ?? []), ...character.customSubclassTraits];
  }
  delete character.customSubclassTraits;

  res.json(character);
});

// GET /v1/campaigns/:campaignId/characters/:characterId/conditions
router.get('/:characterId/conditions', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  const { userId } = req.user!;
  const role = await assertRole(userId, campaignId, 'any');
  await assertCanEditCharacter(campaignId, characterId, userId, role);
  const rows = await getCharacterConditions(characterId, campaignId);
  res.json(rows);
});

// Ability score / skill / save entry shapes mirror what GET returns and the
// sheet reads (mod-based), so manual companion authoring stays render-compatible.
const SavingThrowEntrySchema = z.object({
  mod: z.number().int(),
  proficient: z.boolean(),
});
const SkillEntrySchema = z.object({
  mod: z.number().int(),
  proficient: z.boolean(),
  expertise: z.boolean(),
  ability: z.string(),
});

const CharacterPatchSchema = z.object({
  // Runtime fields editable by owner / assigned companion controller / DM.
  name:      z.string().min(1).max(100).optional(),
  level:     z.number().int().min(1).max(20).optional(),
  hpCurrent: z.number().int().optional(),
  hpTemp:    z.number().int().min(0).optional(),
  hpMax:     z.number().int().min(1).optional(),
  ac:        z.number().int().optional(),
  subclass:  z.string().max(100).nullable().optional(),

  // Full sheet-authoring fields — DM-only, companions only (see gate below).
  class:                z.string().min(1).max(50).optional(),
  race:                 z.string().max(100).nullable().optional(),
  background:           z.string().max(100).nullable().optional(),
  speed:                z.number().int().min(0).max(1000).optional(),
  initiativeModifier:   z.number().int().min(-20).max(20).optional(),
  proficiencyBonus:     z.number().int().min(0).max(20).optional(),
  str: z.number().int().min(1).max(30).optional(),
  dex: z.number().int().min(1).max(30).optional(),
  con: z.number().int().min(1).max(30).optional(),
  int: z.number().int().min(1).max(30).optional(),
  wis: z.number().int().min(1).max(30).optional(),
  cha: z.number().int().min(1).max(30).optional(),
  damageResistances:    z.array(z.string()).optional(),
  damageImmunities:     z.array(z.string()).optional(),
  damageVulnerabilities: z.array(z.string()).optional(),
  conditionImmunities:  z.array(z.string()).optional(),
  savingThrows:         z.record(z.string(), SavingThrowEntrySchema).optional(),
  skills:               z.record(z.string(), SkillEntrySchema).optional(),
  senses:               z.record(z.string(), z.number()).optional(),
  proficiencies:        z.record(z.string(), z.array(z.string())).optional(),
  spellSlotsMax:        z.record(z.string(), z.number().int().min(0)).optional(),
  spellcasting:         z.array(z.record(z.string(), z.unknown())).optional(),
  spells:               z.array(z.record(z.string(), z.unknown())).optional(),
  traits:               z.array(z.record(z.string(), z.unknown())).optional(),
  features:             z.array(z.record(z.string(), z.unknown())).optional(),
  hitDice:              z.array(z.record(z.string(), z.unknown())).optional(),
  passivePerception:    z.number().int().nullable().optional(),
  passiveInsight:       z.number().int().nullable().optional(),
  passiveInvestigation: z.number().int().nullable().optional(),
  inspiration:          z.boolean().optional(),
  backstory:            z.string().nullable().optional(),
});

// Fields that only the DM may author, and only on companions. Editing any of
// these on a PC (DDB-managed) or by a non-DM is rejected.
const AUTHORING_FIELDS = [
  'class', 'race', 'background', 'speed', 'initiativeModifier', 'proficiencyBonus',
  'str', 'dex', 'con', 'int', 'wis', 'cha',
  'damageResistances', 'damageImmunities', 'damageVulnerabilities', 'conditionImmunities',
  'savingThrows', 'skills', 'senses', 'proficiencies', 'spellSlotsMax', 'spellcasting',
  'spells', 'traits', 'features', 'hitDice', 'passivePerception', 'passiveInsight',
  'passiveInvestigation', 'inspiration', 'backstory',
] as const;

// PATCH /v1/campaigns/:campaignId/characters/:characterId
router.patch('/:characterId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  const { userId } = req.user!;
  const role = await assertRole(userId, campaignId, 'any');

  const access = await assertCanEditCharacter(campaignId, characterId, userId, role);

  const body = CharacterPatchSchema.parse(req.body);

  const usesAuthoring = AUTHORING_FIELDS.some(
    (f) => (body as Record<string, unknown>)[f] !== undefined,
  );
  if (usesAuthoring && !(role === 'dm' && access.kind === 'companion')) {
    throw new AppError(403, 'Full stat editing is DM-only and limited to party companions');
  }

  const sets: string[] = ['updated_at = NOW()'];
  const values: unknown[] = [];
  let i = 1;
  const setPlain = (col: string, val: unknown) => { sets.push(`${col} = $${i++}`); values.push(val); };
  const setJsonb = (col: string, val: unknown) => { sets.push(`${col} = $${i++}::jsonb`); values.push(JSON.stringify(val)); };
  const setTextArr = (col: string, val: string[]) => { sets.push(`${col} = $${i++}::text[]`); values.push(val); };

  if (body.name      !== undefined) setPlain('name', body.name);
  if (body.level     !== undefined) setPlain('level', body.level);
  if (body.hpCurrent !== undefined) setPlain('hp_current', body.hpCurrent);
  if (body.hpTemp    !== undefined) setPlain('hp_temp', body.hpTemp);
  if (body.hpMax     !== undefined) setPlain('hp_max', body.hpMax);
  if (body.ac        !== undefined) setPlain('ac', body.ac);
  if (body.subclass  !== undefined) {
    setPlain('subclass', body.subclass);
    const openTraits = body.subclass ? await fetchOpen5eSubclassTraits(body.subclass) : [];
    setJsonb('custom_subclass_traits', openTraits);
  }

  if (body.class              !== undefined) setPlain('class', body.class);
  if (body.race               !== undefined) setPlain('race', body.race);
  if (body.background         !== undefined) setPlain('background', body.background);
  if (body.speed              !== undefined) setPlain('speed', body.speed);
  if (body.initiativeModifier !== undefined) setPlain('initiative_modifier', body.initiativeModifier);
  if (body.proficiencyBonus   !== undefined) setPlain('proficiency_bonus', body.proficiencyBonus);
  if (body.str !== undefined) setPlain('str', body.str);
  if (body.dex !== undefined) setPlain('dex', body.dex);
  if (body.con !== undefined) setPlain('con', body.con);
  if (body.int !== undefined) setPlain('int', body.int);
  if (body.wis !== undefined) setPlain('wis', body.wis);
  if (body.cha !== undefined) setPlain('cha', body.cha);
  if (body.damageResistances     !== undefined) setTextArr('damage_resistances', body.damageResistances);
  if (body.damageImmunities      !== undefined) setTextArr('damage_immunities', body.damageImmunities);
  if (body.damageVulnerabilities !== undefined) setTextArr('damage_vulnerabilities', body.damageVulnerabilities);
  if (body.conditionImmunities   !== undefined) setTextArr('condition_immunities', body.conditionImmunities);
  if (body.savingThrows      !== undefined) setJsonb('saving_throws', body.savingThrows);
  if (body.skills            !== undefined) setJsonb('skills', body.skills);
  if (body.senses            !== undefined) setJsonb('senses', body.senses);
  if (body.proficiencies     !== undefined) setJsonb('proficiencies', body.proficiencies);
  if (body.spellSlotsMax     !== undefined) setJsonb('spell_slots_max', body.spellSlotsMax);
  if (body.spellcasting      !== undefined) setJsonb('spellcasting', body.spellcasting);
  if (body.spells            !== undefined) setJsonb('spells', body.spells);
  if (body.traits            !== undefined) setJsonb('traits', body.traits);
  if (body.features          !== undefined) setJsonb('features', body.features);
  if (body.hitDice           !== undefined) setJsonb('hit_dice', body.hitDice);
  if (body.passivePerception    !== undefined) setPlain('passive_perception', body.passivePerception);
  if (body.passiveInsight       !== undefined) setPlain('passive_insight', body.passiveInsight);
  if (body.passiveInvestigation !== undefined) setPlain('passive_investigation', body.passiveInvestigation);
  if (body.inspiration       !== undefined) setPlain('inspiration', body.inspiration);
  if (body.backstory         !== undefined) setPlain('backstory', body.backstory);

  if (sets.length === 1) throw new AppError(400, 'No fields to update');

  values.push(characterId, campaignId);
  const { rows: [updated] } = await query(
    `UPDATE characters SET ${sets.join(', ')}
     WHERE id = $${i} AND campaign_id = $${i + 1}
     RETURNING id AS "characterId", name, level, subclass,
               hp_current AS "hpCurrent", hp_temp AS "hpTemp", hp_max AS "hpMax", ac`,
    values
  );

  await publish(campaignId, 'character.resources_updated', {
    campaignId,
    characterId,
    hpCurrent: updated.hpCurrent,
    hpTemp:    updated.hpTemp,
    hpMax:     updated.hpMax,
    ac:        updated.ac,
  });

  await reindexCharacter(campaignId, characterId);

  // Mirror overlapping combat stats back onto the linked NPC so the world roster
  // and NPC editor stay in sync with DM edits made on the party sheet.
  if (access.kind === 'companion') {
    const npcId = await syncCompanionToLinkedNpc(campaignId, characterId);
    if (npcId) {
      await publish(campaignId, 'world.npc_updated', {
        campaignId,
        npcId,
        linkedCharacterId: characterId,
      });
    }
  }

  res.json(updated);
});

const CompanionAssignmentSchema = z.object({
  assignedUserId: z.string().uuid().nullable(),
});

// PATCH /v1/campaigns/:campaignId/characters/:characterId/companion-assignment
router.patch('/:characterId/companion-assignment', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  const body = CompanionAssignmentSchema.parse(req.body);

  if (body.assignedUserId) {
    const { rows: [member] } = await query<{ ok: number }>(
      `SELECT 1 AS ok
         FROM campaign_members
        WHERE campaign_id = $1 AND user_id = $2 AND role = 'player'`,
      [campaignId, body.assignedUserId]
    );
    if (!member) throw new AppError(400, 'Assigned user must be a player in this campaign');
  }

  const { rows: [updated] } = await query<{
    characterId: string;
    assignedUserId: string | null;
    assignedUserName: string | null;
  }>(
    `UPDATE characters c
        SET assigned_user_id = $1,
            updated_at = NOW()
      WHERE c.id = $2
        AND c.campaign_id = $3
        AND COALESCE(c.kind, 'pc') = 'companion'
      RETURNING c.id AS "characterId",
                c.assigned_user_id AS "assignedUserId",
                (SELECT u.display_name FROM users u WHERE u.id = c.assigned_user_id) AS "assignedUserName"`,
    [body.assignedUserId, characterId, campaignId]
  );
  if (!updated) throw new AppError(404, 'Companion character not found');

  await reindexCharacter(campaignId, characterId);
  res.json(updated);
});

// DELETE /v1/campaigns/:campaignId/characters/:characterId
router.delete('/:characterId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  await query(`DELETE FROM characters WHERE id = $1 AND campaign_id = $2`, [characterId, campaignId]);
  removeCharacter(characterId);
  res.status(204).send();
});

// POST /v1/campaigns/:campaignId/characters/:characterId/avatar
router.post('/:characterId/avatar', requireAuth, upload.single('avatar'), async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  const { userId } = req.user!;
  const role = await assertRole(userId, campaignId, 'any');

  await assertCanEditCharacter(campaignId, characterId, userId, role);
  if (!req.file) throw new AppError(400, 'Avatar file is required');
  if (!ALLOWED_MIME_TYPES.has(req.file.mimetype)) {
    throw new AppError(400, 'Unsupported avatar file type. Use JPG, PNG, WEBP, or GIF.');
  }

  const existing = await query<{ avatarUrl: string | null; avatarStorageKey: string | null }>(
    `SELECT avatar_url AS "avatarUrl", avatar_storage_key AS "avatarStorageKey"
     FROM characters
     WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  const old = existing.rows[0] ?? { avatarUrl: null, avatarStorageKey: null };

  const stored = await saveCharacterAvatar({
    characterId,
    mimeType: req.file.mimetype,
    buffer: req.file.buffer,
  });

  const { rows: [updated] } = await query(
    `UPDATE characters
     SET avatar_url = $1, avatar_storage_key = $2, updated_at = NOW()
     WHERE id = $3 AND campaign_id = $4
     RETURNING id AS "characterId", avatar_url AS "avatarUrl"`,
    [stored.avatarUrl, stored.storageKey, characterId, campaignId]
  );

  await deleteCharacterAvatar(old.avatarStorageKey, old.avatarUrl);
  res.json(updated);
});

// DELETE /v1/campaigns/:campaignId/characters/:characterId/avatar
router.delete('/:characterId/avatar', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  const { userId } = req.user!;
  const role = await assertRole(userId, campaignId, 'any');

  await assertCanEditCharacter(campaignId, characterId, userId, role);
  const { rows: [character] } = await query<{
    avatarUrl: string | null;
    avatarStorageKey: string | null;
  }>(
    `SELECT avatar_url AS "avatarUrl",
            avatar_storage_key AS "avatarStorageKey"
       FROM characters
      WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!character) throw new AppError(404, 'Character not found');

  await query(
    `UPDATE characters
     SET avatar_url = NULL, avatar_storage_key = NULL, updated_at = NOW()
     WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  await deleteCharacterAvatar(character.avatarStorageKey, character.avatarUrl);
  res.status(204).send();
});

const ResourcesSchema = z.object({
  spellSlots: z.record(z.string(), z.number().int().min(0)).optional(),
  features: z.array(z.object({
    featureName: z.string(),
    usesRemaining: z.number().int().min(0),
  })).optional(),
});

// PATCH /v1/campaigns/:campaignId/characters/:characterId/resources
router.patch('/:characterId/resources', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  const { userId } = req.user!;
  const role = await assertRole(userId, campaignId, 'any');

  await assertCanEditCharacter(campaignId, characterId, userId, role);

  const body = ResourcesSchema.parse(req.body);
  const sets: string[] = ['updated_at = NOW()'];
  const values: unknown[] = [];
  let i = 1;
  if (body.spellSlots !== undefined) { sets.push(`spell_slots = $${i++}`); values.push(JSON.stringify(body.spellSlots)); }
  if (body.features !== undefined)   { sets.push(`features = $${i++}`); values.push(JSON.stringify(body.features)); }

  values.push(characterId);
  const { rows: [updated] } = await query(
    `UPDATE characters SET ${sets.join(', ')} WHERE id = $${i}
     RETURNING id AS "characterId", spell_slots AS "spellSlots", features, updated_at AS "updatedAt"`,
    values
  );

  await publish(campaignId, 'character.resources_updated', {
    campaignId,
    characterId,
    spellSlots: updated.spellSlots,
    features: updated.features,
  });

  await reindexCharacter(campaignId, characterId);

  res.json(updated);
});

const AdvisorTurnSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().min(1).max(2000),
});

const AdvisorRequestSchema = z.object({
  message: z.string().min(1).max(2000).optional(),
  question: z.string().min(1).max(2000).optional(),
  conversationHistory: z.array(AdvisorTurnSchema).max(40).optional(),
}).refine((v) => Boolean(v.message ?? v.question), {
  message: 'message is required',
});

// POST /v1/campaigns/:campaignId/characters/:characterId/advisor
router.post('/:characterId/advisor', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  const { userId } = req.user!;
  const role = await assertRole(userId, campaignId, 'any');

  const { rows: [character] } = await query<{
    owner_user_id: string;
    kind: 'pc' | 'companion';
    assigned_user_id: string | null;
    name: string;
    class: string;
    subclass: string | null;
    level: number;
    race: string | null;
    background: string | null;
    str: number;
    dex: number;
    con: number;
    int: number;
    wis: number;
    cha: number;
    hp_current: number | null;
    hp_max: number | null;
    spells: unknown;
    features: unknown;
    inventory: unknown;
    currency: unknown;
    traits: unknown;
    proficiencies: unknown;
    multiclass: unknown;
    personality: unknown;
    spell_slots:     Record<string, number> | null;
    spell_slots_max: Record<string, number> | null;
  }>(
    `SELECT owner_user_id, COALESCE(kind, 'pc') AS kind, assigned_user_id, name, class, subclass, level, race, background,
            str, dex, con, int, wis, cha,
            hp_current, hp_max, spells, features, inventory, currency,
            traits, proficiencies, multiclass, personality,
            spell_slots, spell_slots_max
     FROM characters
     WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!character) throw new AppError(404, 'Character not found');
  if (
    role !== 'dm' &&
    character.owner_user_id !== userId &&
    !(character.kind === 'companion' && character.assigned_user_id === userId)
  ) {
    throw new AppError(403, 'Not your character');
  }

  const body = AdvisorRequestSchema.parse(req.body ?? {});
  const message = (body.message ?? body.question ?? '').trim();
  // clampHistory bounds both turn count and char total; the 15-turn slice
  // the previous code used didn't protect against a single runaway turn.
  const history = clampHistory(body.conversationHistory ?? [], {
    maxTurns: 12,
    maxChars: 4000,
  });

  const isToolResultTurn = message.startsWith('[TOOL RESULTS]');
  const identityIntent = isToolResultTurn ? null : detectIdentityIntent(message);

  if (identityIntent) {
    res.status(200);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write(
      JSON.stringify({ type: 'chunk', text: buildIdentityAnswer(character, identityIntent) }) +
        '\n'
    );
    res.write(JSON.stringify({ type: 'done' }) + '\n');
    res.end();
    return;
  }

  // Embed the question exactly once per request and share the vector with
  // both the SRD search and the campaign-embedding search. The two use the
  // same embedding model (EMBEDDING_MODEL), so one Ollama round-trip is
  // enough — previously this code did two back-to-back calls.
  //
  // Rewrite the embedding target to include the last few turns so
  // follow-ups ("how does my move interact with his reaction?") carry
  // enough signal for vector retrieval. Plain-question embeddings lose
  // every pronoun referent.
  let questionVector: number[] | undefined;
  if (!isToolResultTurn && message) {
    const retrievalText = buildRetrievalQuery(message, history);
    try {
      questionVector = await createEmbeddingProvider().embed(retrievalText);
    } catch (err) {
      console.warn('[advisor] question embedding failed:', err);
    }
  }

  const [campaignContext, srdHits] = await Promise.all([
    buildCampaignContext(campaignId, {
      includeDm: false,
      viewerCharacterId: characterId,
      question: isToolResultTurn ? '' : message,
      questionVector,
    }),
    isToolResultTurn || !questionVector
      ? Promise.resolve<SrdHit[]>([])
      : retrieveSrdContext(questionVector).catch((err) => {
          console.warn('[advisor] SRD retrieval failed:', err);
          return [] as SrdHit[];
        }),
  ]);
  if (campaignContext.sectionsOmitted.length > 0) {
    console.log(
      `[advisor] campaign=${campaignId} context_tokens~${campaignContext.estimatedTokens} omitted=${campaignContext.sectionsOmitted.join(',')}`
    );
  }

  const srdSection = srdHits.length
    ? srdHits
        .map(
          (r) =>
            `[${r.entity_type.toUpperCase()}] ${r.name}\n${redactEnemyHealthFromSrdContent(r.content)}`
        )
        .join('\n\n---\n\n')
    : '(none)';

  const runtimeFeatures = summarizeNamedArray(character.features);
  const spellSlotBlock = buildSpellSlotBlock(character.spell_slots, character.spell_slots_max);
  const subclassLabel = character.subclass ? ` (${character.subclass})` : '';
  const profileBlock = buildCharacterProfileBlock({
    traits: character.traits,
    proficiencies: character.proficiencies,
    multiclass: character.multiclass,
    personality: character.personality,
    defaultClassLine: `${character.class}${subclassLabel} ${character.level}`,
  });

  const systemPrompt = [
    `You are the in-table Assistant for a D&D 5e campaign, speaking to the player of ${character.name} — ${character.class}${subclassLabel}, level ${character.level}.`,
    'Answer rules questions from SRD CONTEXT and campaign questions from CAMPAIGN CONTEXT; blend them when useful. Be concise and practical.',
    "Questions about the player's own character (subclass, features, feats, proficiencies, racial traits, spells, inventory) should be answered from CHARACTER PROFILE below and the semantic hits in CAMPAIGN CONTEXT — that's the authoritative record.",
    'When asked for class/subclass/level identity, ALWAYS use the CANONICAL CHARACTER FACTS block below. Never infer subclass names from trait labels.',
    'Only share private details (spells, inventory, currency) for the viewer\'s own character, never other party members. Never reveal DM secrets.',
    PLAYER_ENEMY_HEALTH_RULE,
    'Do not invent facts. If the context lacks an answer, say so briefly. Do not write or imply shared campaign canon beyond this character\'s sheet.',
    'Format in GitHub-flavored Markdown: **bold** key terms, bullet lists for options, short headings only when they aid scanning. No walls of text.',
    '',
    `Stats: STR ${character.str} DEX ${character.dex} CON ${character.con} INT ${character.int} WIS ${character.wis} CHA ${character.cha}`,
    character.race ? `Race: ${character.race}` : null,
    character.background ? `Background: ${character.background}` : null,
    runtimeFeatures ? `Limited-use resources: ${runtimeFeatures}` : null,
    spellSlotBlock ?? null,
    '',
    '--- CANONICAL CHARACTER FACTS ---',
    `Class: ${character.class}`,
    `Subclass: ${character.subclass ?? 'None recorded'}`,
    `Level: ${character.level}`,
    '--- END CANONICAL CHARACTER FACTS ---',
    '',
    '--- CHARACTER PROFILE ---',
    profileBlock,
    '--- END CHARACTER PROFILE ---',
    '',
    '--- SRD CONTEXT ---',
    srdSection,
    '--- END SRD CONTEXT ---',
    '',
    '--- CAMPAIGN CONTEXT ---',
    campaignContext.text,
    '--- END CAMPAIGN CONTEXT ---',
    '',
    '--- ACTIONS ---',
    ACTION_SYSTEM_PROMPT,
    '--- END ACTIONS ---',
  ].filter((line) => line !== null).join('\n');

  const chatMessages: ChatMessage[] = [
    { role: 'system', content: systemPrompt },
    ...history.map((turn) => ({ role: turn.role, content: turn.content })),
    { role: 'user', content: message },
  ];

  res.status(200);
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const writeEvent = (event: Record<string, unknown>) => {
    res.write(JSON.stringify(event) + '\n');
  };

  if (srdHits.length > 0) {
    writeEvent({
      type: 'citations',
      citations: srdHits.map((r) => ({ entityType: r.entity_type, name: r.name })),
    });
  }

  const chat = createChatProvider();
  const actionFilter = new StreamingActionFilter();
  let visibleAnswer = '';

  const emitProposals = (proposals: ActionProposal[]): void => {
    for (const proposal of proposals) {
      writeEvent({
        type: 'action_proposal',
        id: proposal.id,
        kind: proposal.kind,
        summary: proposal.summary,
        payload: proposal.payload,
      });
    }
  };

  try {
    await chat.chat(
      chatMessages,
      (chunk) => {
        const { text, proposals } = actionFilter.push(chunk);
        if (text) {
          visibleAnswer += text;
          writeEvent({ type: 'chunk', text });
        }
        emitProposals(proposals);
      },
      { label: 'advisor' }
    );

    const { text: tail, proposals: tailProposals } = actionFilter.flush();
    if (tail) {
      visibleAnswer += tail;
      writeEvent({ type: 'chunk', text: tail });
    }
    emitProposals(tailProposals);

    if (!visibleAnswer.trim()) {
      writeEvent({
        type: 'chunk',
        text: "I don't have that recorded from your adventures.",
      });
    }
    writeEvent({ type: 'done' });
  } catch (err) {
    const errMessage =
      err instanceof Error ? err.message : 'Chat provider failed';
    writeEvent({ type: 'error', message: errMessage });
  } finally {
    res.end();
  }
});

// POST /v1/campaigns/:campaignId/characters/:characterId/advisor/actions/apply
// Body: { action: { kind: 'add_item' | ..., ... } }
router.post('/:characterId/advisor/actions/apply', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  const { userId } = req.user!;
  const role = await assertRole(userId, campaignId, 'any');

  await assertCanEditCharacter(campaignId, characterId, userId, role);

  const body = z.object({ action: ActionSchema }).parse(req.body ?? {});

  try {
    const result = await applyAction(campaignId, characterId, body.action);
    await reindexCharacter(campaignId, characterId);
    for (const id of result.sideEffectCharacterIds ?? []) {
      await reindexCharacter(campaignId, id);
    }
    res.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to apply action';
    throw new AppError(400, msg);
  }
});

interface SrdHit {
  entity_type: string;
  name: string;
  content: string;
}

async function retrieveSrdContext(queryVec: number[]): Promise<SrdHit[]> {
  if (!queryVec.length) return [];
  const { rows } = await query<SrdHit>(
    `SELECT entity_type, name, content
       FROM srd_embeddings
      ORDER BY embedding <=> $1::vector
      LIMIT 3`,
    [JSON.stringify(queryVec)]
  );
  return rows;
}

// POST /v1/campaigns/:campaignId/characters/:characterId/sync
router.post('/:characterId/sync', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  const { userId } = req.user!;
  await assertRole(userId, campaignId, 'any');

  const { rows: [character] } = await query(
    `SELECT owner_user_id, COALESCE(kind, 'pc') AS kind, assigned_user_id, ddb_character_id
       FROM characters WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!character) throw new AppError(404, 'Character not found');
  const role = await assertRole(userId, campaignId, 'any');
  if (
    role !== 'dm' &&
    character.owner_user_id !== userId &&
    !(character.kind === 'companion' && character.assigned_user_id === userId)
  ) {
    throw new AppError(403, 'Not your character');
  }
  if (!character.ddb_character_id) throw new AppError(400, 'Character has no D&D Beyond ID linked');

  // Fetch from unofficial DDB endpoint (unauthenticated, server-side to avoid CORS)
  const ddbUrl = `https://character-service.dndbeyond.com/character/v5/character/${character.ddb_character_id}`;
  let ddbRaw: DdbCharacterData;
  try {
    const ddbRes = await fetch(ddbUrl, {
      headers: { 'Accept': 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    if (ddbRes.status === 401 || ddbRes.status === 403) {
      throw new AppError(
        400,
        'D&D Beyond denied access to this linked character (403). Ensure the character is public, then relink.'
      );
    }
    if (!ddbRes.ok) throw new Error(`DDB returned ${ddbRes.status}`);
    const json = await ddbRes.json() as { data: DdbCharacterData };
    ddbRaw = json.data;
  } catch (err: unknown) {
    if (err instanceof AppError) throw err;
    const msg = err instanceof Error ? err.message : 'Unknown error';
    throw new AppError(502, `Failed to fetch from D&D Beyond: ${msg}`);
  }

  const mapped = mapDdbToCharacter(ddbRaw);

  // NOTE: `inventory` and `currency` are intentionally omitted. Both are the
  // app's source of truth (characterPersonal.ts / worldActions awards) and
  // DDB starting gold/gear must never wipe in-campaign earnings. We still
  // store raw_ddb_json so AC/equipped items can be recomputed from it.
  const { rows: [updated] } = await query(
    `UPDATE characters SET
       name = $1, class = $2, subclass = COALESCE(NULLIF($3, ''), subclass), level = $4,
       race = $5, background = $6,
       str = $7, dex = $8, con = $9, int = $10, wis = $11, cha = $12,
       hp_current = $13, hp_max = $14, hp_temp = $15, ac = $16, speed = $17,
       initiative_modifier = $18, proficiency_bonus = $19,
       speeds = $20::jsonb, senses = $21::jsonb,
       passive_perception = $22, passive_insight = $23, passive_investigation = $24,
       hit_dice = $25::jsonb, death_save_successes = $26, death_save_failures = $27,
       damage_resistances = $28::text[], damage_immunities = $29::text[], damage_vulnerabilities = $30::text[],
       condition_immunities = $31::text[], active_conditions = $32::text[], inspiration = $33,
       spellcasting = $34::jsonb, attacks = $35::jsonb,
       spell_slots = $36::jsonb, spell_slots_max = $37::jsonb,
       spells = $38::jsonb,
       saving_throws = $39::jsonb, skills = $40::jsonb,
       traits = $41::jsonb, proficiencies = $42::jsonb,
       multiclass = $43::jsonb, personality = $44::jsonb,
       backstory = $45, raw_ddb_json = $46::jsonb, last_synced_at = NOW(), updated_at = NOW()
     WHERE id = $47 AND campaign_id = $48
     RETURNING id AS "characterId", name, class, level, hp_current AS "hpCurrent",
               hp_max AS "hpMax", ac, last_synced_at AS "lastSyncedAt"`,
    [
      mapped.name, mapped.class, mapped.subclass, mapped.level,
      mapped.race, mapped.background,
      mapped.str, mapped.dex, mapped.con, mapped.int, mapped.wis, mapped.cha,
      mapped.hpCurrent, mapped.hpMax, mapped.hpTemp, mapped.ac, mapped.speed,
      mapped.initiative_modifier, mapped.proficiency_bonus,
      mapped.speeds, mapped.senses,
      mapped.passive_perception, mapped.passive_insight, mapped.passive_investigation,
      mapped.hit_dice, mapped.death_save_successes, mapped.death_save_failures,
      mapped.damage_resistances, mapped.damage_immunities, mapped.damage_vulnerabilities,
      mapped.condition_immunities, mapped.active_conditions, mapped.inspiration,
      mapped.spellcasting, mapped.attacks,
      mapped.spell_slots, mapped.spell_slots_max,
      mapped.spells, mapped.saving_throws, mapped.skills,
      mapped.traits, mapped.proficiencies, mapped.multiclass, mapped.personality,
      mapped.backstory,
      JSON.stringify(ddbRaw),
      characterId, campaignId,
    ]
  );

  // Ensure hit_dice_current is initialized on first sync (never overwrite manually-tracked value)
  await query(
    `UPDATE characters SET hit_dice_current = level WHERE id = $1 AND hit_dice_current IS NULL`,
    [characterId]
  );
  const combatSync = await syncDdbCombatConfig(characterId, campaignId, ddbRaw);

  await publish(campaignId, 'character.resources_updated', {
    campaignId,
    characterId, source: 'ddb_sync',
    combatSync,
  });

  await reindexCharacter(campaignId, characterId);

  res.json(updated);
});

// ---------- Custom attacks ----------

const CustomAttackSchema = z.object({
  name:                 z.string().min(1).max(100),
  abilityModifier:      z.enum(['str', 'dex', 'con', 'int', 'wis', 'cha', 'none']).default('str'),
  proficient:           z.boolean().default(true),
  attackBonusOverride:  z.number().int().nullable().optional(),
  damage:               z.string().max(50).nullable().optional(),
  damageType:           z.string().max(50).nullable().optional(),
  secondaryDamage:      z.string().max(50).nullable().optional(),
  secondaryDamageType:  z.string().max(50).nullable().optional(),
  isMelee:              z.boolean().default(true),
  rangeNormal:          z.number().int().positive().nullable().optional(),
  rangeLong:            z.number().int().positive().nullable().optional(),
  aoeType:              z.enum(['cone', 'sphere', 'cube', 'line', 'cylinder']).nullable().optional(),
  aoeSize:              z.number().int().positive().nullable().optional(),
  properties:           z.array(z.string()).default([]),
  isSpell:              z.boolean().default(false),
  saveAbility:          z.enum(['Str', 'Dex', 'Con', 'Int', 'Wis', 'Cha']).nullable().optional(),
  saveDcOverride:       z.number().int().min(1).max(30).nullable().optional(),
  notes:                z.string().max(500).nullable().optional(),
  displayOrder:         z.number().int().default(0),
});

const CustomWeaponSchema = z.object({
  name:         z.string().min(1).max(100),
  category:     z.string().max(50).nullable().optional(),
  damage:       z.string().max(50).nullable().optional(),
  damageType:   z.string().max(50).nullable().optional(),
  rangeNormal:  z.number().int().positive().nullable().optional(),
  rangeLong:    z.number().int().positive().nullable().optional(),
  properties:   z.array(z.string()).default([]),
  notes:        z.string().max(500).nullable().optional(),
  displayOrder: z.number().int().default(0),
});

const AttackProfileSchema = CustomAttackSchema.extend({
  weaponId: z.string().uuid().nullable().optional(),
});

const StringListSchema = z.array(z.string().min(1).max(100)).optional();

const CombatRulePredicateSchema = z.object({
  attackIds: z.array(z.string().min(1).max(120)).optional(),
  attackNames: StringListSchema,
  attackSources: StringListSchema,
  damageTypes: StringListSchema,
  attackRange: z.enum(['melee', 'ranged']).optional(),
  attackPropertiesAny: StringListSchema,
  attackPropertiesAll: StringListSchema,
  attackPropertiesNone: StringListSchema,
  isSpellAttack: z.boolean().optional(),
  isWeaponAttack: z.boolean().optional(),
  targetCover: z.enum(['none', 'half', 'three_quarters', 'total']).optional(),
  flanking: z.boolean().optional(),
  rangedInMelee: z.boolean().optional(),
  attackerConditionsAny: StringListSchema,
  attackerConditionsAll: StringListSchema,
  attackerConditionsNone: StringListSchema,
  targetConditionsAny: StringListSchema,
  targetConditionsAll: StringListSchema,
  targetConditionsNone: StringListSchema,
  activeFeaturesAny: StringListSchema,
  activeFeaturesAll: StringListSchema,
  activeFeaturesNone: StringListSchema,
  targetIds: z.array(z.string().uuid()).optional(),
}).strict();

const CombatRuleDiceSchema = z.object({
  count: z.number().int().min(1).max(20),
  faces: z.number().int().min(2).max(100),
}).strict();

const CombatRuleAttackRollDiceSchema = CombatRuleDiceSchema.extend({
  mode: z.enum(['add', 'subtract']),
}).strict();

const CombatRuleEffectSchema = z.object({
  advantage: z.enum(['advantage', 'disadvantage']).optional(),
  attackBonus: z.number().int().min(-100).max(100).optional(),
  attackRollDice: CombatRuleAttackRollDiceSchema.optional(),
  targetCoverAcBonus: z.number().int().min(0).max(10).optional(),
  damageBonus: z.number().int().min(-100).max(100).optional(),
  extraDice: CombatRuleDiceSchema.optional(),
  reason: z.string().max(200).optional(),
}).strict();

const CombatRuleSchema = z.object({
  name:         z.string().min(1).max(100),
  trigger:      z.enum(['attack_roll', 'damage_roll']),
  predicate:    CombatRulePredicateSchema.default({}),
  effect:       CombatRuleEffectSchema.default({}),
  priority:     z.number().int().default(0),
  active:       z.boolean().default(true),
  notes:        z.string().max(500).nullable().optional(),
});

async function assertCharacterOwnerOrDm(
  userId: string,
  campaignId: string,
  characterId: string,
): Promise<void> {
  const role = await assertRole(userId, campaignId, 'any');
  await assertCanEditCharacter(campaignId, characterId, userId, role);
}

// GET /v1/campaigns/:campaignId/characters/:characterId/spells/debug
// Scans raw_ddb_json to show what spell buckets exist and which spell names they contain.
// Useful for diagnosing why a specific spell doesn't appear in the processed list.
router.get('/:characterId/spells/debug', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  const { userId } = req.user!;
  await assertRole(userId, campaignId, 'any');

  const { rows: [row] } = await query(
    `SELECT raw_ddb_json, spells FROM characters WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!row) throw new AppError(404, 'Character not found');

  const raw = row.raw_ddb_json as Record<string, unknown> | null;
  if (!raw) {
    res.json({ error: 'No raw DDB JSON stored — sync the character first.' });
    return;
  }

  // Walk every known spell location in the DDB v5 response and collect names.
  const buckets: Record<string, string[]> = {};

  const classSpells = raw.classSpells as Array<{ characterClassId?: number; spells?: Array<Record<string, unknown>> }> | undefined;
  for (const group of classSpells ?? []) {
    const key = `classSpells[classId=${group.characterClassId ?? '?'}]`;
    buckets[key] = (group.spells ?? [])
      .map((s) => (s.definition as Record<string, unknown> | undefined)?.name as string | undefined)
      .filter((n): n is string => typeof n === 'string');
  }

  const spells = raw.spells as Record<string, Array<Record<string, unknown>>> | undefined;
  for (const [bucket, entries] of Object.entries(spells ?? {})) {
    buckets[`spells.${bucket}`] = (entries ?? [])
      .map((s) => (s.definition as Record<string, unknown> | undefined)?.name as string | undefined)
      .filter((n): n is string => typeof n === 'string');
  }

  // Also scan options (invocations etc. can grant spells here)
  const options = raw.options as Record<string, Array<Record<string, unknown>>> | undefined;
  for (const [bucket, entries] of Object.entries(options ?? {})) {
    const names = (entries ?? [])
      .flatMap((opt) => {
        const def = opt.definition as Record<string, unknown> | undefined;
        const granted = def?.spells as Array<Record<string, unknown>> | undefined;
        return (granted ?? [])
          .map((s) => (s.definition as Record<string, unknown> | undefined)?.name as string | undefined)
          .filter((n): n is string => typeof n === 'string');
      });
    if (names.length) buckets[`options.${bucket}[grantedSpells]`] = names;
  }

  // Summarise: total per bucket, and which bucket(s) contain a search term if provided.
  const search = typeof req.query.search === 'string' ? req.query.search.toLowerCase() : null;
  const summary = Object.fromEntries(
    Object.entries(buckets).map(([k, names]) => [k, { count: names.length, names }])
  );
  const matches = search
    ? Object.fromEntries(
        Object.entries(buckets)
          .filter(([, names]) => names.some((n) => n.toLowerCase().includes(search)))
          .map(([k, names]) => [k, names.filter((n) => n.toLowerCase().includes(search))])
      )
    : null;

  const processedSpells = (row.spells as Array<{ name: string }> | null) ?? [];
  const processedNames = processedSpells.map((s) => s.name);
  const processedMatch = search ? processedNames.filter((n) => n.toLowerCase().includes(search)) : null;

  res.json({ buckets: summary, ...(matches ? { searchMatches: matches } : {}), ...(processedMatch ? { processedMatch } : {}) });
});

// POST /v1/campaigns/:campaignId/characters/:characterId/attacks
router.post('/:characterId/attacks', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  const { userId } = req.user!;
  await assertCharacterOwnerOrDm(userId, campaignId, characterId);

  const body = CustomAttackSchema.parse(req.body);

  const { rows: [attack] } = await query<{ id: string }>(
    `INSERT INTO character_custom_attacks (
       character_id, campaign_id, name,
       ability_modifier, proficient, attack_bonus_override,
       damage, damage_type, secondary_damage, secondary_damage_type,
       is_melee, range_normal, range_long,
       aoe_type, aoe_size, properties, is_spell,
       save_ability, save_dc_override, notes, display_order
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
       $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21
     )
     RETURNING id`,
    [
      characterId, campaignId, body.name,
      body.abilityModifier, body.proficient, body.attackBonusOverride ?? null,
      body.damage ?? null, body.damageType ?? null,
      body.secondaryDamage ?? null, body.secondaryDamageType ?? null,
      body.isMelee, body.rangeNormal ?? null, body.rangeLong ?? null,
      body.aoeType ?? null, body.aoeSize ?? null,
      body.properties, body.isSpell,
      body.saveAbility ?? null, body.saveDcOverride ?? null,
      body.notes ?? null, body.displayOrder,
    ]
  );

  res.status(201).json({ id: attack.id });
});

// PUT /v1/campaigns/:campaignId/characters/:characterId/attacks/:attackId
router.put('/:characterId/attacks/:attackId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId, attackId } = req.params;
  const { userId } = req.user!;
  await assertCharacterOwnerOrDm(userId, campaignId, characterId);

  const body = CustomAttackSchema.parse(req.body);

  const { rowCount } = await query(
    `UPDATE character_custom_attacks SET
       name = $1, ability_modifier = $2, proficient = $3, attack_bonus_override = $4,
       damage = $5, damage_type = $6, secondary_damage = $7, secondary_damage_type = $8,
       is_melee = $9, range_normal = $10, range_long = $11,
       aoe_type = $12, aoe_size = $13, properties = $14, is_spell = $15,
       save_ability = $16, save_dc_override = $17, notes = $18, display_order = $19,
       updated_at = NOW()
     WHERE id = $20 AND character_id = $21 AND campaign_id = $22`,
    [
      body.name, body.abilityModifier, body.proficient, body.attackBonusOverride ?? null,
      body.damage ?? null, body.damageType ?? null,
      body.secondaryDamage ?? null, body.secondaryDamageType ?? null,
      body.isMelee, body.rangeNormal ?? null, body.rangeLong ?? null,
      body.aoeType ?? null, body.aoeSize ?? null,
      body.properties, body.isSpell,
      body.saveAbility ?? null, body.saveDcOverride ?? null,
      body.notes ?? null, body.displayOrder,
      attackId, characterId, campaignId,
    ]
  );

  if (!rowCount) throw new AppError(404, 'Custom attack not found');
  res.status(204).end();
});

// DELETE /v1/campaigns/:campaignId/characters/:characterId/attacks/:attackId
router.delete('/:characterId/attacks/:attackId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId, attackId } = req.params;
  const { userId } = req.user!;
  await assertCharacterOwnerOrDm(userId, campaignId, characterId);

  const { rowCount } = await query(
    `DELETE FROM character_custom_attacks
      WHERE id = $1 AND character_id = $2 AND campaign_id = $3`,
    [attackId, characterId, campaignId]
  );

  if (!rowCount) throw new AppError(404, 'Custom attack not found');
  res.status(204).end();
});

// ---------- DM-authored custom actions (bonus actions, etc.) ----------
// Read via the character detail (`customActions`); only the DM can author.

async function assertCampaignCharacter(characterId: string, campaignId: string) {
  const { rows: [row] } = await query(
    `SELECT 1 FROM characters WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId],
  );
  if (!row) throw new AppError(404, 'Character not found');
}

async function publishCustomActionsChanged(campaignId: string, characterId: string) {
  await publish(campaignId, 'character.resources_updated', { campaignId, characterId });
}

// POST /v1/campaigns/:campaignId/characters/:characterId/custom-actions
router.post('/:characterId/custom-actions', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  await assertCampaignCharacter(characterId, campaignId);
  const body = CustomActionSchema.parse(req.body);

  const { rows: [created] } = await query(
    `INSERT INTO character_custom_actions (
       character_id, campaign_id,
       name, description, action_slot, effect,
       attack_bonus, damage, damage_type,
       save_ability, save_dc, half_on_save,
       healing, self_only,
       spell_name, spell_level, concentration,
       uses_max, uses_remaining, recharge,
       display_order, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
               $15, $16, $17, $18, $19, $20, $21, $22)
     RETURNING ${CUSTOM_ACTION_COLUMNS}`,
    [characterId, campaignId, ...customActionValues(body), req.user!.userId],
  );
  await publishCustomActionsChanged(campaignId, characterId);
  res.status(201).json(created);
});

// PUT /v1/campaigns/:campaignId/characters/:characterId/custom-actions/:actionId
router.put('/:characterId/custom-actions/:actionId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId, actionId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  const body = CustomActionSchema.parse(req.body);

  const { rows: [existing] } = await query<{ usesRemaining: number | null }>(
    `SELECT uses_remaining AS "usesRemaining" FROM character_custom_actions
      WHERE id = $1 AND character_id = $2 AND campaign_id = $3`,
    [actionId, characterId, campaignId],
  );
  if (!existing) throw new AppError(404, 'Custom action not found');

  const { rows: [updated] } = await query(
    `UPDATE character_custom_actions SET
       name = $3, description = $4, action_slot = $5, effect = $6,
       attack_bonus = $7, damage = $8, damage_type = $9,
       save_ability = $10, save_dc = $11, half_on_save = $12,
       healing = $13, self_only = $14,
       spell_name = $15, spell_level = $16, concentration = $17,
       uses_max = $18, uses_remaining = $19, recharge = $20,
       display_order = $21, updated_at = NOW()
     WHERE id = $1 AND character_id = $2
     RETURNING ${CUSTOM_ACTION_COLUMNS}`,
    [actionId, characterId, ...customActionValues(body, existing.usesRemaining)],
  );
  await publishCustomActionsChanged(campaignId, characterId);
  res.json(updated);
});

// DELETE /v1/campaigns/:campaignId/characters/:characterId/custom-actions/:actionId
router.delete('/:characterId/custom-actions/:actionId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId, actionId } = req.params;
  await assertRole(req.user!.userId, campaignId, 'dm');
  const { rowCount } = await query(
    `DELETE FROM character_custom_actions WHERE id = $1 AND character_id = $2 AND campaign_id = $3`,
    [actionId, characterId, campaignId],
  );
  if (!rowCount) throw new AppError(404, 'Custom action not found');
  await publishCustomActionsChanged(campaignId, characterId);
  res.status(204).end();
});

// ---------- Per-character combat configuration ----------

router.get('/:characterId/combat-config', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  const { userId } = req.user!;
  const role = await assertRole(userId, campaignId, 'any');
  await assertCanEditCharacter(campaignId, characterId, userId, role);

  async function loadWeapons() {
    try {
      const { rows } = await query(
        `SELECT id, name, category, damage, damage_type AS "damageType",
                range_normal AS "rangeNormal", range_long AS "rangeLong",
                properties, notes, source, source_ref AS "sourceRef",
                is_customized AS "isCustomized",
                display_order AS "displayOrder"
           FROM character_weapons
          WHERE character_id = $1 AND campaign_id = $2
          ORDER BY display_order, created_at`,
        [characterId, campaignId],
      );
      return rows;
    } catch (err) {
      if (!isMissingColumnError(err)) throw err;
      const { rows } = await query(
        `SELECT id, name, category, damage, damage_type AS "damageType",
                range_normal AS "rangeNormal", range_long AS "rangeLong",
                properties, notes, display_order AS "displayOrder"
           FROM character_weapons
          WHERE character_id = $1 AND campaign_id = $2
          ORDER BY display_order, created_at`,
        [characterId, campaignId],
      );
      return rows.map((row) => ({ ...row, source: 'manual', sourceRef: null, isCustomized: true }));
    }
  }

  async function loadProfiles() {
    try {
      const { rows } = await query(
        `SELECT id, weapon_id AS "weaponId", name,
                ability_modifier AS "abilityModifier",
                proficient,
                attack_bonus_override AS "attackBonusOverride",
                damage,
                damage_type AS "damageType",
                secondary_damage AS "secondaryDamage",
                secondary_damage_type AS "secondaryDamageType",
                is_melee AS "isMelee",
                range_normal AS "rangeNormal",
                range_long AS "rangeLong",
                aoe_type AS "aoeType",
                aoe_size AS "aoeSize",
                properties,
                is_spell AS "isSpell",
                save_ability AS "saveAbility",
                save_dc_override AS "saveDcOverride",
                notes,
                source,
                source_ref AS "sourceRef",
                is_customized AS "isCustomized",
                display_order AS "displayOrder"
           FROM character_attack_profiles
          WHERE character_id = $1 AND campaign_id = $2
          ORDER BY display_order, created_at`,
        [characterId, campaignId],
      );
      return rows;
    } catch (err) {
      if (!isMissingColumnError(err)) throw err;
      const { rows } = await query(
        `SELECT id, weapon_id AS "weaponId", name,
                ability_modifier AS "abilityModifier",
                proficient,
                attack_bonus_override AS "attackBonusOverride",
                damage,
                damage_type AS "damageType",
                secondary_damage AS "secondaryDamage",
                secondary_damage_type AS "secondaryDamageType",
                is_melee AS "isMelee",
                range_normal AS "rangeNormal",
                range_long AS "rangeLong",
                aoe_type AS "aoeType",
                aoe_size AS "aoeSize",
                properties,
                is_spell AS "isSpell",
                save_ability AS "saveAbility",
                save_dc_override AS "saveDcOverride",
                notes,
                display_order AS "displayOrder"
           FROM character_attack_profiles
          WHERE character_id = $1 AND campaign_id = $2
          ORDER BY display_order, created_at`,
        [characterId, campaignId],
      );
      return rows.map((row) => ({ ...row, source: 'manual', sourceRef: null, isCustomized: true }));
    }
  }

  const [weapons, profiles, rules] = await Promise.all([
    loadWeapons(),
    loadProfiles(),
    query(
      `SELECT id, name, trigger, predicate, effect, priority, active, notes
         FROM character_combat_rules
        WHERE character_id = $1 AND campaign_id = $2
        ORDER BY active DESC, priority DESC, created_at`,
      [characterId, campaignId],
    ).then((result) => result.rows),
  ]);

  res.json({ weapons, attackProfiles: profiles, rules });
});

router.post('/:characterId/weapons', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  const { userId } = req.user!;
  await assertCharacterOwnerOrDm(userId, campaignId, characterId);
  const body = CustomWeaponSchema.parse(req.body);

  let weapon: { id: string };
  try {
    const result = await query<{ id: string }>(
      `INSERT INTO character_weapons (
         character_id, campaign_id, name, category, damage, damage_type,
         range_normal, range_long, properties, notes, display_order,
         source, is_customized
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'manual', TRUE)
       RETURNING id`,
      [
        characterId, campaignId, body.name, body.category ?? null, body.damage ?? null,
        body.damageType ?? null, body.rangeNormal ?? null, body.rangeLong ?? null,
        body.properties, body.notes ?? null, body.displayOrder,
      ],
    );
    weapon = result.rows[0];
  } catch (err) {
    if (!isMissingColumnError(err)) throw err;
    const result = await query<{ id: string }>(
      `INSERT INTO character_weapons (
         character_id, campaign_id, name, category, damage, damage_type,
         range_normal, range_long, properties, notes, display_order
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING id`,
      [
        characterId, campaignId, body.name, body.category ?? null, body.damage ?? null,
        body.damageType ?? null, body.rangeNormal ?? null, body.rangeLong ?? null,
        body.properties, body.notes ?? null, body.displayOrder,
      ],
    );
    weapon = result.rows[0];
  }
  res.status(201).json({ id: weapon.id });
});

router.put('/:characterId/weapons/:weaponId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId, weaponId } = req.params;
  const { userId } = req.user!;
  await assertCharacterOwnerOrDm(userId, campaignId, characterId);
  const body = CustomWeaponSchema.parse(req.body);

  let rowCount: number | null;
  try {
    const result = await query(
      `UPDATE character_weapons SET
         name = $1, category = $2, damage = $3, damage_type = $4,
         range_normal = $5, range_long = $6, properties = $7, notes = $8,
         display_order = $9, is_customized = TRUE, updated_at = NOW()
       WHERE id = $10 AND character_id = $11 AND campaign_id = $12`,
      [
        body.name, body.category ?? null, body.damage ?? null, body.damageType ?? null,
        body.rangeNormal ?? null, body.rangeLong ?? null, body.properties, body.notes ?? null,
        body.displayOrder, weaponId, characterId, campaignId,
      ],
    );
    rowCount = result.rowCount;
  } catch (err) {
    if (!isMissingColumnError(err)) throw err;
    const result = await query(
      `UPDATE character_weapons SET
         name = $1, category = $2, damage = $3, damage_type = $4,
         range_normal = $5, range_long = $6, properties = $7, notes = $8,
         display_order = $9, updated_at = NOW()
       WHERE id = $10 AND character_id = $11 AND campaign_id = $12`,
      [
        body.name, body.category ?? null, body.damage ?? null, body.damageType ?? null,
        body.rangeNormal ?? null, body.rangeLong ?? null, body.properties, body.notes ?? null,
        body.displayOrder, weaponId, characterId, campaignId,
      ],
    );
    rowCount = result.rowCount;
  }
  if (!rowCount) throw new AppError(404, 'Custom weapon not found');
  res.status(204).end();
});

router.delete('/:characterId/weapons/:weaponId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId, weaponId } = req.params;
  const { userId } = req.user!;
  await assertCharacterOwnerOrDm(userId, campaignId, characterId);
  const { rowCount } = await query(
    `DELETE FROM character_weapons WHERE id = $1 AND character_id = $2 AND campaign_id = $3`,
    [weaponId, characterId, campaignId],
  );
  if (!rowCount) throw new AppError(404, 'Custom weapon not found');
  res.status(204).end();
});

router.post('/:characterId/attack-profiles', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  const { userId } = req.user!;
  await assertCharacterOwnerOrDm(userId, campaignId, characterId);
  const body = AttackProfileSchema.parse(req.body);

  let profile: { id: string };
  try {
    const result = await query<{ id: string }>(
      `INSERT INTO character_attack_profiles (
         character_id, campaign_id, weapon_id, name,
         ability_modifier, proficient, attack_bonus_override,
         damage, damage_type, secondary_damage, secondary_damage_type,
         is_melee, range_normal, range_long,
         aoe_type, aoe_size, properties, is_spell,
         save_ability, save_dc_override, notes, display_order,
         source, is_customized
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
         $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22,
         'manual', TRUE
       )
       RETURNING id`,
      [
        characterId, campaignId, body.weaponId ?? null, body.name,
        body.abilityModifier, body.proficient, body.attackBonusOverride ?? null,
        body.damage ?? null, body.damageType ?? null, body.secondaryDamage ?? null,
        body.secondaryDamageType ?? null, body.isMelee, body.rangeNormal ?? null,
        body.rangeLong ?? null, body.aoeType ?? null, body.aoeSize ?? null,
        body.properties, body.isSpell, body.saveAbility ?? null,
        body.saveDcOverride ?? null, body.notes ?? null, body.displayOrder,
      ],
    );
    profile = result.rows[0];
  } catch (err) {
    if (!isMissingColumnError(err)) throw err;
    const result = await query<{ id: string }>(
      `INSERT INTO character_attack_profiles (
         character_id, campaign_id, weapon_id, name,
         ability_modifier, proficient, attack_bonus_override,
         damage, damage_type, secondary_damage, secondary_damage_type,
         is_melee, range_normal, range_long,
         aoe_type, aoe_size, properties, is_spell,
         save_ability, save_dc_override, notes, display_order
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
         $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22
       )
       RETURNING id`,
      [
        characterId, campaignId, body.weaponId ?? null, body.name,
        body.abilityModifier, body.proficient, body.attackBonusOverride ?? null,
        body.damage ?? null, body.damageType ?? null, body.secondaryDamage ?? null,
        body.secondaryDamageType ?? null, body.isMelee, body.rangeNormal ?? null,
        body.rangeLong ?? null, body.aoeType ?? null, body.aoeSize ?? null,
        body.properties, body.isSpell, body.saveAbility ?? null,
        body.saveDcOverride ?? null, body.notes ?? null, body.displayOrder,
      ],
    );
    profile = result.rows[0];
  }
  res.status(201).json({ id: profile.id });
});

router.put('/:characterId/attack-profiles/:profileId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId, profileId } = req.params;
  const { userId } = req.user!;
  await assertCharacterOwnerOrDm(userId, campaignId, characterId);
  const body = AttackProfileSchema.parse(req.body);

  let rowCount: number | null;
  try {
    const result = await query(
      `UPDATE character_attack_profiles SET
         weapon_id = $1, name = $2, ability_modifier = $3, proficient = $4,
         attack_bonus_override = $5, damage = $6, damage_type = $7,
         secondary_damage = $8, secondary_damage_type = $9, is_melee = $10,
         range_normal = $11, range_long = $12, aoe_type = $13, aoe_size = $14,
         properties = $15, is_spell = $16, save_ability = $17,
         save_dc_override = $18, notes = $19, display_order = $20,
         is_customized = TRUE, updated_at = NOW()
       WHERE id = $21 AND character_id = $22 AND campaign_id = $23`,
      [
        body.weaponId ?? null, body.name, body.abilityModifier, body.proficient,
        body.attackBonusOverride ?? null, body.damage ?? null, body.damageType ?? null,
        body.secondaryDamage ?? null, body.secondaryDamageType ?? null, body.isMelee,
        body.rangeNormal ?? null, body.rangeLong ?? null, body.aoeType ?? null,
        body.aoeSize ?? null, body.properties, body.isSpell, body.saveAbility ?? null,
        body.saveDcOverride ?? null, body.notes ?? null, body.displayOrder,
        profileId, characterId, campaignId,
      ],
    );
    rowCount = result.rowCount;
  } catch (err) {
    if (!isMissingColumnError(err)) throw err;
    const result = await query(
      `UPDATE character_attack_profiles SET
         weapon_id = $1, name = $2, ability_modifier = $3, proficient = $4,
         attack_bonus_override = $5, damage = $6, damage_type = $7,
         secondary_damage = $8, secondary_damage_type = $9, is_melee = $10,
         range_normal = $11, range_long = $12, aoe_type = $13, aoe_size = $14,
         properties = $15, is_spell = $16, save_ability = $17,
         save_dc_override = $18, notes = $19, display_order = $20,
         updated_at = NOW()
       WHERE id = $21 AND character_id = $22 AND campaign_id = $23`,
      [
        body.weaponId ?? null, body.name, body.abilityModifier, body.proficient,
        body.attackBonusOverride ?? null, body.damage ?? null, body.damageType ?? null,
        body.secondaryDamage ?? null, body.secondaryDamageType ?? null, body.isMelee,
        body.rangeNormal ?? null, body.rangeLong ?? null, body.aoeType ?? null,
        body.aoeSize ?? null, body.properties, body.isSpell, body.saveAbility ?? null,
        body.saveDcOverride ?? null, body.notes ?? null, body.displayOrder,
        profileId, characterId, campaignId,
      ],
    );
    rowCount = result.rowCount;
  }
  if (!rowCount) throw new AppError(404, 'Attack profile not found');
  res.status(204).end();
});

router.delete('/:characterId/attack-profiles/:profileId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId, profileId } = req.params;
  const { userId } = req.user!;
  await assertCharacterOwnerOrDm(userId, campaignId, characterId);
  const { rowCount } = await query(
    `DELETE FROM character_attack_profiles WHERE id = $1 AND character_id = $2 AND campaign_id = $3`,
    [profileId, characterId, campaignId],
  );
  if (!rowCount) throw new AppError(404, 'Attack profile not found');
  res.status(204).end();
});

router.post('/:characterId/combat-rules', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId } = req.params;
  const { userId } = req.user!;
  await assertCharacterOwnerOrDm(userId, campaignId, characterId);
  const body = CombatRuleSchema.parse(req.body);

  const { rows: [rule] } = await query<{ id: string }>(
    `INSERT INTO character_combat_rules (
       character_id, campaign_id, name, trigger, predicate, effect, priority, active, notes
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id`,
    [
      characterId, campaignId, body.name, body.trigger,
      JSON.stringify(body.predicate), JSON.stringify(body.effect),
      body.priority, body.active, body.notes ?? null,
    ],
  );
  res.status(201).json({ id: rule.id });
});

router.put('/:characterId/combat-rules/:ruleId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId, ruleId } = req.params;
  const { userId } = req.user!;
  await assertCharacterOwnerOrDm(userId, campaignId, characterId);
  const body = CombatRuleSchema.parse(req.body);

  const { rowCount } = await query(
    `UPDATE character_combat_rules SET
       name = $1, trigger = $2, predicate = $3, effect = $4,
       priority = $5, active = $6, notes = $7, updated_at = NOW()
     WHERE id = $8 AND character_id = $9 AND campaign_id = $10`,
    [
      body.name, body.trigger, JSON.stringify(body.predicate), JSON.stringify(body.effect),
      body.priority, body.active, body.notes ?? null, ruleId, characterId, campaignId,
    ],
  );
  if (!rowCount) throw new AppError(404, 'Combat rule not found');
  res.status(204).end();
});

router.delete('/:characterId/combat-rules/:ruleId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { campaignId, characterId, ruleId } = req.params;
  const { userId } = req.user!;
  await assertCharacterOwnerOrDm(userId, campaignId, characterId);
  const { rowCount } = await query(
    `DELETE FROM character_combat_rules WHERE id = $1 AND character_id = $2 AND campaign_id = $3`,
    [ruleId, characterId, campaignId],
  );
  if (!rowCount) throw new AppError(404, 'Combat rule not found');
  res.status(204).end();
});

export default router;
