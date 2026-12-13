import type { EncounterCombatant } from '@/components/combat/CombatantCard';

const isPartyMember = (c: EncounterCombatant) =>
  c.type === 'player_character' || c.type === 'player';

/** Who a party member can attack or hit with a save effect. */
export function offensiveTargets(
  combatants: EncounterCombatant[],
  actor: EncounterCombatant,
): EncounterCombatant[] {
  const actorIsParty = isPartyMember(actor);
  return combatants.filter(
    (c) =>
      c.combatantId !== actor.combatantId &&
      !c.isDefeated &&
      !(actorIsParty && isPartyMember(c))
  );
}

/** Who can be healed: the actor's side, including the actor and downed allies. */
export function allyTargets(
  combatants: EncounterCombatant[],
  actor: EncounterCombatant,
): EncounterCombatant[] {
  const actorIsEnemy = actor.type === 'enemy';
  return combatants.filter(
    (c) => !c.isDefeated && (actorIsEnemy ? c.type === 'enemy' : c.type !== 'enemy')
  );
}
