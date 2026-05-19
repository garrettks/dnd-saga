import { query } from '../db/client';
import { applyAction, WorldActionSchema, type WorldActionContext } from './worldActions';

export type D20Mode = 'none' | 'advantage' | 'disadvantage';

export interface InspirationD20Resolution {
  d20: number;
  baseD20: number;
  inspirationUsed: boolean;
  inspirationD20: number | null;
}

function rollD20(): number {
  return 1 + Math.floor(Math.random() * 20);
}

export function resolveD20Mode(primary: number, secondary: number | null | undefined, mode: D20Mode): number {
  if (mode === 'none' || secondary == null) return primary;
  return mode === 'advantage'
    ? Math.max(primary, secondary)
    : Math.min(primary, secondary);
}

export async function resolveD20WithInspiration(args: {
  campaignId: string;
  characterId?: string | null;
  primaryD20: number;
  secondaryD20?: number | null;
  mode?: D20Mode;
  reason: string;
  actionContext: WorldActionContext;
}): Promise<InspirationD20Resolution> {
  const baseD20 = resolveD20Mode(args.primaryD20, args.secondaryD20, args.mode ?? 'none');
  if (!args.characterId) {
    return { d20: baseD20, baseD20, inspirationUsed: false, inspirationD20: null };
  }

  const { rows: [character] } = await query<{ inspiration: boolean }>(
    `SELECT inspiration FROM characters WHERE id = $1 AND campaign_id = $2`,
    [args.characterId, args.campaignId]
  );
  if (!character?.inspiration) {
    return { d20: baseD20, baseD20, inspirationUsed: false, inspirationD20: null };
  }

  const inspirationD20 = rollD20();
  const action = WorldActionSchema.parse({
    kind: 'spend_inspiration',
    payload: { characterId: args.characterId, reason: args.reason },
  });
  await applyAction(action, args.actionContext);

  return {
    d20: Math.max(baseD20, inspirationD20),
    baseD20,
    inspirationUsed: true,
    inspirationD20,
  };
}
