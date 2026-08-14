// Central registry of every structured world mutation the DM (or DM AI
// Narrate) can apply. Each action kind has:
//   - a zod schema describing its payload
//   - an apply() that mutates the underlying table(s) AND emits a
//     timeline event so the change is auto-recorded
//
// Both direct DM endpoints (POST /adjust, POST /locations/:id/details/...)
// and the DM AI Narrate "Apply All" path go through this registry, so the
// resulting timeline entries look identical regardless of origin.
//
// Failures inside a single applyAction throw; callers (notably bulkApply)
// catch and record the failure on dm_draft_proposals.status='failed'
// without aborting the rest of the batch.
//
// Phase 1 scope: action schemas + applyAction + bulkApply. Routes that
// expose these to HTTP (dmAdjust, locationDetails, etc.) are added in
// Phase 2.

import { z } from 'zod';
import { query, getClient } from '../db/client';
import { AppError } from '../middleware/error';
import { resolveCharacterByName } from './characterNameResolver';
import {
  emitTimelineEvent,
  type TimelineCategory,
  type TimelineOrigin,
  type TimelineRef,
  type TimelineVisibility,
  type EmittedTimelineEvent,
} from './timeline';
import {
  indexLocation,
  indexQuest,
  indexFaction,
  indexCharacter,
  reindexNpcFromDatabase,
} from './campaignEmbeddingWrites';
import { publish } from '../events';
import { findSrdItem } from './srdItemLookup';
import {
  fetchItemConfigBySlug,
  resolveStrictItemConfigForAward,
  type ItemConfig,
} from './dndItemCatalogSearch';
import { resolveFeature } from './featureResolvers';
import { syncNpcStatBlockToLinkedCompanion } from './npcCompanionSync';

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

export interface WorldActionContext {
  campaignId: string;
  sessionId?: string | null;
  sceneId?: string | null;
  actorUserId?: string | null;
  /** How this action was triggered. Defaults to 'system' if omitted. */
  originatedVia?: TimelineOrigin;
}

const SkillNames = z.enum([
  'perception', 'investigation', 'arcana', 'history',
  'nature', 'religion', 'insight', 'medicine',
  'survival', 'other',
]);

const DispositionNames = z.enum([
  'hostile', 'unfriendly', 'indifferent', 'friendly', 'helpful',
]);

const QuestStatusNames = z.enum([
  'introduced', 'active', 'completed', 'failed',
]);

// Map of "logical" quest status values used by the AI to the actual
// `quests.status` enum values stored in the DB. The schema currently only
// has active/completed/failed/abandoned; the plan introduces 'introduced'
// as a UI label that maps to 'active' internally.
function dbQuestStatus(s: z.infer<typeof QuestStatusNames>): string {
  if (s === 'introduced') return 'active';
  return s;
}

function standingLabel(value: number): string {
  if (value <= -60) return 'hostile';
  if (value <= -20) return 'unfriendly';
  if (value <= 19)  return 'neutral';
  if (value <= 59)  return 'friendly';
  return 'allied';
}

interface ModeRow {
  currentMode: 'adventuring' | 'combat' | 'rest';
}

async function loadCampaignMode(campaignId: string): Promise<ModeRow['currentMode']> {
  const { rows: [row] } = await query<ModeRow>(
    `SELECT current_mode AS "currentMode" FROM campaigns WHERE id = $1`,
    [campaignId]
  );
  return row?.currentMode ?? 'adventuring';
}

/**
 * Pick the timeline category for an action that may happen in or out of
 * combat (e.g. item_used, hp_adjusted). Combat takes precedence over the
 * default. Pure-narrative actions just hard-code their category.
 */
async function categoryForCurrentMode(
  campaignId: string,
  fallback: TimelineCategory = 'adventuring'
): Promise<TimelineCategory> {
  const mode = await loadCampaignMode(campaignId);
  return mode === 'combat' ? 'combat' : fallback;
}

// ---------------------------------------------------------------------------
// 1. log_event — explicit free-text timeline entry (catch-all)
// ---------------------------------------------------------------------------

const RefSchema = z.object({
  entityType: z.enum([
    'npc', 'character', 'location', 'location_detail',
    'enemy', 'combatant', 'item', 'spell',
    'encounter', 'scene', 'faction', 'quest',
  ]),
  entityId: z.string().uuid().nullable().optional(),
  label: z.string().min(1),
});

const LogEventSchema = z.object({
  category: z.enum(['combat', 'adventuring', 'interaction']),
  eventType: z.string().min(1).default('dm_note'),
  summary: z.string().min(1),
  visibility: z.enum(['public', 'dm_only']).default('public'),
  refs: z.array(RefSchema).default([]),
  data: z.record(z.unknown()).default({}),
});

// ---------------------------------------------------------------------------
// 2 / 3. update_npc_notes / update_npc_dm_notes
// ---------------------------------------------------------------------------

const UpdateNpcNotesSchema = z.object({
  npcId: z.string().uuid(),
  appendNotes: z.string().min(1),
  visibility: z.enum(['public', 'dm_only']).default('public'),
});

const UpdateNpcDmNotesSchema = z.object({
  npcId: z.string().uuid(),
  appendDmNotes: z.string().min(1),
});

// ---------------------------------------------------------------------------
// 4. set_npc_disposition
// ---------------------------------------------------------------------------

const SetNpcDispositionSchema = z.object({
  npcId: z.string().uuid(),
  characterId: z.string().uuid().nullable().optional(),
  disposition: DispositionNames,
});

// ---------------------------------------------------------------------------
// 5. create_npc
// ---------------------------------------------------------------------------

const CreateNpcSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().optional(),
  locationId: z.string().uuid().nullable().optional(),
  factionId: z.string().uuid().nullable().optional(),
  visibility: z.enum(['public', 'dm_only']).default('dm_only'),
});

const NpcStatBlockPatchSchema = z
  .object({
    source: z.enum(['srd', 'saved_enemy']).nullable().optional(),
    ref: z.string().nullable().optional(),
    profile: z.record(z.unknown()).nullable().optional(),
  })
  .optional();

// ---------------------------------------------------------------------------
// 5b. update_npc — patch sheet fields (same surface as PATCH /npcs)
// ---------------------------------------------------------------------------

const UpdateNpcSchema = z.object({
  npcId: z.string().uuid(),
  name: z.string().min(1).max(100).optional(),
  description: z.string().optional(),
  status: z.string().optional(),
  factionId: z.string().uuid().nullable().optional(),
  locationId: z.string().uuid().nullable().optional(),
  notes: z.string().optional(),
  dmNotes: z.string().optional(),
  statBlock: NpcStatBlockPatchSchema,
  showInWorldRoster: z.boolean().optional(),
  travelsWithParty: z.boolean().optional(),
});

// ---------------------------------------------------------------------------
// 6. update_location
// ---------------------------------------------------------------------------

const UpdateLocationSchema = z.object({
  locationId: z.string().uuid(),
  description: z.string().optional(),
  notes: z.string().optional(),
  dmNotes: z.string().optional(),
  visibility: z.enum(['public', 'dm_only']).default('dm_only'),
});

// ---------------------------------------------------------------------------
// 7. reveal_location_detail
// ---------------------------------------------------------------------------

const RevealLocationDetailSchema = z.object({
  detailId: z.string().uuid(),
});

// ---------------------------------------------------------------------------
// 8. create_location_detail
// ---------------------------------------------------------------------------

const CreateLocationDetailSchema = z.object({
  locationId: z.string().uuid(),
  name: z.string().min(1).max(200),
  visibleSummary: z.string().optional(),
  hiddenDescription: z.string().optional(),
  skill: SkillNames.default('perception'),
  dc: z.number().int().min(1).max(40).nullable().optional(),
  questId: z.string().uuid().nullable().optional(),
});

// ---------------------------------------------------------------------------
// 9. set_current_location
// ---------------------------------------------------------------------------

const SetCurrentLocationSchema = z.object({
  locationId: z.string().uuid(),
});

// ---------------------------------------------------------------------------
// 10. adjust_character_hp
// ---------------------------------------------------------------------------

const AdjustCharacterHpSchema = z.object({
  characterId: z.string().uuid(),
  delta: z.number().int(),
  reason: z.string().optional(),
});

// ---------------------------------------------------------------------------
// 11 / 12 / 13 / 14. condition actions
// ---------------------------------------------------------------------------

const ApplyConditionSchema = z.object({
  targetType: z.enum(['combatant', 'character']),
  targetId: z.string().uuid(),
  condition: z.string().min(1),
  source: z.string().max(200).optional(),
  notes: z.string().max(2000).optional(),
  expiresAt: z.string().datetime().optional(),
  durationRounds: z.number().int().min(1).optional(),
});

const RemoveConditionSchema = z.object({
  targetType: z.enum(['combatant', 'character']),
  targetId: z.string().uuid(),
  condition: z.string().min(1),
});

const ApplyCombatantConditionSchema = z.object({
  combatantId: z.string().uuid(),
  condition: z.string().min(1),
  durationRounds: z.number().int().min(1).optional(),
});

const RemoveCombatantConditionSchema = z.object({
  combatantId: z.string().uuid(),
  condition: z.string().min(1),
});

const ApplyCharacterConditionSchema = z.object({
  characterId: z.string().uuid(),
  condition: z.string().min(1),
  source: z.string().max(200).optional(),
  notes: z.string().max(2000).optional(),
  expiresAt: z.string().datetime().optional(),
});

const RemoveCharacterConditionSchema = z.object({
  characterId: z.string().uuid(),
  condition: z.string().min(1),
});

// ---------------------------------------------------------------------------
// 13. award_currency
// ---------------------------------------------------------------------------

const AwardCurrencySchema = z.object({
  scope: z.enum(['party', 'character']),
  characterId: z.string().uuid().optional(),
  cp: z.number().int().optional(),
  sp: z.number().int().optional(),
  ep: z.number().int().optional(),
  gp: z.number().int().optional(),
  pp: z.number().int().optional(),
  reason: z.string().optional(),
});

// ---------------------------------------------------------------------------
// 14. award_item / purchase_item
// ---------------------------------------------------------------------------

const ItemCatalogSourceSchema = z.enum(['srd-equipment', 'srd-magic-item', 'srd-valuables']);

const AwardItemSchema = z
  .object({
    characterId: z.string().uuid(),
    name: z.string().min(1).max(200),
    quantity: z.number().int().min(1).default(1),
    description: z.string().max(4000).optional(),
    /** When true, grant a manual item if the name cannot be resolved to the SRD catalog. */
    allowUnmatched: z.boolean().optional(),
    /** DM-picked catalog row (from /rules/items/search). Requires catalogSource. */
    catalogSlug: z.string().min(1).max(200).optional(),
    catalogSource: ItemCatalogSourceSchema.optional(),
  })
  .refine((v) => !v.catalogSlug || v.catalogSource, {
    message: 'catalogSource is required when catalogSlug is set',
  });

// purchase_item bundles item grant + currency deduction into one atomic action.
// Cost fields are positive numbers representing what the character pays.
const PurchaseItemSchema = z
  .object({
    characterId: z.string().uuid(),
    name: z.string().min(1).max(200),
    quantity: z.number().int().min(1).default(1),
    description: z.string().max(4000).optional(),
    allowUnmatched: z.boolean().optional(),
    catalogSlug: z.string().min(1).max(200).optional(),
    catalogSource: ItemCatalogSourceSchema.optional(),
    cp: z.number().int().min(0).optional(),
    sp: z.number().int().min(0).optional(),
    ep: z.number().int().min(0).optional(),
    gp: z.number().int().min(0).optional(),
    pp: z.number().int().min(0).optional(),
  })
  .refine((v) => !v.catalogSlug || v.catalogSource, {
    message: 'catalogSource is required when catalogSlug is set',
  });

// ---------------------------------------------------------------------------
// 15a. transfer_currency — move currency from one character to another
// ---------------------------------------------------------------------------

