import { query } from '../db/client';
import { AppError } from '../middleware/error';

export interface CharacterAccessRow {
  characterId: string;
  campaignId: string;
  ownerUserId: string;
  kind: 'pc' | 'companion';
  assignedUserId: string | null;
}

export async function getCharacterAccess(
  campaignId: string,
  characterId: string,
): Promise<CharacterAccessRow> {
  const { rows: [character] } = await query<CharacterAccessRow>(
    `SELECT id AS "characterId",
            campaign_id AS "campaignId",
            owner_user_id AS "ownerUserId",
            COALESCE(kind, 'pc') AS kind,
            assigned_user_id AS "assignedUserId"
       FROM characters
      WHERE id = $1 AND campaign_id = $2`,
    [characterId, campaignId]
  );
  if (!character) throw new AppError(404, 'Character not found');
  return character;
}

export function canEditCharacter(
  character: Pick<CharacterAccessRow, 'ownerUserId' | 'kind' | 'assignedUserId'>,
  userId: string,
  role: string,
): boolean {
  return (
    role === 'dm' ||
    character.ownerUserId === userId ||
    (character.kind === 'companion' && character.assignedUserId === userId)
  );
}

export async function assertCanEditCharacter(
  campaignId: string,
  characterId: string,
  userId: string,
  role: string,
): Promise<CharacterAccessRow> {
  const character = await getCharacterAccess(campaignId, characterId);
  if (!canEditCharacter(character, userId, role)) {
    throw new AppError(403, 'Not your character');
  }
  return character;
}

export function canViewFullCharacter(
  character: Pick<CharacterAccessRow, 'ownerUserId' | 'kind' | 'assignedUserId'>,
  userId: string,
  role: string,
): boolean {
  return canEditCharacter(character, userId, role);
}
