import type { ToolDefinition } from './chat';

export type { ToolDefinition };

// Tool schemas for DM narrate extraction. Each name maps 1-to-1 to a
// WorldActionSchema kind so tool call arguments can be passed directly as
// the action payload with no translation layer.
export const NARRATE_TOOLS: ToolDefinition[] = [
  {
    name: 'log_event',
    description: 'Record a chronicle entry. Always call this once to capture the scene in the timeline.',
    parameters: {
      type: 'object',
      properties: {
        category: { type: 'string', enum: ['combat', 'adventuring', 'interaction'] },
        summary: { type: 'string', description: 'One concise sentence describing what happened.' },
        visibility: { type: 'string', enum: ['public', 'dm_only'] },
        refs: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              entityType: { type: 'string', enum: ['npc', 'character', 'location', 'faction', 'quest', 'item'] },
              entityId: { type: 'string' },
              label: { type: 'string' },
            },
            required: ['entityType', 'label'],
          },
        },
      },
      required: ['category', 'summary'],
    },
  },
  {
    name: 'award_item',
    description: 'Grant an item to a character FOR FREE — loot, gifts, quest rewards, found items. Do NOT use when the character is paying for it; use purchase_item instead.',
    parameters: {
      type: 'object',
      properties: {
        characterId: { type: 'string', description: 'Character UUID from CAMPAIGN CONTEXT' },
        name: { type: 'string', description: 'SRD item name' },
        quantity: { type: 'integer', minimum: 1 },
        allowUnmatched: { type: 'boolean', description: 'Set true for homebrew items not in the SRD' },
      },
      required: ['characterId', 'name'],
    },
  },
  {
    name: 'purchase_item',
    description: 'A character buys an item — grants the item AND deducts currency in one step. Use whenever money changes hands (shops, crafting costs, bribes for goods). Cost fields are positive amounts the character pays.',
    parameters: {
      type: 'object',
      properties: {
        characterId: { type: 'string', description: 'Character UUID from CAMPAIGN CONTEXT' },
        name: { type: 'string', description: 'SRD item name' },
        quantity: { type: 'integer', minimum: 1 },
        allowUnmatched: { type: 'boolean', description: 'Set true for homebrew items not in the SRD' },
        gp: { type: 'integer', minimum: 0, description: 'Gold pieces paid' },
        sp: { type: 'integer', minimum: 0, description: 'Silver pieces paid' },
        cp: { type: 'integer', minimum: 0, description: 'Copper pieces paid' },
        pp: { type: 'integer', minimum: 0, description: 'Platinum pieces paid' },
        ep: { type: 'integer', minimum: 0, description: 'Electrum pieces paid' },
      },
      required: ['characterId', 'name'],
    },
  },
  {
    name: 'award_currency',
    description: 'Award or deduct currency. Negative values deduct. Per-denomination only — no cross-conversion.',
    parameters: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['party', 'character'] },
        characterId: { type: 'string', description: 'Required when scope is "character"' },
        gp: { type: 'integer' },
        sp: { type: 'integer' },
        cp: { type: 'integer' },
        pp: { type: 'integer' },
        ep: { type: 'integer' },
        reason: { type: 'string' },
      },
      required: ['scope'],
    },
  },
  {
    name: 'transfer_currency',
    description: 'Transfer currency from one character to another. Use the characters\' display names as they appear in the narrative — do NOT use UUIDs.',
    parameters: {
      type: 'object',
      properties: {
        sourceCharacterName: { type: 'string', description: 'Display name of the character giving currency' },
        targetCharacterName: { type: 'string', description: 'Display name of the character receiving currency' },
        gp: { type: 'integer', minimum: 0 },
        sp: { type: 'integer', minimum: 0 },
        cp: { type: 'integer', minimum: 0 },
        pp: { type: 'integer', minimum: 0 },
        ep: { type: 'integer', minimum: 0 },
        reason: { type: 'string' },
      },
      required: ['sourceCharacterName', 'targetCharacterName'],
    },
  },
  {
    name: 'transfer_item',
    description: 'Transfer an item from one character\'s inventory to another. Use display names, not UUIDs.',
    parameters: {
      type: 'object',
      properties: {
        sourceCharacterName: { type: 'string', description: 'Display name of the character giving the item' },
        targetCharacterName: { type: 'string', description: 'Display name of the character receiving the item' },
        itemName: { type: 'string', description: 'Name of the item being transferred' },
        quantity: { type: 'integer', minimum: 1, default: 1 },
        reason: { type: 'string' },
      },
      required: ['sourceCharacterName', 'targetCharacterName', 'itemName'],
    },
  },
  {
    name: 'set_npc_disposition',
    description: 'Change an NPC\'s attitude. Only call when attitude explicitly changed.',
    parameters: {
      type: 'object',
      properties: {
        npcId: { type: 'string', description: 'NPC UUID from CAMPAIGN CONTEXT' },
        disposition: { type: 'string', enum: ['hostile', 'unfriendly', 'indifferent', 'friendly', 'helpful'] },
        characterId: { type: 'string', description: 'Omit to apply to the whole party' },
      },
      required: ['npcId', 'disposition'],
    },
  },
  {
    name: 'update_npc_notes',
    description: 'Append player-visible notes to an NPC.',
    parameters: {
      type: 'object',
      properties: {
        npcId: { type: 'string' },
        appendNotes: { type: 'string' },
      },
      required: ['npcId', 'appendNotes'],
    },
  },
  {
    name: 'update_npc_dm_notes',
    description: 'Append DM-only notes to an NPC.',
    parameters: {
      type: 'object',
      properties: {
        npcId: { type: 'string' },
        appendDmNotes: { type: 'string' },
      },
      required: ['npcId', 'appendDmNotes'],
    },
  },
  {
    name: 'create_npc',
    description: 'Introduce a brand-new NPC to the campaign.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        locationId: { type: 'string' },
        factionId: { type: 'string' },
        visibility: { type: 'string', enum: ['public', 'dm_only'] },
      },
      required: ['name'],
    },
  },
  {
    name: 'set_current_location',
    description: 'Move the party to a location.',
    parameters: {
      type: 'object',
      properties: {
        locationId: { type: 'string', description: 'Location UUID from CAMPAIGN CONTEXT' },
      },
      required: ['locationId'],
    },
  },
  {
    name: 'adjust_character_hp',
    description: 'Adjust a character\'s HP. Positive = healing, negative = damage.',
    parameters: {
      type: 'object',
      properties: {
        characterId: { type: 'string' },
        delta: { type: 'integer' },
        reason: { type: 'string' },
      },
      required: ['characterId', 'delta'],
    },
  },
  {
    name: 'apply_character_condition',
    description: 'Apply a condition to a player character (e.g. "poisoned", "blinded").',
    parameters: {
      type: 'object',
      properties: {
        characterId: { type: 'string' },
        condition: { type: 'string' },
        source: { type: 'string' },
        notes: { type: 'string' },
      },
      required: ['characterId', 'condition'],
    },
  },
  {
    name: 'remove_character_condition',
    description: 'Remove a condition from a player character.',
    parameters: {
      type: 'object',
      properties: {
        characterId: { type: 'string' },
        condition: { type: 'string' },
      },
      required: ['characterId', 'condition'],
    },
  },
  {
    name: 'update_quest_status',
    description: 'Introduce or update a quest.',
    parameters: {
      type: 'object',
      properties: {
        questId: { type: 'string', description: 'Quest UUID if it already exists' },
        name: { type: 'string', description: 'Quest title when creating a new quest' },
        status: { type: 'string', enum: ['introduced', 'active', 'completed', 'failed'] },
        description: { type: 'string' },
      },
      required: ['status'],
    },
  },
  {
    name: 'adjust_faction_standing',
    description: 'Change party standing with a faction. Positive = better relationship, negative = worse.',
    parameters: {
      type: 'object',
      properties: {
        factionId: { type: 'string' },
        delta: { type: 'integer', minimum: -200, maximum: 200 },
        reason: { type: 'string' },
      },
      required: ['factionId', 'delta'],
    },
  },
  {
    name: 'log_rest',
    description: 'Record a short or long rest.',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['short', 'long'] },
        summary: { type: 'string' },
      },
      required: ['kind'],
    },
  },
  {
    name: 'grant_inspiration',
    description: 'Grant inspiration to a character.',
    parameters: {
      type: 'object',
      properties: {
        characterId: { type: 'string' },
        reason: { type: 'string' },
      },
      required: ['characterId'],
    },
  },
  {
    name: 'activate_class_feature',
    description: 'Record that a character activates a limited-use class feature (Rage, Second Wind, Action Surge, Hunter\'s Mark, etc.). Decrements their use count.',
    parameters: {
      type: 'object',
      properties: {
        characterId:   { type: 'string', description: 'Character UUID from CAMPAIGN CONTEXT' },
        featureSlug:   { type: 'string', description: 'Lowercase hyphenated slug: rage, second-wind, action-surge, hunters-mark' },
        featureName:   { type: 'string', description: 'Human-readable name: Rage, Second Wind, Action Surge, Hunter\'s Mark' },
        markedTargetId: { type: 'string', description: 'For Hunter\'s Mark only: UUID of the marked combatant' },
      },
      required: ['characterId', 'featureSlug', 'featureName'],
    },
  },
  {
    name: 'deactivate_class_feature',
    description: 'Record that a sustained class feature ends (rage ends, Hunter\'s Mark drops, etc.).',
    parameters: {
      type: 'object',
      properties: {
        characterId: { type: 'string', description: 'Character UUID from CAMPAIGN CONTEXT' },
        featureSlug: { type: 'string', description: 'Lowercase hyphenated slug: rage, hunters-mark' },
      },
      required: ['characterId', 'featureSlug'],
    },
  },
];

