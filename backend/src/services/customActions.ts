import { z } from 'zod';
import type { PoolClient } from 'pg';
import { query } from '../db/client';

// DM-authored custom actions on a character profile (bonus actions by
// default). An action is a spell cast when `spellName` is set; `effect`
// decides how it resolves at the table.

const diceExpr = z
  .string()
  .trim()
  .max(50)
  .regex(/^[0-9dD+\-\s]*$/, 'Use dice notation like 1d6+3')
  .transform((v) => v.replace(/\s+/g, '').toLowerCase());

export const CustomActionSchema = z.object({
  name:         z.string().trim().min(1).max(100),
  description:  z.string().trim().max(2000).nullable().optional(),
  actionSlot:   z.enum(['action', 'bonus_action']).default('bonus_action'),
  effect:       z.enum(['attack', 'save', 'heal', 'utility']),
  attackBonus:  z.number().int().min(-20).max(30).nullable().optional(),
  damage:       diceExpr.nullable().optional(),
  damageType:   z.string().trim().max(30).nullable().optional(),
  saveAbility:  z.enum(['str', 'dex', 'con', 'int', 'wis', 'cha']).nullable().optional(),
  saveDc:       z.number().int().min(1).max(40).nullable().optional(),
  halfOnSave:   z.boolean().default(true),
  healing:      diceExpr.nullable().optional(),
  selfOnly:     z.boolean().default(false),
  spellName:    z.string().trim().max(100).nullable().optional(),
  spellLevel:   z.number().int().min(0).max(9).nullable().optional(),
  concentration: z.boolean().default(false),
  usesMax:      z.number().int().min(1).max(99).nullable().optional(),
  usesRemaining: z.number().int().min(0).max(99).nullable().optional(),
  recharge:     z.enum(['short', 'long']).nullable().optional(),
  displayOrder: z.number().int().default(0),
}).superRefine((v, ctx) => {
  if (v.effect === 'save' && !v.saveAbility) {
    ctx.addIssue({ code: 'custom', path: ['saveAbility'], message: 'Choose the saving throw ability' });
  }
  if (v.effect === 'heal' && !v.healing) {
    ctx.addIssue({ code: 'custom', path: ['healing'], message: 'Enter the healing roll, e.g. 1d4+3' });
  }
});

export type CustomActionInput = z.infer<typeof CustomActionSchema>;

export interface CustomAction {
  id: string;
  characterId: string;
  name: string;
  description: string | null;
  actionSlot: 'action' | 'bonus_action';
  effect: 'attack' | 'save' | 'heal' | 'utility';
  attackBonus: number | null;
  damage: string | null;
  damageType: string | null;
  saveAbility: 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha' | null;
  saveDc: number | null;
  halfOnSave: boolean;
  healing: string | null;
  selfOnly: boolean;
  spellName: string | null;
  spellLevel: number | null;
  concentration: boolean;
  usesMax: number | null;
  usesRemaining: number | null;
  recharge: 'short' | 'long' | null;
  displayOrder: number;
}

export const CUSTOM_ACTION_COLUMNS = `
  id, character_id AS "characterId", name, description,
  action_slot AS "actionSlot", effect,
  attack_bonus AS "attackBonus", damage, damage_type AS "damageType",
  save_ability AS "saveAbility", save_dc AS "saveDc", half_on_save AS "halfOnSave",
  healing, self_only AS "selfOnly",
  spell_name AS "spellName", spell_level AS "spellLevel", concentration,
  uses_max AS "usesMax", uses_remaining AS "usesRemaining", recharge,
  display_order AS "displayOrder"`;

export async function listCustomActions(characterId: string, campaignId: string): Promise<CustomAction[]> {
  const { rows } = await query<CustomAction>(
    `SELECT ${CUSTOM_ACTION_COLUMNS}
       FROM character_custom_actions
      WHERE character_id = $1 AND campaign_id = $2
      ORDER BY display_order, created_at`,
    [characterId, campaignId],
  );
  return rows;
}

export async function loadCustomActionForUpdate(
  client: PoolClient,
  actionId: string,
  characterId: string,
): Promise<CustomAction | null> {
  const { rows: [row] } = await client.query<CustomAction>(
    `SELECT ${CUSTOM_ACTION_COLUMNS}
       FROM character_custom_actions
      WHERE id = $1 AND character_id = $2
      FOR UPDATE`,
    [actionId, characterId],
  );
  return row ?? null;
}

/**
 * Column values in insert/update order ($3..$21 after character & campaign).
 * Spell fields are cleared when no spell is named; limited-use fields when
 * uses are unlimited, so stale values never leak into combat.
 */
export function customActionValues(body: CustomActionInput, existingUsesRemaining?: number | null) {
  const spellName = body.spellName?.trim() || null;
  const usesMax = body.usesMax ?? null;
  let usesRemaining: number | null = null;
  if (usesMax !== null) {
    usesRemaining = body.usesRemaining ?? existingUsesRemaining ?? usesMax;
    usesRemaining = Math.min(usesRemaining, usesMax);
  }
  return [
    body.name,
    body.description?.trim() || null,
    body.actionSlot,
    body.effect,
    body.attackBonus ?? null,
    body.damage || null,
    body.damageType?.trim().toLowerCase() || null,
    body.saveAbility ?? null,
    body.saveDc ?? null,
    body.halfOnSave,
    body.healing || null,
    body.selfOnly,
    spellName,
    spellName ? (body.spellLevel ?? 0) : null,
    spellName ? body.concentration : false,
    usesMax,
    usesRemaining,
    usesMax !== null ? (body.recharge ?? null) : null,
    body.displayOrder,
  ];
}
