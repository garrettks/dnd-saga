import { query } from '../db/client';
import { createChatProvider } from './chat';
import type { ChatMessage } from './chat';
import { WORLD_BUILD_TOOLS, buildWorldBuildSystemPrompt } from './worldBuildTools';

export type WorldBuildEntityHint = 'location' | 'npc' | 'location_detail';

export interface WorldBuildChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface WorldBuildProposal {
  kind: 'location' | 'npc' | 'location_detail';
  payload: Record<string, unknown>;
}

export interface WorldBuildChatInput {
  campaignId: string;
  message: string;
  conversationHistory: WorldBuildChatTurn[];
  entityHint?: WorldBuildEntityHint;
}

export interface WorldBuildCallbacks {
  onStatus?: (message: string) => void;
  onChunk?: (text: string) => void;
  onProposal?: (proposal: WorldBuildProposal) => void;
}

interface LocationRow {
  id: string;
  name: string;
  parentName: string | null;
}

interface NpcRow {
  id: string;
  name: string;
}

interface CampaignRow {
  name: string;
  description: string | null;
}

async function buildWorldBuilderContext(campaignId: string) {
  const [campaignRes, locationsRes, npcsRes] = await Promise.all([
    query<CampaignRow>(
      `SELECT name, description FROM campaigns WHERE id = $1`,
      [campaignId]
    ),
    query<LocationRow>(
      `SELECT l.id, l.name,
              p.name AS "parentName"
         FROM locations l
         LEFT JOIN locations p ON p.id = l.parent_location_id
        WHERE l.campaign_id = $1
        ORDER BY l.name`,
      [campaignId]
    ),
    query<NpcRow>(
      `SELECT id, name FROM npcs WHERE campaign_id = $1 ORDER BY name`,
      [campaignId]
    ),
  ]);

  return {
    campaignName: campaignRes.rows[0]?.name ?? 'Unknown Campaign',
    campaignDescription: campaignRes.rows[0]?.description ?? null,
    locations: locationsRes.rows,
    npcs: npcsRes.rows,
  };
}

function hasEnoughDetail(
  kind: 'propose_location' | 'propose_npc' | 'propose_location_detail',
  args: Record<string, unknown>
): boolean {
  const name = typeof args.name === 'string' && args.name.trim().length > 0;
  if (!name) return false;

  if (kind === 'propose_location') {
    return Boolean(args.description || args.notes || args.dmNotes);
  }
  if (kind === 'propose_npc') {
    return Boolean(args.description || args.notes || args.dmNotes);
  }
  if (kind === 'propose_location_detail') {
    return typeof args.locationId === 'string' && args.locationId.trim().length > 0
      && Boolean(args.visibleSummary || args.hiddenDescription);
  }
  return false;
}

const TOOL_TO_KIND: Record<string, 'location' | 'npc' | 'location_detail'> = {
  propose_location: 'location',
  propose_npc: 'npc',
  propose_location_detail: 'location_detail',
};

export async function runWorldBuildChat(
  input: WorldBuildChatInput,
  callbacks: WorldBuildCallbacks
): Promise<{ assistantText: string; proposal: WorldBuildProposal | null }> {
  callbacks.onStatus?.('Building world context…');

  const ctx = await buildWorldBuilderContext(input.campaignId);
  const systemPrompt = buildWorldBuildSystemPrompt(ctx, input.entityHint);

  const messages: ChatMessage[] = [
    { role: 'system', content: systemPrompt },
    ...input.conversationHistory,
    { role: 'user', content: input.message },
  ];

  callbacks.onStatus?.('Thinking…');

  const provider = createChatProvider();
  const { toolCalls, assistantText } = await provider.extractWithTools(
    messages,
    WORLD_BUILD_TOOLS,
    { label: 'world-build', maxOutputTokens: 1024 }
  );

  let proposal: WorldBuildProposal | null = null;

  if (toolCalls.length > 0) {
    const call = toolCalls[0];
    const kind = TOOL_TO_KIND[call.name];
    if (kind && hasEnoughDetail(call.name as 'propose_location' | 'propose_npc' | 'propose_location_detail', call.arguments)) {
      proposal = { kind, payload: call.arguments };
      callbacks.onProposal?.(proposal);
    }
    // If not enough detail, we fall through with just assistantText
    // (the AI's text response should explain why it needs more info)
  }

  if (assistantText) {
    callbacks.onChunk?.(assistantText);
  }

  return { assistantText, proposal };
}