export function buildNarrateSystemPrompt(contextText: string, itemHints?: string): string {
  return [
    'You are a D&D 5e game scribe. The DM described what happened at the table.',
    'Call the appropriate tools to record every mechanical effect. Rules:',
    '- Always call log_event once to add a chronicle entry.',
    '- Call multiple tools — one per distinct mechanical event.',
    '- Use UUIDs from CAMPAIGN CONTEXT — never invent them.',
    '- award_item: FREE grants only (loot, gifts, found items). Never use if money is paid.',
    '- purchase_item: character BUYS an item. Pass item name + what they paid (gp/sp/cp). Checks affordability automatically.',
    '- award_currency: reward or deduct currency NOT tied to an item purchase. Negative = deduct.',
    '- set_npc_disposition: only when attitude explicitly changed.',
    '',
    '--- CAMPAIGN CONTEXT ---',
    contextText,
    '--- END CONTEXT ---',
    ...(itemHints ? ['', 'Item catalog matches for this narration:', itemHints] : []),
  ].join('\n');
}

// Human-readable summary for a tool call, used as the proposal card label.
export function summarizeToolCall(name: string, args: Record<string, unknown>): string {
  const p = args;
  switch (name) {
    case 'log_event':
      return typeof p.summary === 'string' ? p.summary.slice(0, 120) : 'Chronicle entry';
    case 'award_item': {
      const qty = typeof p.quantity === 'number' ? p.quantity : 1;
      return qty > 1 ? `${qty}× ${p.name}` : `Grant: ${p.name}`;
    }
    case 'purchase_item': {
      const qty = typeof p.quantity === 'number' ? p.quantity : 1;
      const denoms = ['gp', 'sp', 'cp', 'pp', 'ep'] as const;
      const cost = denoms
        .filter((d) => typeof p[d] === 'number' && p[d] !== 0)
        .map((d) => `${p[d]} ${d}`)
        .join(', ');
      const label = qty > 1 ? `${qty}× ${p.name}` : String(p.name);
      return cost ? `Buy: ${label} (${cost})` : `Buy: ${label}`;
    }
    case 'award_currency': {
      const denoms = ['gp', 'sp', 'cp', 'pp', 'ep'] as const;
      const parts = denoms
        .filter((d) => typeof p[d] === 'number' && p[d] !== 0)
        .map((d) => `${Number(p[d]) > 0 ? '+' : ''}${p[d]} ${d}`);
      return parts.length ? `Currency: ${parts.join(', ')}` : 'Currency change';
    }
    case 'set_npc_disposition':
      return `NPC attitude → ${p.disposition}`;
    case 'update_npc_notes':
    case 'update_npc_dm_notes': {
      const text = String(p.appendNotes ?? p.appendDmNotes ?? '');
      return text.length > 80 ? `${text.slice(0, 77)}…` : text;
    }
    case 'create_npc':
      return `New NPC: ${p.name}`;
    case 'set_current_location':
      return 'Move party';
    case 'adjust_character_hp': {
      const d = Number(p.delta);
      return `HP ${d > 0 ? '+' : ''}${d}`;
    }
    case 'apply_character_condition':
      return `Condition: ${p.condition}`;
    case 'remove_character_condition':
      return `Remove: ${p.condition}`;
    case 'update_quest_status':
      return `Quest ${p.status}${p.name ? `: ${p.name}` : ''}`;
    case 'adjust_faction_standing': {
      const d = Number(p.delta);
      return `Faction standing ${d > 0 ? '+' : ''}${d}`;
    }
    case 'log_rest':
      return `${p.kind} rest`;
    case 'grant_inspiration':
      return 'Inspiration granted';
    case 'activate_class_feature':
      return `Use ${p.featureName ?? p.featureSlug}`;
    case 'deactivate_class_feature':
      return `End ${p.featureSlug}`;
    default:
      return String(name).replace(/_/g, ' ');
  }
}
