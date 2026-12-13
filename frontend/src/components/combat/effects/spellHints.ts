import type { CharacterSpell, CustomActionEffect } from '@/lib/api';
import { DAMAGE_TYPES } from '@/components/combat/AttackResolutionFlow';

// Best-effort reads of an SRD/DDB spell description, used only to pre-fill
// the cast dialog. The player can always change the effect and numbers.

export function guessSpellEffect(spell: Pick<CharacterSpell, 'description'> | null | undefined): CustomActionEffect {
  const text = (spell?.description ?? '').toLowerCase();
  if (!text) return 'attack';
  if (/(ranged|melee) spell attack|make a spell attack/.test(text)) return 'attack';
  if (/regains? (a number of )?hit points|regain hit points/.test(text)) return 'heal';
  if (/saving throw/.test(text) && /damage/.test(text)) return 'save';
  return 'utility';
}

export function guessHalfOnSave(spell: Pick<CharacterSpell, 'description'> | null | undefined): boolean {
  const text = (spell?.description ?? '').toLowerCase();
  if (!text) return true;
  return /half as much damage/.test(text);
}

export function guessSpellDamage(
  spell: Pick<CharacterSpell, 'description'> | null | undefined,
): { dice: string | null; damageType: string | null } {
  const text = (spell?.description ?? '').toLowerCase();
  const typeAlternation = DAMAGE_TYPES.join('|');
  const withType = text.match(new RegExp(`(\\d+d\\d+(?:\\s*\\+\\s*\\d+)?)\\s+(${typeAlternation})\\s+damage`));
  if (withType) return { dice: withType[1].replace(/\s+/g, ''), damageType: withType[2] };
  const typeOnly = text.match(new RegExp(`(${typeAlternation}) damage`));
  const dice = text.match(/(\d+d\d+)/);
  return { dice: dice?.[1] ?? null, damageType: typeOnly?.[1] ?? null };
}

/** e.g. "1d4+3" for Healing Word with a +3 spellcasting modifier. */
export function guessSpellHealing(
  spell: Pick<CharacterSpell, 'description'> | null | undefined,
  spellMod: number,
): string | null {
  const text = (spell?.description ?? '').toLowerCase();
  const dice = text.match(/hit points equal to (\d+d\d+)/)?.[1] ?? text.match(/(\d+d\d+)/)?.[1];
  if (!dice) return null;
  const addsMod = /spellcasting ability modifier/.test(text);
  if (!addsMod || spellMod === 0) return dice;
  return `${dice}${spellMod > 0 ? '+' : ''}${spellMod}`;
}

export function castingTimeMatches(
  castingTime: string | null | undefined,
  slot: 'action' | 'bonus_action',
): boolean {
  const ct = (castingTime ?? '').toLowerCase();
  if (!ct) return slot === 'action';
  if (slot === 'bonus_action') return ct.includes('bonus action');
  return /\b1 action\b/.test(ct) || ct === 'action';
}