const TransferCurrencyBetweenCharsSchema = z.object({
  sourceCharacterName: z.string().min(1).max(100),
  targetCharacterName: z.string().min(1).max(100),
  cp: z.number().int().min(0).optional(),
  sp: z.number().int().min(0).optional(),
  ep: z.number().int().min(0).optional(),
  gp: z.number().int().min(0).optional(),
  pp: z.number().int().min(0).optional(),
  reason: z.string().max(200).optional(),
});

// ---------------------------------------------------------------------------
// 15b. transfer_item — move an item from one character's inventory to another
// ---------------------------------------------------------------------------

const TransferItemBetweenCharsSchema = z.object({
  sourceCharacterName: z.string().min(1).max(100),
  targetCharacterName: z.string().min(1).max(100),
  itemName: z.string().min(1).max(200),
  quantity: z.number().int().min(1).default(1),
  reason: z.string().max(200).optional(),
});

// ---------------------------------------------------------------------------
// 15. update_quest_status
// ---------------------------------------------------------------------------

const UpdateQuestStatusSchema = z.object({
  questId: z.string().uuid().optional(),
  name: z.string().max(200).optional(),
  status: QuestStatusNames,
  description: z.string().optional(),
}).refine((v) => v.questId || v.name, {
  message: 'questId or name is required',
});

// ---------------------------------------------------------------------------
// 16. adjust_faction_standing
// ---------------------------------------------------------------------------

const AdjustFactionStandingSchema = z.object({
  factionId: z.string().uuid(),
  delta: z.number().int().min(-200).max(200),
  reason: z.string().optional(),
});

// ---------------------------------------------------------------------------
// 17. log_rest
// ---------------------------------------------------------------------------

const LogRestSchema = z.object({
  kind: z.enum(['short', 'long']),
  participantCharacterIds: z.array(z.string().uuid()).optional(),
  summary: z.string().optional(),
});

// ---------------------------------------------------------------------------
// 18 / 19. grant_inspiration / spend_inspiration
// ---------------------------------------------------------------------------

const InspirationSchema = z.object({
  characterId: z.string().uuid(),
  reason: z.string().optional(),
});

// ---------------------------------------------------------------------------
// 20. item_used — player inventory “Use” (healing potions, charges, consumables)
// ---------------------------------------------------------------------------

const ItemUsedSchema = z.object({
  characterId: z.string().uuid(),
  itemId: z.string().uuid(),
});

// ---------------------------------------------------------------------------
// 21. activate_class_feature / 22. deactivate_class_feature
// ---------------------------------------------------------------------------

const ActivateClassFeaturePayloadSchema = z.object({
  characterId:     z.string().uuid(),
  characterName:   z.string().min(1).max(100).optional(),
  featureSlug:     z.string().min(1).max(80),
  featureName:     z.string().min(1).max(120),
  markedTargetId:  z.string().uuid().optional(),
});

const DeactivateClassFeaturePayloadSchema = z.object({
  characterId: z.string().uuid(),
  featureSlug: z.string().min(1).max(80),
});

// ---------------------------------------------------------------------------
// Discriminated-union of every action kind
// ---------------------------------------------------------------------------

export const WorldActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('log_event'),                payload: LogEventSchema }),
  z.object({ kind: z.literal('update_npc_notes'),         payload: UpdateNpcNotesSchema }),
  z.object({ kind: z.literal('update_npc_dm_notes'),      payload: UpdateNpcDmNotesSchema }),
  z.object({ kind: z.literal('set_npc_disposition'),      payload: SetNpcDispositionSchema }),
  z.object({ kind: z.literal('create_npc'),               payload: CreateNpcSchema }),
  z.object({ kind: z.literal('update_npc'),               payload: UpdateNpcSchema }),
  z.object({ kind: z.literal('update_location'),          payload: UpdateLocationSchema }),
  z.object({ kind: z.literal('reveal_location_detail'),   payload: RevealLocationDetailSchema }),
  z.object({ kind: z.literal('create_location_detail'),   payload: CreateLocationDetailSchema }),
  z.object({ kind: z.literal('set_current_location'),     payload: SetCurrentLocationSchema }),
  z.object({ kind: z.literal('adjust_character_hp'),      payload: AdjustCharacterHpSchema }),
  z.object({ kind: z.literal('apply_condition'),          payload: ApplyConditionSchema }),
  z.object({ kind: z.literal('remove_condition'),         payload: RemoveConditionSchema }),
  z.object({ kind: z.literal('apply_combatant_condition'), payload: ApplyCombatantConditionSchema }),
  z.object({ kind: z.literal('remove_combatant_condition'), payload: RemoveCombatantConditionSchema }),
  z.object({ kind: z.literal('apply_character_condition'), payload: ApplyCharacterConditionSchema }),
  z.object({ kind: z.literal('remove_character_condition'), payload: RemoveCharacterConditionSchema }),
  z.object({ kind: z.literal('award_currency'),           payload: AwardCurrencySchema }),
  z.object({ kind: z.literal('award_item'),               payload: AwardItemSchema }),
  z.object({ kind: z.literal('purchase_item'),            payload: PurchaseItemSchema }),
  z.object({ kind: z.literal('transfer_currency'),        payload: TransferCurrencyBetweenCharsSchema }),
  z.object({ kind: z.literal('transfer_item'),            payload: TransferItemBetweenCharsSchema }),
  z.object({ kind: z.literal('update_quest_status'),      payload: UpdateQuestStatusSchema }),
  z.object({ kind: z.literal('adjust_faction_standing'),  payload: AdjustFactionStandingSchema }),
  z.object({ kind: z.literal('log_rest'),                 payload: LogRestSchema }),
  z.object({ kind: z.literal('grant_inspiration'),        payload: InspirationSchema }),
  z.object({ kind: z.literal('spend_inspiration'),        payload: InspirationSchema }),
  z.object({ kind: z.literal('item_used'),                payload: ItemUsedSchema }),
  z.object({ kind: z.literal('activate_class_feature'),  payload: ActivateClassFeaturePayloadSchema }),
  z.object({ kind: z.literal('deactivate_class_feature'), payload: DeactivateClassFeaturePayloadSchema }),
]);

export type WorldAction = z.infer<typeof WorldActionSchema>;
export type WorldActionKind = WorldAction['kind'];

export const WORLD_ACTION_KINDS: WorldActionKind[] = [
  'log_event',
  'update_npc_notes',
  'update_npc_dm_notes',
  'set_npc_disposition',
  'create_npc',
  'update_npc',
  'update_location',
  'reveal_location_detail',
  'create_location_detail',
  'set_current_location',
  'adjust_character_hp',
  'apply_condition',
  'remove_condition',
  'apply_combatant_condition',
  'remove_combatant_condition',
  'apply_character_condition',
  'remove_character_condition',
  'award_currency',
  'award_item',
  'purchase_item',
  'transfer_currency',
  'transfer_item',
  'update_quest_status',
  'adjust_faction_standing',
  'log_rest',
  'grant_inspiration',
  'spend_inspiration',
  'item_used',
  'activate_class_feature',
  'deactivate_class_feature',
];

// ---------------------------------------------------------------------------
// applyAction
// ---------------------------------------------------------------------------

export interface ApplyActionResult {
  event: EmittedTimelineEvent;
  /** The created/updated entity id, when meaningful (npc, detail, quest). */
  resultId?: string;
}

export async function applyAction(
  action: WorldAction,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  switch (action.kind) {
    case 'log_event':              return applyLogEvent(action.payload, ctx);
    case 'update_npc_notes':       return applyUpdateNpcNotes(action.payload, ctx);
    case 'update_npc_dm_notes':    return applyUpdateNpcDmNotes(action.payload, ctx);
    case 'set_npc_disposition':    return applySetNpcDisposition(action.payload, ctx);
    case 'create_npc':             return applyCreateNpc(action.payload, ctx);
    case 'update_npc':             return applyUpdateNpc(action.payload, ctx);
    case 'update_location':        return applyUpdateLocation(action.payload, ctx);
    case 'reveal_location_detail': return applyRevealLocationDetail(action.payload, ctx);
    case 'create_location_detail': return applyCreateLocationDetail(action.payload, ctx);
    case 'set_current_location':   return applySetCurrentLocation(action.payload, ctx);
    case 'adjust_character_hp':    return applyAdjustCharacterHp(action.payload, ctx);
    case 'apply_condition':        return applyApplyCondition(action.payload, ctx);
    case 'remove_condition':       return applyRemoveCondition(action.payload, ctx);
    case 'apply_combatant_condition':
      return applyApplyCondition({
        targetType: 'combatant',
        targetId: action.payload.combatantId,
        condition: action.payload.condition,
        durationRounds: action.payload.durationRounds,
      }, ctx);
    case 'remove_combatant_condition':
      return applyRemoveCondition({
        targetType: 'combatant',
        targetId: action.payload.combatantId,
        condition: action.payload.condition,
      }, ctx);
    case 'apply_character_condition':
      return applyApplyCondition({
        targetType: 'character',
        targetId: action.payload.characterId,
        condition: action.payload.condition,
        source: action.payload.source,
        notes: action.payload.notes,
        expiresAt: action.payload.expiresAt,
      }, ctx);
    case 'remove_character_condition':
      return applyRemoveCondition({
        targetType: 'character',
        targetId: action.payload.characterId,
        condition: action.payload.condition,
      }, ctx);
    case 'award_currency':         return applyAwardCurrency(action.payload, ctx);
    case 'award_item':             return applyAwardItem(action.payload, ctx);
    case 'purchase_item':          return applyPurchaseItem(action.payload, ctx);
    case 'transfer_currency':      return applyTransferCurrencyBetweenChars(action.payload, ctx);
    case 'transfer_item':          return applyTransferItemBetweenChars(action.payload, ctx);
    case 'update_quest_status':    return applyUpdateQuestStatus(action.payload, ctx);
    case 'adjust_faction_standing':return applyAdjustFactionStanding(action.payload, ctx);
    case 'log_rest':               return applyLogRest(action.payload, ctx);
    case 'grant_inspiration':        return applyGrantInspiration(action.payload, ctx);
    case 'spend_inspiration':        return applySpendInspiration(action.payload, ctx);
    case 'item_used':                return applyItemUsed(action.payload, ctx);
    case 'activate_class_feature':   return applyActivateClassFeatureWorld(action.payload, ctx);
    case 'deactivate_class_feature': return applyDeactivateClassFeatureWorld(action.payload, ctx);
  }
}

// ---------------------------------------------------------------------------
// Per-action implementations
// ---------------------------------------------------------------------------

async function applyLogEvent(
  p: z.infer<typeof LogEventSchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId: ctx.sessionId,
    sceneId: ctx.sceneId,
    category: p.category,
    eventType: p.eventType,
    actor: { userId: ctx.actorUserId },
    visibility: p.visibility,
    originatedVia: ctx.originatedVia,
    summary: p.summary,
    sceneLocal: p.eventType === 'scene_note',
    data: p.data,
    refs: p.refs,
  });
  return { event };
}

