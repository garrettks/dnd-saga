import type { CharacterDetail } from './api';

export function characterHasSpellcasting(
  character: Pick<CharacterDetail, 'spellcasting' | 'spells' | 'spellSlotsMax'> | undefined,
): boolean {
  if (!character) return false;
  if ((character.spellcasting?.length ?? 0) > 0) return true;
  if ((character.spells?.length ?? 0) > 0) return true;
  const slots = character.spellSlotsMax ?? {};
  for (const count of Object.values(slots)) {
    if ((count ?? 0) > 0) return true;
  }
  return false;
}
