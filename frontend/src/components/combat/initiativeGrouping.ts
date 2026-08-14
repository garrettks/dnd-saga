import type { EncounterCombatant } from '@/components/combat/CombatView';

/** Companion combatant (promoted party NPC). */
export function isCompanionCombatant(c: EncounterCombatant): boolean {
  return c.type === 'player_character' && c.characterKind === 'companion';
}

/**
 * Combatants whose controller rolls initiative on their own client:
 * PCs, plus companions assigned to a player (userId !== dmUserId).
 * When dmUserId is omitted, any companion with a userId is treated as player-rolled.
 */
export function isPlayerRolledInitiative(
  c: EncounterCombatant,
  dmUserId?: string | null
): boolean {
  if (c.isDefeated || c.type !== 'player_character') return false;
  if (!isCompanionCombatant(c)) return true;
  if (!c.userId) return false;
  if (dmUserId) return c.userId !== dmUserId;
  return true;
}

/**
 * Enemies, NPCs, and unassigned companions (controller is the DM) —
 * entered via the DM manual initiative UI.
 */
export function isManualInitiativeCombatant(
  c: EncounterCombatant,
  dmUserId?: string | null
): boolean {
  if (c.isDefeated) return false;
  if (c.type === 'enemy' || c.type === 'npc') return true;
  if (!isCompanionCombatant(c)) return false;
  if (!c.userId) return true;
  if (dmUserId) return c.userId === dmUserId;
  return false;
}

export function initiativeTypeLabel(c: EncounterCombatant): string {
  if (isCompanionCombatant(c)) return 'Companion';
  if (c.type === 'npc') return 'NPC';
  if (c.type === 'enemy') return 'Enemy';
  return 'Player';
}