async function loadNpcForRefs(npcId: string): Promise<{
  name: string;
  description: string | null;
  status: string | null;
  notes: string | null;
  dmNotes: string | null;
  factionName: string | null;
  locationName: string | null;
} | null> {
  const { rows: [row] } = await query<{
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
       LEFT JOIN factions  f ON f.id = n.faction_id
       LEFT JOIN locations l ON l.id = n.location_id
      WHERE n.id = $1`,
    [npcId]
  );
  return row ?? null;
}

async function applyUpdateNpcNotes(
  p: z.infer<typeof UpdateNpcNotesSchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  const { rows: [updated] } = await query<{ name: string }>(
    `UPDATE npcs
        SET notes = COALESCE(NULLIF(notes, ''), '') ||
                    CASE WHEN COALESCE(notes, '') = '' THEN '' ELSE E'\n' END ||
                    $1,
            updated_at = NOW()
      WHERE id = $2 AND campaign_id = $3
      RETURNING name`,
    [p.appendNotes, p.npcId, ctx.campaignId]
  );
  if (!updated) throw new AppError(404, 'NPC not found');

  await reindexNpcFromDatabase(ctx.campaignId, p.npcId);

  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId: ctx.sessionId,
    sceneId: ctx.sceneId,
    category: 'adventuring',
    eventType: 'npc_updated',
    actor: { userId: ctx.actorUserId },
    visibility: p.visibility,
    originatedVia: ctx.originatedVia,
    summary: `${updated.name}: ${truncateOneLine(p.appendNotes, 160)}`,
    data: { npcId: p.npcId, appended: p.appendNotes },
    refs: [{ entityType: 'npc', entityId: p.npcId, label: updated.name }],
  });
  return { event, resultId: p.npcId };
}

async function applyUpdateNpcDmNotes(
  p: z.infer<typeof UpdateNpcDmNotesSchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  const { rows: [updated] } = await query<{ name: string }>(
    `UPDATE npcs
        SET dm_notes = COALESCE(NULLIF(dm_notes, ''), '') ||
                       CASE WHEN COALESCE(dm_notes, '') = '' THEN '' ELSE E'\n' END ||
                       $1,
            updated_at = NOW()
      WHERE id = $2 AND campaign_id = $3
      RETURNING name`,
    [p.appendDmNotes, p.npcId, ctx.campaignId]
  );
  if (!updated) throw new AppError(404, 'NPC not found');

  await reindexNpcFromDatabase(ctx.campaignId, p.npcId);

  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId: ctx.sessionId,
    sceneId: ctx.sceneId,
    category: 'adventuring',
    eventType: 'npc_updated',
    actor: { userId: ctx.actorUserId },
    visibility: 'dm_only',
    originatedVia: ctx.originatedVia,
    summary: `${updated.name} (DM notes): ${truncateOneLine(p.appendDmNotes, 160)}`,
    data: { npcId: p.npcId, appendedDmNotes: p.appendDmNotes },
    refs: [{ entityType: 'npc', entityId: p.npcId, label: updated.name }],
  });
  return { event, resultId: p.npcId };
}

async function applySetNpcDisposition(
  p: z.infer<typeof SetNpcDispositionSchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  const { rows: [npc] } = await query<{ name: string }>(
    `SELECT name FROM npcs WHERE id = $1 AND campaign_id = $2`,
    [p.npcId, ctx.campaignId]
  );
  if (!npc) throw new AppError(404, 'NPC not found');

  let charName: string | null = null;
  if (p.characterId) {
    const { rows: [row] } = await query<{ name: string }>(
      `SELECT name FROM characters WHERE id = $1 AND campaign_id = $2`,
      [p.characterId, ctx.campaignId]
    );
    charName = row?.name ?? null;
  }

  // Upsert into npc_dispositions. Use the matching partial-unique index
  // depending on whether we're scoping to a specific character or to the
  // party as a whole.
  if (p.characterId) {
    await query(
      `INSERT INTO npc_dispositions (npc_id, character_id, disposition, updated_by)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (npc_id, character_id) WHERE character_id IS NOT NULL
         DO UPDATE SET disposition = EXCLUDED.disposition,
                       updated_at  = NOW(),
                       updated_by  = EXCLUDED.updated_by`,
      [p.npcId, p.characterId, p.disposition, ctx.actorUserId ?? null]
    );
  } else {
    await query(
      `INSERT INTO npc_dispositions (npc_id, character_id, disposition, updated_by)
       VALUES ($1, NULL, $2, $3)
       ON CONFLICT (npc_id) WHERE character_id IS NULL
         DO UPDATE SET disposition = EXCLUDED.disposition,
                       updated_at  = NOW(),
                       updated_by  = EXCLUDED.updated_by`,
      [p.npcId, p.disposition, ctx.actorUserId ?? null]
    );
  }

  const audience = charName ? `toward ${charName}` : 'toward the party';
  const refs: TimelineRef[] = [
    { entityType: 'npc', entityId: p.npcId, label: npc.name },
  ];
  if (p.characterId && charName) {
    refs.push({ entityType: 'character', entityId: p.characterId, label: charName });
  }

  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId: ctx.sessionId,
    sceneId: ctx.sceneId,
    category: 'interaction',
    eventType: 'disposition_changed',
    actor: { userId: ctx.actorUserId, characterId: p.characterId ?? null },
    visibility: 'public',
    originatedVia: ctx.originatedVia,
    summary: `${npc.name} is now ${p.disposition} ${audience}.`,
    data: {
      npcId: p.npcId,
      characterId: p.characterId ?? null,
      disposition: p.disposition,
    },
    refs,
  });
  void reindexNpcFromDatabase(ctx.campaignId, p.npcId).catch((err) => {
    console.error('reindexNpcFromDatabase after disposition:', err);
  });
  return { event, resultId: p.npcId };
}

async function applyCreateNpc(
  p: z.infer<typeof CreateNpcSchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  const { rows: [npc] } = await query<{ npcId: string; name: string }>(
    `INSERT INTO npcs (campaign_id, name, description, status, location_id, faction_id)
     VALUES ($1, $2, $3, 'alive', $4, $5)
     RETURNING id AS "npcId", name`,
    [ctx.campaignId, p.name, p.description ?? null, p.locationId ?? null, p.factionId ?? null]
  );

  const refs: TimelineRef[] = [{ entityType: 'npc', entityId: npc.npcId, label: npc.name }];
  if (p.locationId) {
    const { rows: [loc] } = await query<{ name: string }>(
      `SELECT name FROM locations WHERE id = $1`,
      [p.locationId]
    );
    if (loc) refs.push({ entityType: 'location', entityId: p.locationId, label: loc.name });
  }

  await reindexNpcFromDatabase(ctx.campaignId, npc.npcId);

  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId: ctx.sessionId,
    sceneId: ctx.sceneId,
    category: 'adventuring',
    eventType: 'npc_introduced',
    actor: { userId: ctx.actorUserId },
    visibility: p.visibility,
    originatedVia: ctx.originatedVia,
    summary: `New NPC: ${npc.name}${p.description ? ` — ${truncateOneLine(p.description, 120)}` : ''}`,
    data: { npcId: npc.npcId, description: p.description ?? null },
    refs,
  });
  return { event, resultId: npc.npcId };
}

async function applyUpdateNpc(
  p: z.infer<typeof UpdateNpcSchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  const { rows: [before] } = await query<{ status: string }>(
    `SELECT status FROM npcs WHERE id = $1 AND campaign_id = $2`,
    [p.npcId, ctx.campaignId]
  );
  if (!before) throw new AppError(404, 'NPC not found');

  const sets: string[] = ['updated_at = NOW()'];
  const values: unknown[] = [];
  let i = 1;

  if (p.name !== undefined) {
    sets.push(`name = $${i++}`);
    values.push(p.name);
  }
  if (p.description !== undefined) {
    sets.push(`description = $${i++}`);
    values.push(p.description);
  }
  if (p.status !== undefined) {
    sets.push(`status = $${i++}`);
    values.push(p.status);
  }
  if (p.factionId !== undefined) {
    sets.push(`faction_id = $${i++}`);
    values.push(p.factionId);
  }
  if (p.locationId !== undefined) {
    sets.push(`location_id = $${i++}`);
    values.push(p.locationId);
  }
  if (p.notes !== undefined) {
    sets.push(`notes = $${i++}`);
    values.push(p.notes);
  }
  if (p.dmNotes !== undefined) {
    sets.push(`dm_notes = $${i++}`);
    values.push(p.dmNotes);
  }
  if (p.statBlock !== undefined) {
    sets.push(`stat_block_source = $${i++}`);
    values.push(p.statBlock?.source ?? null);
    sets.push(`stat_block_ref = $${i++}`);
    values.push(p.statBlock?.ref ?? null);
    if (p.statBlock?.profile !== undefined) {
      sets.push(`stat_block_profile = $${i++}`);
      values.push(p.statBlock.profile);
    }
  }

  if (p.travelsWithParty === true) {
    sets.push(`travels_with_party = $${i++}`);
    values.push(true);
    sets.push(`show_in_world_roster = TRUE`);
  } else {
    if (p.travelsWithParty === false) {
      sets.push(`travels_with_party = $${i++}`);
      values.push(false);
    }
    if (p.showInWorldRoster !== undefined) {
      sets.push(`show_in_world_roster = $${i++}`);
      values.push(p.showInWorldRoster);
    }
  }

  if (sets.length === 1) throw new AppError(400, 'No fields to update');

  values.push(p.npcId, ctx.campaignId);
  const { rows: [npc] } = await query<{
    npcId: string;
    name: string;
    status: string;
    description: string | null;
    notes: string | null;
    dmNotes: string | null;
    factionId: string | null;
    locationId: string | null;
  }>(
    `UPDATE npcs SET ${sets.join(', ')}
      WHERE id = $${i} AND campaign_id = $${i + 1}
      RETURNING id AS "npcId", name, status, description, notes,
                dm_notes AS "dmNotes", faction_id AS "factionId", location_id AS "locationId"`,
    values
  );
  if (!npc) throw new AppError(404, 'NPC not found');

  const shouldSyncCompanion =
    p.name !== undefined ||
    p.notes !== undefined ||
    p.statBlock !== undefined;
  const linkedCharacterId = shouldSyncCompanion
    ? await syncNpcStatBlockToLinkedCompanion(ctx.campaignId, npc.npcId)
    : null;

  await reindexNpcFromDatabase(ctx.campaignId, npc.npcId);

  const { npcId: _nid, ...patchBody } = p;
  await publish(ctx.campaignId, 'world.npc_updated', {
    npcId: npc.npcId,
    linkedCharacterId,
    ...patchBody,
  });

  const isStatusChange =
    p.status !== undefined && p.status !== before.status;
  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId: ctx.sessionId,
    sceneId: ctx.sceneId,
    category: 'adventuring',
    eventType: isStatusChange ? 'npc_updated' : 'dm_note',
    actor: { userId: ctx.actorUserId },
    visibility: isStatusChange ? 'public' : 'dm_only',
    originatedVia: ctx.originatedVia,
    summary: isStatusChange
      ? `${npc.name} is now ${npc.status}.`
      : `NPC updated: ${npc.name}`,
    data: { npcId: npc.npcId, fields: Object.keys(p).filter((k) => k !== 'npcId') },
    refs: [{ entityType: 'npc', entityId: npc.npcId, label: npc.name }],
  });
  return { event, resultId: npc.npcId };
}

async function applyUpdateLocation(
  p: z.infer<typeof UpdateLocationSchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  const sets: string[] = ['updated_at = NOW()'];
  const values: unknown[] = [];
  let i = 1;
  if (p.description !== undefined) { sets.push(`description = $${i++}`); values.push(p.description); }
  if (p.notes       !== undefined) { sets.push(`notes = $${i++}`);       values.push(p.notes); }
  if (p.dmNotes     !== undefined) { sets.push(`dm_notes = $${i++}`);    values.push(p.dmNotes); }

  if (sets.length === 1) throw new AppError(400, 'No fields to update');
  values.push(p.locationId, ctx.campaignId);

  const { rows: [loc] } = await query<{
    locationId: string;
    name: string;
    description: string | null;
    notes: string | null;
    dmNotes: string | null;
    isCurrent: boolean;
  }>(
    `UPDATE locations SET ${sets.join(', ')}
      WHERE id = $${i} AND campaign_id = $${i + 1}
      RETURNING id AS "locationId", name, description, notes,
                dm_notes AS "dmNotes",
                is_current_party_location AS "isCurrent"`,
    values
  );
  if (!loc) throw new AppError(404, 'Location not found');

  indexLocation({
    campaignId: ctx.campaignId,
    locationId: loc.locationId,
    name: loc.name,
    description: loc.description,
    notes: loc.notes,
    dmNotes: loc.dmNotes,
    isCurrent: loc.isCurrent,
  });

  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId: ctx.sessionId,
    sceneId: ctx.sceneId,
    category: 'adventuring',
    // No dedicated event_type for location_updated yet in the enum; use
    // the generic `dm_note` so the row still lands in the timeline.
    eventType: 'dm_note',
    actor: { userId: ctx.actorUserId },
    visibility: p.visibility,
    originatedVia: ctx.originatedVia,
    summary: `Location updated: ${loc.name}`,
    data: { locationId: loc.locationId, fields: Object.keys(p) },
    refs: [{ entityType: 'location', entityId: loc.locationId, label: loc.name }],
  });
  return { event, resultId: loc.locationId };
}

async function applyRevealLocationDetail(
  p: z.infer<typeof RevealLocationDetailSchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  const { rows: [detail] } = await query<{
    detailId: string;
    name: string;
    locationId: string;
    locationName: string;
    questId: string | null;
    questStatus: string | null;
    questTitle: string | null;
    alreadyRevealed: boolean;
  }>(
    `SELECT ld.id AS "detailId",
            ld.name,
            ld.location_id AS "locationId",
            l.name AS "locationName",
            ld.quest_id AS "questId",
            q.status AS "questStatus",
            q.title  AS "questTitle",
            ld.revealed AS "alreadyRevealed"
       FROM location_details ld
       JOIN locations l ON l.id = ld.location_id
       LEFT JOIN quests q ON q.id = ld.quest_id
      WHERE ld.id = $1 AND l.campaign_id = $2`,
    [p.detailId, ctx.campaignId]
  );
  if (!detail) throw new AppError(404, 'Location detail not found');

  const refs: TimelineRef[] = [
    { entityType: 'location_detail', entityId: detail.detailId, label: detail.name },
    { entityType: 'location', entityId: detail.locationId, label: detail.locationName },
  ];
  if (detail.questId && detail.questTitle) {
    refs.push({ entityType: 'quest', entityId: detail.questId, label: detail.questTitle });
  }

  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId: ctx.sessionId,
    sceneId: ctx.sceneId,
    category: 'adventuring',
    eventType: 'detail_revealed',
    actor: { userId: ctx.actorUserId },
    visibility: 'public',
    originatedVia: ctx.originatedVia,
    summary: `Discovered at ${detail.locationName}: ${detail.name}`,
    data: { detailId: detail.detailId, locationId: detail.locationId },
    refs,
  });

  await query(
    `UPDATE location_details
        SET revealed = TRUE,
            revealed_at = COALESCE(revealed_at, NOW()),
            revealed_by_event_id = COALESCE(revealed_by_event_id, $2),
            updated_at = NOW()
      WHERE id = $1`,
    [p.detailId, event.eventId]
  );

  // If the detail is hooked to a quest that is still hidden, also surface
  // the quest hook as its own timeline event.
  if (detail.questId && detail.questStatus === null) {
    // Quest exists but no status row — should not happen since `quests` has
    // a NOT NULL status default. Defensive no-op.
  } else if (detail.questId && detail.questTitle && detail.questStatus !== 'completed' && detail.questStatus !== 'failed') {
    await emitTimelineEvent({
      campaignId: ctx.campaignId,
      sessionId: ctx.sessionId,
      sceneId: ctx.sceneId,
      category: 'adventuring',
      eventType: 'quest_introduced',
      actor: { userId: ctx.actorUserId },
      visibility: 'public',
      originatedVia: ctx.originatedVia,
      summary: `New quest hook: ${detail.questTitle}`,
      data: { questId: detail.questId, viaDetailId: detail.detailId },
      refs: [
        { entityType: 'quest', entityId: detail.questId, label: detail.questTitle },
        { entityType: 'location_detail', entityId: detail.detailId, label: detail.name },
      ],
    });
  }

  return { event, resultId: detail.detailId };
}

async function applyCreateLocationDetail(
  p: z.infer<typeof CreateLocationDetailSchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  // Verify the location belongs to this campaign before inserting.
  const { rows: [loc] } = await query<{ name: string }>(
    `SELECT name FROM locations WHERE id = $1 AND campaign_id = $2`,
    [p.locationId, ctx.campaignId]
  );
  if (!loc) throw new AppError(404, 'Location not found in campaign');

  const { rows: [detail] } = await query<{ detailId: string }>(
    `INSERT INTO location_details
       (location_id, name, visible_summary, hidden_description, skill, dc, quest_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id AS "detailId"`,
    [
      p.locationId, p.name, p.visibleSummary ?? null, p.hiddenDescription ?? null,
      p.skill, p.dc ?? null, p.questId ?? null,
    ]
  );

  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId: ctx.sessionId,
    sceneId: ctx.sceneId,
    category: 'adventuring',
    eventType: 'dm_note',
    actor: { userId: ctx.actorUserId },
    visibility: 'dm_only',
    originatedVia: ctx.originatedVia,
    summary: `DM authored detail at ${loc.name}: ${p.name}`,
    data: { detailId: detail.detailId, locationId: p.locationId, skill: p.skill, dc: p.dc ?? null },
    refs: [
      { entityType: 'location_detail', entityId: detail.detailId, label: p.name },
      { entityType: 'location',        entityId: p.locationId,    label: loc.name },
    ],
  });
  return { event, resultId: detail.detailId };
}

async function applySetCurrentLocation(
  p: z.infer<typeof SetCurrentLocationSchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  const client = await getClient();
  let prev: { id: string; name: string } | null = null;
  let next: { name: string } = { name: '' };
  try {
    await client.query('BEGIN');
    const { rows: [target] } = await client.query<{ name: string }>(
      `SELECT name FROM locations WHERE id = $1 AND campaign_id = $2`,
      [p.locationId, ctx.campaignId]
    );
    if (!target) throw new AppError(404, 'Location not found');
    next = target;

    const { rows: prevRows } = await client.query<{ id: string; name: string }>(
      `SELECT id, name FROM locations
        WHERE campaign_id = $1 AND is_current_party_location = TRUE`,
      [ctx.campaignId]
    );
    prev = prevRows[0] ?? null;

    await client.query(
      `UPDATE locations
          SET is_current_party_location = FALSE, updated_at = NOW()
        WHERE campaign_id = $1 AND is_current_party_location = TRUE`,
      [ctx.campaignId]
    );
    await client.query(
      `UPDATE locations
          SET is_current_party_location = TRUE, updated_at = NOW()
        WHERE id = $1`,
      [p.locationId]
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  if (prev && prev.id !== p.locationId) {
    await emitTimelineEvent({
      campaignId: ctx.campaignId,
      sessionId: ctx.sessionId,
      sceneId: ctx.sceneId,
      category: 'adventuring',
      eventType: 'location_left',
      actor: { userId: ctx.actorUserId },
      visibility: 'public',
      originatedVia: ctx.originatedVia,
      summary: `Party left ${prev.name}.`,
      data: { fromLocationId: prev.id, toLocationId: p.locationId },
      refs: [{ entityType: 'location', entityId: prev.id, label: prev.name }],
    });
  }

  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId: ctx.sessionId,
    sceneId: ctx.sceneId,
    category: 'adventuring',
    eventType: 'location_set',
    actor: { userId: ctx.actorUserId },
    visibility: 'public',
    originatedVia: ctx.originatedVia,
    summary: `Party arrived at ${next.name}.`,
    data: {
      locationId: p.locationId,
      previousLocationId: prev?.id ?? null,
    },
    refs: [{ entityType: 'location', entityId: p.locationId, label: next.name }],
  });
  return { event, resultId: p.locationId };
}

async function applyAdjustCharacterHp(
  p: z.infer<typeof AdjustCharacterHpSchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  const { rows: [ch] } = await query<{
    name: string;
    hpCurrent: number | null;
    hpMax: number | null;
    ownerUserId: string;
  }>(
    `SELECT name, hp_current AS "hpCurrent", hp_max AS "hpMax",
            owner_user_id AS "ownerUserId"
       FROM characters WHERE id = $1 AND campaign_id = $2`,
    [p.characterId, ctx.campaignId]
  );
  if (!ch) throw new AppError(404, 'Character not found');

  const hpMax = ch.hpMax ?? 0;
  const before = ch.hpCurrent ?? 0;
  const after = Math.max(0, Math.min(hpMax, before + p.delta));

  await query(
    `UPDATE characters SET hp_current = $1, updated_at = NOW() WHERE id = $2`,
    [after, p.characterId]
  );

  const verb = p.delta < 0 ? 'took' : 'recovered';
  const amount = Math.abs(p.delta);
  const reason = p.reason ? ` (${p.reason})` : '';
  const category = await categoryForCurrentMode(ctx.campaignId);

  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId: ctx.sessionId,
    sceneId: ctx.sceneId,
    category,
    eventType: 'hp_adjusted',
    actor: { userId: ctx.actorUserId, characterId: p.characterId },
    visibility: 'public',
    originatedVia: ctx.originatedVia,
    summary: `${ch.name} ${verb} ${amount} HP${reason}. ${after}/${hpMax}`,
    data: {
      characterId: p.characterId,
      delta: p.delta,
      hpBefore: before,
      hpAfter: after,
      hpMax,
      reason: p.reason ?? null,
    },
    refs: [{ entityType: 'character', entityId: p.characterId, label: ch.name }],
  });
  return { event, resultId: p.characterId };
}

async function applyApplyCondition(
  p: z.infer<typeof ApplyConditionSchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  if (p.targetType === 'character') {
    const { rows: [ch] } = await query<{ name: string }>(
      `SELECT name FROM characters WHERE id = $1 AND campaign_id = $2`,
      [p.targetId, ctx.campaignId]
    );
    if (!ch) throw new AppError(404, 'Character not found');

    const event = await emitTimelineEvent({
      campaignId: ctx.campaignId,
      sessionId: ctx.sessionId,
      sceneId: ctx.sceneId,
      category: await categoryForCurrentMode(ctx.campaignId),
      eventType: 'condition_applied',
      actor: { userId: ctx.actorUserId, characterId: p.targetId },
      visibility: 'public',
      originatedVia: ctx.originatedVia,
      summary: `${ch.name} is ${p.condition}${p.durationRounds ? ` for ${p.durationRounds} rounds` : ''}.`,
      data: {
        targetType: 'character',
        characterId: p.targetId,
        condition: p.condition,
        durationRounds: p.durationRounds ?? null,
      },
      refs: [{ entityType: 'character', entityId: p.targetId, label: ch.name }],
    });

    await query(
      `INSERT INTO character_conditions
         (character_id, condition, source, notes, expires_at, applied_by_user_id, applied_via_event_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (character_id, condition) WHERE expires_at IS NULL
       DO UPDATE SET
         source = COALESCE(EXCLUDED.source, character_conditions.source),
         notes = COALESCE(EXCLUDED.notes, character_conditions.notes),
         expires_at = EXCLUDED.expires_at,
         applied_by_user_id = EXCLUDED.applied_by_user_id,
         applied_via_event_id = EXCLUDED.applied_via_event_id`,
      [
        p.targetId,
        p.condition,
        p.source ?? null,
        p.notes ?? null,
        p.expiresAt ?? null,
        ctx.actorUserId ?? null,
        event.eventId,
      ]
    );

    return { event, resultId: p.targetId };
  }

  // Combatant target — write to combatant_conditions like encounters.ts does.
  const { rows: [combatant] } = await query<{
    name: string;
    encounterId: string;
    currentRound: number | null;
  }>(
    `SELECT ec.name, ec.encounter_id AS "encounterId", e.current_round AS "currentRound"
       FROM encounter_combatants ec
       JOIN encounters e ON e.id = ec.encounter_id
      WHERE ec.id = $1 AND e.campaign_id = $2`,
    [p.targetId, ctx.campaignId]
  );
  if (!combatant) throw new AppError(404, 'Combatant not found');

  const round = combatant.currentRound ?? 1;
  const expiresAt = p.durationRounds != null ? round + p.durationRounds : null;
  await query(
    `INSERT INTO combatant_conditions
       (combatant_id, encounter_id, condition, applied_at_round, duration_rounds, expires_at_round, applied_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [p.targetId, combatant.encounterId, p.condition, round, p.durationRounds ?? null, expiresAt, ctx.actorUserId ?? null]
  );

  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId: ctx.sessionId,
    sceneId: ctx.sceneId,
    category: 'combat',
    eventType: 'condition_applied',
    actor: { userId: ctx.actorUserId, combatantId: p.targetId },
    visibility: 'public',
    originatedVia: ctx.originatedVia,
    summary: `${combatant.name} is ${p.condition}${p.durationRounds ? ` for ${p.durationRounds} rounds` : ''}.`,
    data: {
      targetType: 'combatant',
      combatantId: p.targetId,
      encounterId: combatant.encounterId,
      condition: p.condition,
      durationRounds: p.durationRounds ?? null,
    },
    refs: [
      { entityType: 'combatant', entityId: p.targetId, label: combatant.name },
      { entityType: 'encounter', entityId: combatant.encounterId, label: 'encounter' },
    ],
  });
  return { event, resultId: p.targetId };
}

async function applyRemoveCondition(
  p: z.infer<typeof RemoveConditionSchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  if (p.targetType === 'character') {
    const { rows: [ch] } = await query<{ name: string }>(
      `SELECT name FROM characters WHERE id = $1 AND campaign_id = $2`,
      [p.targetId, ctx.campaignId]
    );
    if (!ch) throw new AppError(404, 'Character not found');

    const event = await emitTimelineEvent({
      campaignId: ctx.campaignId,
      sessionId: ctx.sessionId,
      sceneId: ctx.sceneId,
      category: await categoryForCurrentMode(ctx.campaignId),
      eventType: 'condition_removed',
      actor: { userId: ctx.actorUserId, characterId: p.targetId },
      visibility: 'public',
      originatedVia: ctx.originatedVia,
      summary: `${ch.name} is no longer ${p.condition}.`,
      data: { targetType: 'character', characterId: p.targetId, condition: p.condition },
      refs: [{ entityType: 'character', entityId: p.targetId, label: ch.name }],
    });

    await query(
      `DELETE FROM character_conditions
        WHERE character_id = $1 AND condition = $2`,
      [p.targetId, p.condition]
    );

    return { event, resultId: p.targetId };
  }

  const { rows: [combatant] } = await query<{ name: string; encounterId: string }>(
    `SELECT ec.name, ec.encounter_id AS "encounterId"
       FROM encounter_combatants ec
       JOIN encounters e ON e.id = ec.encounter_id
      WHERE ec.id = $1 AND e.campaign_id = $2`,
    [p.targetId, ctx.campaignId]
  );
  if (!combatant) throw new AppError(404, 'Combatant not found');

  await query(
    `DELETE FROM combatant_conditions
       WHERE combatant_id = $1 AND encounter_id = $2 AND condition = $3`,
    [p.targetId, combatant.encounterId, p.condition]
  );

  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId: ctx.sessionId,
    sceneId: ctx.sceneId,
    category: 'combat',
    eventType: 'condition_removed',
    actor: { userId: ctx.actorUserId, combatantId: p.targetId },
    visibility: 'public',
    originatedVia: ctx.originatedVia,
    summary: `${combatant.name} is no longer ${p.condition}.`,
    data: {
      targetType: 'combatant',
      combatantId: p.targetId,
      encounterId: combatant.encounterId,
      condition: p.condition,
    },
    refs: [
      { entityType: 'combatant', entityId: p.targetId, label: combatant.name },
      { entityType: 'encounter', entityId: combatant.encounterId, label: 'encounter' },
    ],
  });
  return { event, resultId: p.targetId };
}

function assertCurrencySolvent(
  current: Record<string, number>,
  deltas: Record<'cp' | 'sp' | 'ep' | 'gp' | 'pp', number>,
  label: string
): void {
  const denoms = ['cp', 'sp', 'ep', 'gp', 'pp'] as const;
  for (const d of denoms) {
    const have = current[d] ?? 0;
    const next = have + deltas[d];
    if (next < 0) {
      throw new AppError(
        400,
        `${label} does not have enough ${d}: has ${have}, needs ${-deltas[d]} more for this change`
      );
    }
  }
}

async function applyAwardCurrency(
  p: z.infer<typeof AwardCurrencySchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  const denoms = ['cp', 'sp', 'ep', 'gp', 'pp'] as const;
  const deltas: Record<(typeof denoms)[number], number> = { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 };
  for (const d of denoms) deltas[d] = p[d] ?? 0;
  const totalAbs = denoms.reduce((s, d) => s + Math.abs(deltas[d]), 0);
  if (totalAbs === 0) throw new AppError(400, 'No currency to award');

  const refs: TimelineRef[] = [];
  let summarySubject = '';

  if (p.scope === 'party') {
    const { rows: [row] } = await query<{
      cp: number; sp: number; ep: number; gp: number; pp: number;
    }>(
      `SELECT cp, sp, ep, gp, pp FROM party_currency WHERE campaign_id = $1`,
      [ctx.campaignId]
    );
    const current: Record<string, number> = row
      ? { cp: row.cp, sp: row.sp, ep: row.ep, gp: row.gp, pp: row.pp }
      : { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 };
    assertCurrencySolvent(current, deltas, 'Party stash');

    await query(
      `INSERT INTO party_currency (campaign_id, cp, sp, ep, gp, pp)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (campaign_id) DO UPDATE
         SET cp = party_currency.cp + EXCLUDED.cp,
             sp = party_currency.sp + EXCLUDED.sp,
             ep = party_currency.ep + EXCLUDED.ep,
             gp = party_currency.gp + EXCLUDED.gp,
             pp = party_currency.pp + EXCLUDED.pp,
             updated_at = NOW()`,
      [ctx.campaignId, deltas.cp, deltas.sp, deltas.ep, deltas.gp, deltas.pp]
    );
    summarySubject = 'The party';
  } else {
    if (!p.characterId) throw new AppError(400, 'characterId required for character scope');
    const { rows: [ch] } = await query<{ name: string; currency: Record<string, number> | null }>(
      `SELECT name, currency FROM characters WHERE id = $1 AND campaign_id = $2`,
      [p.characterId, ctx.campaignId]
    );
    if (!ch) throw new AppError(404, 'Character not found');

    const current = ch.currency ?? { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 };
    assertCurrencySolvent(current, deltas, ch.name);
    const updated: Record<string, number> = { ...current };
    for (const d of denoms) updated[d] = (current[d] ?? 0) + deltas[d];
    await query(
      `UPDATE characters SET currency = $1::jsonb, updated_at = NOW() WHERE id = $2`,
      [JSON.stringify(updated), p.characterId]
    );
    refs.push({ entityType: 'character', entityId: p.characterId, label: ch.name });
    summarySubject = ch.name;
  }

  const parts = denoms
    .filter((d) => deltas[d] !== 0)
    .map((d) => `${deltas[d] > 0 ? '+' : ''}${deltas[d]} ${d}`);
  const reason = p.reason ? ` (${p.reason})` : '';
  const currencySummary = `${summarySubject}: ${parts.join(', ')}${reason}.`;

  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId: ctx.sessionId,
    sceneId: ctx.sceneId,
    category: await categoryForCurrentMode(ctx.campaignId),
    eventType: 'currency_awarded',
    actor: { userId: ctx.actorUserId, characterId: p.scope === 'character' ? p.characterId : null },
    visibility: 'public',
    originatedVia: ctx.originatedVia,
    summary: currencySummary,
    data: { scope: p.scope, characterId: p.characterId ?? null, deltas, reason: p.reason ?? null },
    refs,
  });
  return { event };
}

function catalogToInventoryFields(cfg: ItemConfig): Record<string, unknown> {
  const out: Record<string, unknown> = {
    name: cfg.name,
    slug: cfg.slug,
    source: cfg.source,
    category: cfg.category,
    equipable: cfg.equipable,
    consumable: cfg.consumable,
  };
  if (cfg.rarity != null) out.rarity = cfg.rarity;
  if (cfg.weight != null) out.weight = cfg.weight;
  if (cfg.cost != null) out.cost = cfg.cost;
  if (cfg.description != null) out.description = cfg.description;
  if (cfg.attunement != null) out.attunement = cfg.attunement;
  if (cfg.weapon) out.weapon = cfg.weapon;
  if (cfg.armor) out.armor = cfg.armor;
  return out;
}

async function resolveAwardItemCatalog(
  p: z.infer<typeof AwardItemSchema>
): Promise<{ catalog: ItemConfig | null; via: 'slug' | 'strict' | 'embedding' | 'manual' }> {
  if (p.catalogSlug && p.catalogSource) {
    const catalog = await fetchItemConfigBySlug(p.catalogSlug, p.catalogSource);
    if (!catalog) {
      throw new AppError(
        400,
        `No SRD catalog entry for slug "${p.catalogSlug}" (${p.catalogSource}). Search /rules/items/search or fix the draft.`
      );
    }
    return { catalog, via: 'slug' };
  }

  let catalog = await resolveStrictItemConfigForAward(p.name);
  if (catalog) return { catalog, via: 'strict' };

  const srd = await findSrdItem(p.name);
  if (srd?.slug && (srd.entity_type === 'equipment' || srd.entity_type === 'magic-item')) {
    const src = srd.entity_type === 'magic-item' ? 'srd-magic-item' : 'srd-equipment';
    catalog = await fetchItemConfigBySlug(srd.slug, src);
    if (catalog) return { catalog, via: 'embedding' };
  }

  if (!p.allowUnmatched) {
    throw new AppError(
      400,
      `Could not match item "${p.name}" to a unique SRD catalog entry (exact or prefix name). ` +
        'Use /rules/items/search, set catalogSlug + catalogSource on the proposal, or set allowUnmatched for a custom item.'
    );
  }

  return { catalog: null, via: 'manual' };
}

async function applyAwardItem(
  p: z.infer<typeof AwardItemSchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  const { catalog, via } = await resolveAwardItemCatalog(p);

  const { rows: [ch] } = await query<{ name: string; inventory: unknown }>(
    `SELECT name, inventory FROM characters WHERE id = $1 AND campaign_id = $2`,
    [p.characterId, ctx.campaignId]
  );
  if (!ch) throw new AppError(404, 'Character not found');

  const baseFromCatalog = catalog ? catalogToInventoryFields(catalog) : {
    name: p.name,
    source: 'manual',
    equipable: false,
    consumable: false,
  };
  const dmDescription = p.description?.trim();
  const resolvedDescription =
    dmDescription && dmDescription.length > 0
      ? dmDescription
      : (typeof baseFromCatalog.description === 'string' ? baseFromCatalog.description : undefined);

  const resolvedName = typeof baseFromCatalog.name === 'string' ? baseFromCatalog.name : p.name;

  const items: Array<Record<string, unknown>> = Array.isArray(ch.inventory)
    ? [...ch.inventory as Array<Record<string, unknown>>]
    : [];

  const matchesStack = (it: Record<string, unknown>): boolean => {
    if (catalog) {
      const sameSlug =
        typeof it.slug === 'string' &&
        it.slug === catalog.slug &&
        it.source === catalog.source;
      if (sameSlug) return true;
    }
    return typeof it.name === 'string' && it.name.toLowerCase() === resolvedName.toLowerCase();
  };

  let existingIdx = items.findIndex(matchesStack);

  let itemId: string;
  if (existingIdx >= 0) {
    const existing = items[existingIdx];
    const currentQty = typeof existing.quantity === 'number' ? existing.quantity : 1;
    itemId =
      typeof existing.itemId === 'string' && existing.itemId.length > 0
        ? existing.itemId
        : crypto.randomUUID();
    items[existingIdx] = {
      ...existing,
      ...baseFromCatalog,
      itemId,
      name: resolvedName,
      quantity: currentQty + p.quantity,
      ...(resolvedDescription != null ? { description: resolvedDescription } : {}),
    };
  } else {
    itemId = crypto.randomUUID();
    items.push({
      itemId,
      ...baseFromCatalog,
      name: resolvedName,
      quantity: p.quantity,
      ...(resolvedDescription != null ? { description: resolvedDescription } : {}),
    });
  }

  await query(
    `UPDATE characters SET inventory = $1::jsonb, updated_at = NOW() WHERE id = $2`,
    [JSON.stringify(items), p.characterId]
  );

  // Re-index character sheet so future narrate vector searches find the new item.
  void query<{
    name: string; class: string; level: number;
    race: string | null; subclass: string | null; background: string | null;
    hpCurrent: number | null; hpMax: number | null; ac: number | null;
    currency: unknown; spells: unknown; features: unknown;
  }>(
    `SELECT name, class, level, race, subclass, background,
            hp_current AS "hpCurrent", hp_max AS "hpMax", ac,
            currency, spells, features
       FROM characters WHERE id = $1`,
    [p.characterId]
  ).then(({ rows: [c] }) => {
    if (c) {
      indexCharacter({
        campaignId: ctx.campaignId,
        characterId: p.characterId,
        name: c.name,
        class: c.class,
        level: c.level,
        race: c.race,
        subclass: c.subclass,
        background: c.background,
        hpCurrent: c.hpCurrent,
        hpMax: c.hpMax,
        ac: c.ac,
        currency: c.currency,
        spells: c.spells,
        features: c.features,
        inventory: items,
      });
    }
  }).catch((err) => {
    console.warn('[applyAwardItem] character re-index failed:', err);
  });

  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId: ctx.sessionId,
    sceneId: ctx.sceneId,
    category: await categoryForCurrentMode(ctx.campaignId),
    eventType: 'item_awarded',
    actor: { userId: ctx.actorUserId, characterId: p.characterId },
    visibility: 'public',
    originatedVia: ctx.originatedVia,
    summary: `${ch.name} received ${p.quantity}× ${resolvedName}.`,
    data: {
      characterId: p.characterId,
      itemId,
      name: resolvedName,
      quantity: p.quantity,
      catalogResolution: via,
      matchedCatalog: via !== 'manual',
    },
    refs: [
      { entityType: 'character', entityId: p.characterId, label: ch.name },
      { entityType: 'item',      entityId: null,          label: resolvedName },
    ],
  });
  return { event, resultId: itemId };
}

async function applyPurchaseItem(
  p: z.infer<typeof PurchaseItemSchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  const denoms = ['cp', 'sp', 'ep', 'gp', 'pp'] as const;
  const costs: Record<(typeof denoms)[number], number> = { cp: p.cp ?? 0, sp: p.sp ?? 0, ep: p.ep ?? 0, gp: p.gp ?? 0, pp: p.pp ?? 0 };
  const totalCost = denoms.reduce((s, d) => s + costs[d], 0);

  // Verify affordability before touching inventory or currency.
  if (totalCost > 0) {
    const { rows: [ch] } = await query<{ name: string; currency: Record<string, number> | null }>(
      `SELECT name, currency FROM characters WHERE id = $1 AND campaign_id = $2`,
      [p.characterId, ctx.campaignId]
    );
    if (!ch) throw new AppError(404, 'Character not found');
    const current = ch.currency ?? {};
    const negativeDeltas: Record<(typeof denoms)[number], number> = { cp: -costs.cp, sp: -costs.sp, ep: -costs.ep, gp: -costs.gp, pp: -costs.pp };
    assertCurrencySolvent(current, negativeDeltas, ch.name);
  }

  // Grant the item first.
  const itemResult = await applyAwardItem({
    characterId: p.characterId,
    name: p.name,
    quantity: p.quantity,
    description: p.description,
    allowUnmatched: p.allowUnmatched,
    catalogSlug: p.catalogSlug,
    catalogSource: p.catalogSource,
  }, ctx);

  // Deduct currency only if a cost was specified.
  if (totalCost > 0) {
    const deductPayload: z.infer<typeof AwardCurrencySchema> = {
      scope: 'character',
      characterId: p.characterId,
      reason: `Purchased ${p.name}`,
    };
    for (const d of denoms) {
      if (costs[d] > 0) deductPayload[d] = -costs[d];
    }
    await applyAwardCurrency(deductPayload, ctx);
  }

  return itemResult;
}

async function applyUpdateQuestStatus(
  p: z.infer<typeof UpdateQuestStatusSchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  const dbStatus = dbQuestStatus(p.status);

  let questId = p.questId ?? null;
  let questTitle: string;
  let isNew = false;

  if (questId) {
    const { rows: [existing] } = await query<{ title: string; status: string }>(
      `SELECT title, status FROM quests WHERE id = $1 AND campaign_id = $2`,
      [questId, ctx.campaignId]
    );
    if (!existing) throw new AppError(404, 'Quest not found');
    questTitle = existing.title;
    await query(
      `UPDATE quests SET status = $1, updated_at = NOW(),
                         description = COALESCE($2, description)
       WHERE id = $3`,
      [dbStatus, p.description ?? null, questId]
    );
  } else {
    if (!p.name) throw new AppError(400, 'name required to create a new quest');
    const { rows: [created] } = await query<{ id: string; title: string }>(
      `INSERT INTO quests (campaign_id, title, description, status)
       VALUES ($1, $2, $3, $4)
       RETURNING id, title`,
      [ctx.campaignId, p.name, p.description ?? null, dbStatus]
    );
    questId = created.id;
    questTitle = created.title;
    isNew = true;
  }

  indexQuest({
    campaignId: ctx.campaignId,
    questId,
    title: questTitle,
    status: dbStatus,
    description: p.description ?? null,
  });

  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId: ctx.sessionId,
    sceneId: ctx.sceneId,
    category: 'adventuring',
    eventType: isNew ? 'quest_introduced' : 'quest_updated',
    actor: { userId: ctx.actorUserId },
    visibility: 'public',
    originatedVia: ctx.originatedVia,
    summary: isNew
      ? `New quest: ${questTitle}`
      : `Quest "${questTitle}" is now ${p.status}.`,
    data: { questId, status: p.status, dbStatus, isNew },
    refs: [{ entityType: 'quest', entityId: questId, label: questTitle }],
  });
  return { event, resultId: questId };
}

async function applyAdjustFactionStanding(
  p: z.infer<typeof AdjustFactionStandingSchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  const { rows: [faction] } = await query<{
    name: string;
    standingValue: number;
    description: string | null;
  }>(
    `SELECT name, standing_value AS "standingValue", description
       FROM factions WHERE id = $1 AND campaign_id = $2`,
    [p.factionId, ctx.campaignId]
  );
  if (!faction) throw new AppError(404, 'Faction not found');

  const next = Math.max(-100, Math.min(100, faction.standingValue + p.delta));
  const label = standingLabel(next);

  await query(
    `UPDATE factions
        SET standing_value = $1, standing_label = $2, updated_at = NOW()
      WHERE id = $3`,
    [next, label, p.factionId]
  );

  indexFaction({
    campaignId: ctx.campaignId,
    factionId: p.factionId,
    name: faction.name,
    description: faction.description,
    standingLabel: label,
    standingValue: next,
  });

  const sign = p.delta > 0 ? '+' : '';
  const reason = p.reason ? ` (${p.reason})` : '';
  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId: ctx.sessionId,
    sceneId: ctx.sceneId,
    category: 'adventuring',
    eventType: 'faction_changed',
    actor: { userId: ctx.actorUserId },
    visibility: 'public',
    originatedVia: ctx.originatedVia,
    summary: `${faction.name} standing ${sign}${p.delta} → ${next} (${label})${reason}.`,
    data: {
      factionId: p.factionId,
      delta: p.delta,
      standingValueBefore: faction.standingValue,
      standingValueAfter: next,
      standingLabel: label,
      reason: p.reason ?? null,
    },
    refs: [{ entityType: 'faction', entityId: p.factionId, label: faction.name }],
  });
  return { event, resultId: p.factionId };
}

async function applyLogRest(
  p: z.infer<typeof LogRestSchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  const refs: TimelineRef[] = [];
  if (p.participantCharacterIds && p.participantCharacterIds.length > 0) {
    const { rows } = await query<{ id: string; name: string }>(
      `SELECT id, name FROM characters
        WHERE campaign_id = $1 AND id = ANY($2::uuid[])`,
      [ctx.campaignId, p.participantCharacterIds]
    );
    for (const r of rows) refs.push({ entityType: 'character', entityId: r.id, label: r.name });
  }

  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId: ctx.sessionId,
    sceneId: ctx.sceneId,
    category: 'adventuring',
    eventType: p.kind === 'short' ? 'short_rest' : 'long_rest',
    actor: { userId: ctx.actorUserId },
    visibility: 'public',
    originatedVia: ctx.originatedVia,
    summary: p.summary ?? `Party took a ${p.kind} rest.`,
    data: { kind: p.kind, participantCharacterIds: p.participantCharacterIds ?? [] },
    refs,
  });
  return { event };
}

async function applyGrantInspiration(
  p: z.infer<typeof InspirationSchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  return setInspiration(p, ctx, true);
}

async function applySpendInspiration(
  p: z.infer<typeof InspirationSchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  return setInspiration(p, ctx, false);
}

async function setInspiration(
  p: z.infer<typeof InspirationSchema>,
  ctx: WorldActionContext,
  granted: boolean
): Promise<ApplyActionResult> {
  const { rows: [ch] } = await query<{ name: string; inspiration: boolean }>(
    `SELECT name, inspiration FROM characters WHERE id = $1 AND campaign_id = $2`,
    [p.characterId, ctx.campaignId]
  );
  if (!ch) throw new AppError(404, 'Character not found');

  await query(
    `UPDATE characters SET inspiration = $1, updated_at = NOW() WHERE id = $2`,
    [granted, p.characterId]
  );
  await publish(ctx.campaignId, 'character.resources_updated', {
    campaignId: ctx.campaignId,
    characterId: p.characterId,
  });

  const reason = p.reason ? ` (${p.reason})` : '';
  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId: ctx.sessionId,
    sceneId: ctx.sceneId,
    category: 'adventuring',
    eventType: granted ? 'inspiration_granted' : 'inspiration_spent',
    actor: { userId: ctx.actorUserId, characterId: p.characterId },
    visibility: 'public',
    originatedVia: ctx.originatedVia,
    summary: granted
      ? `${ch.name} gained inspiration${reason}.`
      : `${ch.name} spent inspiration${reason}.`,
    data: { characterId: p.characterId, granted, reason: p.reason ?? null },
    refs: [{ entityType: 'character', entityId: p.characterId, label: ch.name }],
  });
  return { event, resultId: p.characterId };
}

function rollNdX(n: number, sides: number): number {
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    sum += 1 + Math.floor(Math.random() * sides);
  }
  return sum;
}

function healingFromConsumableName(name: string, slug: string): {
  diceLabel: string;
  amount: number;
} | null {
  const n = name.toLowerCase();
  const s = slug.toLowerCase();
  const looksPotion =
    (n.includes('potion') && n.includes('heal'))
    || s.includes('potion-of-healing')
    || s === 'potion-of-healing';
  if (!looksPotion && !(n.includes('healing') && n.includes('potion'))) {
    return null;
  }
  if (n.includes('supreme') || s.includes('supreme')) {
    const amount = rollNdX(10, 4) + 20;
    return { diceLabel: '10d4+20', amount };
  }
  if (n.includes('superior') || s.includes('superior')) {
    const amount = rollNdX(8, 4) + 8;
    return { diceLabel: '8d4+8', amount };
  }
  if (n.includes('greater') || s.includes('greater')) {
    const amount = rollNdX(4, 4) + 4;
    return { diceLabel: '4d4+4', amount };
  }
  const amount = rollNdX(2, 4) + 2;
  return { diceLabel: '2d4+2', amount };
}

async function resolveSessionId(
  campaignId: string,
  ctx: WorldActionContext
): Promise<string | null> {
  if (ctx.sessionId) return ctx.sessionId;
  const { rows: [row] } = await query<{ id: string | null }>(
    `SELECT active_session_id AS id FROM campaigns WHERE id = $1`,
    [campaignId]
  );
  return row?.id ?? null;
}

function looksLikePotion(name: string, slug: string): boolean {
  const n = name.toLowerCase();
  const s = slug.toLowerCase();
  return (n.includes('potion') && n.includes('heal')) || s.includes('potion-of-healing');
}

function applyConsumeQuantity(
  items: Array<Record<string, unknown>>,
  idx: number,
  quantity: number
): void {
  const raw = items[idx];
  if (quantity <= 1) {
    items.splice(idx, 1);
    return;
  }
  items[idx] = { ...raw, quantity: quantity - 1 };
}

async function applyItemUsed(
  p: z.infer<typeof ItemUsedSchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  const { rows: [ch] } = await query<{
    name: string;
    hpCurrent: number | null;
    hpMax: number | null;
    inventory: unknown;
  }>(
    `SELECT name, hp_current AS "hpCurrent", hp_max AS "hpMax", inventory
       FROM characters WHERE id = $1 AND campaign_id = $2`,
    [p.characterId, ctx.campaignId]
  );
  if (!ch) throw new AppError(404, 'Character not found');

  const items: Array<Record<string, unknown>> = Array.isArray(ch.inventory)
    ? (ch.inventory as Array<Record<string, unknown>>)
    : [];
  const idx = items.findIndex((it) => it.itemId === p.itemId);
  if (idx === -1) throw new AppError(404, 'Item not found');

  const raw = items[idx];
  const name = String(raw.name ?? 'Item');
  const slug = String(raw.slug ?? '');
  const quantity = typeof raw.quantity === 'number' ? raw.quantity : 1;
  const consumable = Boolean(raw.consumable);
  const charges = raw.charges as { current?: number; max?: number } | undefined;

  const healing = healingFromConsumableName(name, slug);
  let summary = '';
  let extra: Record<string, unknown> = { itemId: p.itemId, name };
  let consumed = false;
  let inventoryDirty = false;

  if (healing) {
    const hpMax = ch.hpMax ?? 0;
    const before = ch.hpCurrent ?? 0;
    const after = Math.min(hpMax, before + healing.amount);
    const gained = after - before;
    await query(
      `UPDATE characters SET hp_current = $1, updated_at = NOW() WHERE id = $2`,
      [after, p.characterId]
    );
    if (consumable || looksLikePotion(name, slug)) {
      applyConsumeQuantity(items, idx, quantity);
      consumed = true;
      inventoryDirty = true;
    }
    summary =
      gained > 0
        ? `${ch.name} drank ${name} and recovered ${gained} HP (${healing.diceLabel}).`
        : `${ch.name} drank ${name} but was already at full health.`;
    extra = {
      ...extra,
      healingDice: healing.diceLabel,
      healingRolled: healing.amount,
      hpBefore: before,
      hpAfter: after,
      consumed,
    };
  } else if (charges && typeof charges.current === 'number' && charges.current > 0) {
    const next = { ...charges, current: charges.current - 1 };
    items[idx] = { ...raw, charges: next };
    summary = `${ch.name} used ${name} (${next.current}/${charges.max ?? '?'} charges).`;
    extra = { ...extra, chargesAfter: next.current };
    inventoryDirty = true;
  } else if (consumable && quantity > 0) {
    applyConsumeQuantity(items, idx, quantity);
    consumed = true;
    summary = `${ch.name} used ${name}.`;
    extra = { ...extra, consumed };
    inventoryDirty = true;
  } else {
    throw new AppError(
      400,
      'This item cannot be used automatically. Ask the DM to resolve it in play.'
    );
  }

  if (inventoryDirty) {
    await query(
      `UPDATE characters SET inventory = $1::jsonb, updated_at = NOW() WHERE id = $2`,
      [JSON.stringify(items), p.characterId]
    );
  }

  const sessionId = await resolveSessionId(ctx.campaignId, ctx);
  const category = await categoryForCurrentMode(ctx.campaignId);
  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId,
    sceneId: ctx.sceneId,
    category,
    eventType: 'item_used',
    actor: { userId: ctx.actorUserId, characterId: p.characterId },
    visibility: 'public',
    originatedVia: ctx.originatedVia ?? 'player_action',
    summary,
    data: extra,
    refs: [
      { entityType: 'character', entityId: p.characterId, label: ch.name },
      { entityType: 'item', entityId: p.itemId, label: name },
    ],
  });

  void publish(ctx.campaignId, 'character.resources_updated', {
    campaignId: ctx.campaignId,
    characterId: p.characterId,
  }).catch(() => {});

  return { event, resultId: p.itemId };
}

// ---------------------------------------------------------------------------
// bulkApply (DM AI Narrate "Apply All")
// ---------------------------------------------------------------------------

export interface BulkApplyOutcome {
  proposalId: string;
  status: 'applied' | 'failed' | 'dismissed';
  eventId?: string;
  error?: string;
}

export interface CharacterConditionRow {
  id: string;
  characterId: string;
  condition: string;
  source: string | null;
  notes: string | null;
  expiresAt: string | null;
  appliedAt: string;
  appliedByUserId: string | null;
  appliedViaEventId: string | null;
}

export async function getCharacterConditions(
  characterId: string,
  campaignId?: string
): Promise<CharacterConditionRow[]> {
  const params: unknown[] = [characterId];
  const campaignClause = campaignId ? 'AND c.campaign_id = $2' : '';
  if (campaignId) params.push(campaignId);

  const { rows } = await query<CharacterConditionRow>(
    `SELECT cc.id,
            cc.character_id AS "characterId",
            cc.condition,
            cc.source,
            cc.notes,
            cc.expires_at AS "expiresAt",
            cc.applied_at AS "appliedAt",
            cc.applied_by_user_id AS "appliedByUserId",
            cc.applied_via_event_id AS "appliedViaEventId"
       FROM character_conditions cc
       JOIN characters c ON c.id = cc.character_id
      WHERE cc.character_id = $1
        ${campaignClause}
      ORDER BY cc.applied_at DESC`,
    params
  );
  return rows;
}

/**
 * Apply every pending/edited proposal on a draft sequentially. Per-proposal
 * failures are captured on `dm_draft_proposals.status='failed'` with `error`
 * but never abort the rest of the batch. The draft is marked `applied` only
 * if at least one proposal landed.
 */
export async function bulkApply(
  draftId: string,
  ctx: WorldActionContext
): Promise<BulkApplyOutcome[]> {
  const { rows: proposals } = await query<{
    id: string;
    kind: string;
    payload: unknown;
    status: string;
  }>(
    `SELECT id, kind, payload, status
       FROM dm_draft_proposals
      WHERE draft_id = $1
        AND status IN ('pending', 'edited')
      ORDER BY CASE WHEN kind = 'award_currency' THEN 0 ELSE 1 END,
               order_index ASC,
               created_at ASC`,
    [draftId]
  );

  const outcomes: BulkApplyOutcome[] = [];
  for (const proposal of proposals) {
    let parsed: WorldAction;
    try {
      parsed = WorldActionSchema.parse({ kind: proposal.kind, payload: proposal.payload });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'invalid payload';
      await query(
        `UPDATE dm_draft_proposals SET status = 'failed', error = $1 WHERE id = $2`,
        [message, proposal.id]
      );
      outcomes.push({ proposalId: proposal.id, status: 'failed', error: message });
      continue;
    }

    try {
      const { event } = await applyAction(parsed, {
        ...ctx,
        originatedVia: ctx.originatedVia ?? 'dm_ai_narrate',
      });
      await query(
        `UPDATE dm_draft_proposals SET status = 'applied', error = NULL WHERE id = $1`,
        [proposal.id]
      );
      outcomes.push({ proposalId: proposal.id, status: 'applied', eventId: event.eventId });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await query(
        `UPDATE dm_draft_proposals SET status = 'failed', error = $1 WHERE id = $2`,
        [message, proposal.id]
      );
      outcomes.push({ proposalId: proposal.id, status: 'failed', error: message });
    }
  }

  if (outcomes.some((o) => o.status === 'applied')) {
    await query(
      `UPDATE dm_narration_drafts SET status = 'applied', applied_at = NOW() WHERE id = $1`,
      [draftId]
    );
  }
  return outcomes;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function truncateOneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

// ---------------------------------------------------------------------------
// transfer_currency — move currency between two characters
// ---------------------------------------------------------------------------

async function applyTransferCurrencyBetweenChars(
  p: z.infer<typeof TransferCurrencyBetweenCharsSchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  const denoms = ['cp', 'sp', 'ep', 'gp', 'pp'] as const;
  const amounts: Record<(typeof denoms)[number], number> = { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 };
  for (const d of denoms) amounts[d] = p[d] ?? 0;
  const totalAbs = denoms.reduce((s, d) => s + amounts[d], 0);
  if (totalAbs === 0) throw new AppError(400, 'No currency amount specified');

  const [srcRes, tgtRes] = await Promise.all([
    resolveCharacterByName(ctx.campaignId, p.sourceCharacterName),
    resolveCharacterByName(ctx.campaignId, p.targetCharacterName),
  ]);

  if (!srcRes || 'candidates' in srcRes) {
    throw new AppError(400, `Could not uniquely identify source character "${p.sourceCharacterName}"`);
  }
  if (!tgtRes || 'candidates' in tgtRes) {
    throw new AppError(400, `Could not uniquely identify target character "${p.targetCharacterName}"`);
  }

  const [{ rows: [src] }, { rows: [tgt] }] = await Promise.all([
    query<{ name: string; currency: Record<string, number> | null }>(
      `SELECT name, currency FROM characters WHERE id = $1 AND campaign_id = $2`,
      [srcRes.id, ctx.campaignId]
    ),
    query<{ name: string; currency: Record<string, number> | null }>(
      `SELECT name, currency FROM characters WHERE id = $1 AND campaign_id = $2`,
      [tgtRes.id, ctx.campaignId]
    ),
  ]);
  if (!src) throw new AppError(404, `Character "${p.sourceCharacterName}" not found`);
  if (!tgt) throw new AppError(404, `Character "${p.targetCharacterName}" not found`);

  const srcCurrent = src.currency ?? { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 };
  const negativeDeltas = Object.fromEntries(denoms.map((d) => [d, -amounts[d]])) as Record<(typeof denoms)[number], number>;
  assertCurrencySolvent(srcCurrent, negativeDeltas, src.name);

  const srcUpdated = { ...srcCurrent };
  const tgtCurrent = tgt.currency ?? { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 };
  const tgtUpdated = { ...tgtCurrent };
  for (const d of denoms) {
    srcUpdated[d] = (srcCurrent[d] ?? 0) - amounts[d];
    tgtUpdated[d] = (tgtCurrent[d] ?? 0) + amounts[d];
  }

  await Promise.all([
    query(
      `UPDATE characters SET currency = $1::jsonb, updated_at = NOW() WHERE id = $2`,
      [JSON.stringify(srcUpdated), srcRes.id]
    ),
    query(
      `UPDATE characters SET currency = $1::jsonb, updated_at = NOW() WHERE id = $2`,
      [JSON.stringify(tgtUpdated), tgtRes.id]
    ),
  ]);

  const parts = denoms.filter((d) => amounts[d] > 0).map((d) => `${amounts[d]} ${d}`);
  const reason = p.reason ? ` (${p.reason})` : '';
  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId: ctx.sessionId,
    sceneId: ctx.sceneId,
    category: await categoryForCurrentMode(ctx.campaignId),
    eventType: 'currency_awarded',
    actor: { userId: ctx.actorUserId, characterId: srcRes.id },
    visibility: 'public',
    originatedVia: ctx.originatedVia,
    summary: `${src.name} gave ${parts.join(', ')} to ${tgt.name}${reason}.`,
    data: { sourceCharacterId: srcRes.id, targetCharacterId: tgtRes.id, amounts, reason: p.reason ?? null },
    refs: [
      { entityType: 'character', entityId: srcRes.id, label: src.name },
      { entityType: 'character', entityId: tgtRes.id, label: tgt.name },
    ],
  });
  return { event };
}

// ---------------------------------------------------------------------------
// transfer_item — move an item from one character's inventory to another
// ---------------------------------------------------------------------------

async function applyTransferItemBetweenChars(
  p: z.infer<typeof TransferItemBetweenCharsSchema>,
  ctx: WorldActionContext
): Promise<ApplyActionResult> {
  const [srcRes, tgtRes] = await Promise.all([
    resolveCharacterByName(ctx.campaignId, p.sourceCharacterName),
    resolveCharacterByName(ctx.campaignId, p.targetCharacterName),
  ]);

  if (!srcRes || 'candidates' in srcRes) {
    throw new AppError(400, `Could not uniquely identify source character "${p.sourceCharacterName}"`);
  }
  if (!tgtRes || 'candidates' in tgtRes) {
    throw new AppError(400, `Could not uniquely identify target character "${p.targetCharacterName}"`);
  }

  const [{ rows: [src] }, { rows: [tgt] }] = await Promise.all([
    query<{ name: string; inventory: unknown }>(
      `SELECT name, inventory FROM characters WHERE id = $1 AND campaign_id = $2`,
      [srcRes.id, ctx.campaignId]
    ),
    query<{ name: string; inventory: unknown }>(
      `SELECT name, inventory FROM characters WHERE id = $1 AND campaign_id = $2`,
      [tgtRes.id, ctx.campaignId]
    ),
  ]);
  if (!src) throw new AppError(404, `Character "${p.sourceCharacterName}" not found`);
  if (!tgt) throw new AppError(404, `Character "${p.targetCharacterName}" not found`);

  const srcItems: Array<Record<string, unknown>> = Array.isArray(src.inventory)
    ? [...src.inventory as Array<Record<string, unknown>>]
    : [];

  const nameLower = p.itemName.toLowerCase();
  const srcIdx = srcItems.findIndex(
    (it) => typeof it.name === 'string' && it.name.toLowerCase().includes(nameLower)
  );
  if (srcIdx < 0) {
    throw new AppError(
      400,
      `"${src.name}" does not have "${p.itemName}" in their inventory.`
    );
  }

  const srcItem = srcItems[srcIdx];
  const currentQty = typeof srcItem.quantity === 'number' ? srcItem.quantity : 1;
  if (p.quantity > currentQty) {
    throw new AppError(
      400,
      `"${src.name}" only has ${currentQty}× ${srcItem.name} — cannot transfer ${p.quantity}.`
    );
  }

  // Remove/decrement from source
  if (currentQty - p.quantity <= 0) {
    srcItems.splice(srcIdx, 1);
  } else {
    srcItems[srcIdx] = { ...srcItem, quantity: currentQty - p.quantity };
  }

  // Add/increment on target
  const tgtItems: Array<Record<string, unknown>> = Array.isArray(tgt.inventory)
    ? [...tgt.inventory as Array<Record<string, unknown>>]
    : [];
  const tgtIdx = tgtItems.findIndex(
    (it) => typeof it.name === 'string' && it.name.toLowerCase() === (srcItem.name as string).toLowerCase()
  );
  if (tgtIdx >= 0) {
    const tgtQty = typeof tgtItems[tgtIdx].quantity === 'number' ? tgtItems[tgtIdx].quantity as number : 1;
    tgtItems[tgtIdx] = { ...tgtItems[tgtIdx], quantity: tgtQty + p.quantity };
  } else {
    tgtItems.push({ ...srcItem, itemId: crypto.randomUUID(), quantity: p.quantity });
  }

  await Promise.all([
    query(
      `UPDATE characters SET inventory = $1::jsonb, updated_at = NOW() WHERE id = $2`,
      [JSON.stringify(srcItems), srcRes.id]
    ),
    query(
      `UPDATE characters SET inventory = $1::jsonb, updated_at = NOW() WHERE id = $2`,
      [JSON.stringify(tgtItems), tgtRes.id]
    ),
  ]);

  const resolvedName = typeof srcItem.name === 'string' ? srcItem.name : p.itemName;
  const reason = p.reason ? ` (${p.reason})` : '';
  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId: ctx.sessionId,
    sceneId: ctx.sceneId,
    category: await categoryForCurrentMode(ctx.campaignId),
    eventType: 'item_awarded',
    actor: { userId: ctx.actorUserId, characterId: srcRes.id },
    visibility: 'public',
    originatedVia: ctx.originatedVia,
    summary: `${src.name} gave ${p.quantity > 1 ? `${p.quantity}× ` : ''}${resolvedName} to ${tgt.name}${reason}.`,
    data: {
      sourceCharacterId: srcRes.id,
      targetCharacterId: tgtRes.id,
      itemName: resolvedName,
      quantity: p.quantity,
      reason: p.reason ?? null,
    },
    refs: [
      { entityType: 'character', entityId: srcRes.id, label: src.name },
      { entityType: 'character', entityId: tgtRes.id, label: tgt.name },
      { entityType: 'item', entityId: null, label: resolvedName },
    ],
  });
  return { event };
}

// ---------------------------------------------------------------------------
// 21. activate_class_feature
// ---------------------------------------------------------------------------

type ActivateClassFeaturePayload = z.infer<typeof ActivateClassFeaturePayloadSchema>;

async function applyActivateClassFeatureWorld(
  p: ActivateClassFeaturePayload,
  ctx: WorldActionContext,
): Promise<ApplyActionResult> {
  // Load the character
  const { rows: [ch] } = await query<{ name: string; features: unknown; level: number }>(
    `SELECT name, features, level FROM characters WHERE id = $1 AND campaign_id = $2`,
    [p.characterId, ctx.campaignId],
  );
  if (!ch) throw new AppError(404, `Character not found: ${p.characterId}`);

  const features: Array<Record<string, unknown>> = Array.isArray(ch.features) ? ch.features as Array<Record<string, unknown>> : [];
  const normalised = p.featureSlug.trim().toLowerCase().replace(/^class-[a-z]+-/, '');
  const idx = features.findIndex((f) => {
    const storedSlug = ((f.slug ?? '') as string).toLowerCase().replace(/^class-[a-z]+-/, '');
    const storedName = ((f.name ?? f.featureName ?? '') as string).toLowerCase();
    return storedSlug === normalised || storedName === p.featureName.toLowerCase();
  });

  if (idx === -1) throw new AppError(404, `Feature "${p.featureName}" not found on ${ch.name}`);
  const feature = features[idx];
  const remaining = (feature.usesRemaining as number | null) ?? 0;
  if (remaining <= 0) throw new AppError(409, `No uses remaining for ${p.featureName} on ${ch.name}`);

  const newRemaining = remaining - 1;
  features[idx] = { ...feature, usesRemaining: newRemaining };
  await query(
    `UPDATE characters SET features = $1::jsonb, updated_at = NOW() WHERE id = $2`,
    [JSON.stringify(features), p.characterId],
  );

  // If the character has an active encounter combatant, create the active-feature row
  const fx = resolveFeature(p.featureSlug);
  if (fx?.activationType === 'sustained') {
    const { rows: [combatant] } = await query<{ combatantId: string; currentRound: number }>(
      `SELECT ec.id AS "combatantId", e.current_round AS "currentRound"
         FROM encounter_combatants ec
         JOIN encounters e ON e.id = ec.encounter_id
        WHERE ec.character_id = $1
          AND e.campaign_id = $2
          AND e.status = 'active'
          AND ec.is_defeated = FALSE
        LIMIT 1`,
      [p.characterId, ctx.campaignId],
    );
    if (combatant) {
      const expiresAtRound = fx.durationRounds != null
        ? combatant.currentRound + fx.durationRounds
        : null;
      const metadata: Record<string, unknown> = {};
      if (p.markedTargetId) metadata.markedTargetId = p.markedTargetId;
      const { rows: [enc] } = await query<{ encounterId: string }>(
        `SELECT ec.encounter_id AS "encounterId"
           FROM encounter_combatants ec
          WHERE ec.id = $1`,
        [combatant.combatantId],
      );
      if (enc) {
        await query(
          `UPDATE combatant_active_features SET is_active = FALSE
            WHERE combatant_id = $1 AND encounter_id = $2 AND feature_slug = $3 AND is_active = TRUE`,
          [combatant.combatantId, enc.encounterId, normalised],
        );
        await query(
          `INSERT INTO combatant_active_features
             (encounter_id, combatant_id, character_id, feature_slug, feature_name,
              activated_at_round, expires_at_round, metadata)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [enc.encounterId, combatant.combatantId, p.characterId, normalised, fx.name,
           combatant.currentRound, expiresAtRound, JSON.stringify(metadata)],
        );
        if (fx.breaksConcentration) {
          await query(
            `UPDATE concentration_tracking SET is_active = FALSE
              WHERE combatant_id = $1 AND encounter_id = $2 AND is_active = TRUE`,
            [combatant.combatantId, enc.encounterId],
          );
        }
      }
    }
  }

  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId: ctx.sessionId,
    sceneId: ctx.sceneId,
    category: await categoryForCurrentMode(ctx.campaignId),
    eventType: 'feature_activated',
    actor: { userId: ctx.actorUserId, characterId: p.characterId },
    visibility: 'public',
    originatedVia: ctx.originatedVia,
    summary: `${ch.name} used ${p.featureName}. Uses remaining: ${newRemaining}.`,
    data: { characterId: p.characterId, featureSlug: p.featureSlug, featureName: p.featureName },
    refs: [{ entityType: 'character', entityId: p.characterId, label: ch.name }],
  });
  return { event };
}

// ---------------------------------------------------------------------------
// 22. deactivate_class_feature
// ---------------------------------------------------------------------------

type DeactivateClassFeaturePayload = z.infer<typeof DeactivateClassFeaturePayloadSchema>;

async function applyDeactivateClassFeatureWorld(
  p: DeactivateClassFeaturePayload,
  ctx: WorldActionContext,
): Promise<ApplyActionResult> {
  const { rows: [ch] } = await query<{ name: string }>(
    `SELECT name FROM characters WHERE id = $1 AND campaign_id = $2`,
    [p.characterId, ctx.campaignId],
  );
  if (!ch) throw new AppError(404, `Character not found: ${p.characterId}`);

  const normalised = p.featureSlug.trim().toLowerCase().replace(/^class-[a-z]+-/, '');
  await query(
    `UPDATE combatant_active_features SET is_active = FALSE
       FROM encounter_combatants ec
       JOIN encounters e ON e.id = encounter_id
      WHERE combatant_active_features.combatant_id = ec.id
        AND ec.character_id = $1
        AND e.campaign_id = $2
        AND combatant_active_features.feature_slug = $3
        AND combatant_active_features.is_active = TRUE`,
    [p.characterId, ctx.campaignId, normalised],
  );

  const fx = resolveFeature(p.featureSlug);
  const featureName = fx?.name ?? p.featureSlug;

  const event = await emitTimelineEvent({
    campaignId: ctx.campaignId,
    sessionId: ctx.sessionId,
    sceneId: ctx.sceneId,
    category: await categoryForCurrentMode(ctx.campaignId),
    eventType: 'feature_deactivated',
    actor: { userId: ctx.actorUserId, characterId: p.characterId },
    visibility: 'public',
    originatedVia: ctx.originatedVia,
    summary: `${ch.name}'s ${featureName} ended.`,
    data: { characterId: p.characterId, featureSlug: normalised },
    refs: [{ entityType: 'character', entityId: p.characterId, label: ch.name }],
  });
  return { event };
}
