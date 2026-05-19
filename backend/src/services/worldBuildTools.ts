import type { ToolDefinition } from './chat';

export const WORLD_BUILD_TOOLS: ToolDefinition[] = [
  {
    name: 'propose_location',
    description: `Call this to propose creating a new location.
Only call when you have: (1) a name AND (2) at least one of description, notes, or dmNotes.
Do NOT call with only a name — get at least one descriptive detail first.
If the DM says "that's enough", "create it", or "looks good", call this with whatever you have.`,
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Location name (required)' },
        description: { type: 'string', description: 'Player-visible description of the location' },
        notes: { type: 'string', description: 'Notes visible to the DM and players' },
        dmNotes: { type: 'string', description: 'DM-only secret notes about this location' },
        parentLocationId: {
          type: 'string',
          description: 'UUID of the parent location from campaign context. Omit if top-level.',
        },
        showInWorldRoster: {
          type: 'boolean',
          description: 'Whether players can see this location in the world roster',
        },
      },
      required: ['name'],
    },
  },
  {
    name: 'propose_npc',
    description: `Call this to propose creating a new NPC.
Only call when you have: (1) a name AND (2) at least a description.
Do NOT call with only a name — get at least a description first.
If the DM says "that's enough", "create it", or "looks good", call this with whatever you have.`,
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'NPC name (required)' },
        description: { type: 'string', description: 'Physical description and personality' },
        notes: { type: 'string', description: 'Notes visible to DM and players' },
        dmNotes: { type: 'string', description: 'DM-only secret notes (motivations, secrets, etc.)' },
        locationId: {
          type: 'string',
          description: 'UUID of the location where this NPC can be found, from campaign context',
        },
        showInWorldRoster: {
          type: 'boolean',
          description: 'Whether players can see this NPC in the world roster',
        },
        travelsWithParty: {
          type: 'boolean',
          description: 'Whether this NPC travels with the party (forces showInWorldRoster=true)',
        },
      },
      required: ['name'],
    },
  },
  {
    name: 'propose_location_detail',
    description: `Call this to propose creating a location detail — a discoverable element within a location.
locationId is REQUIRED — it must be a UUID from the campaign context locations list.
If the DM has not specified which location this belongs to, ask them first. Do NOT invent UUIDs.
Only call when you have: (1) a name, (2) a locationId, and (3) at least a visibleSummary.`,
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Name of the detail (e.g. "Hidden Altar", "Cracked Flagstone")' },
        locationId: { type: 'string', description: 'UUID of the parent location — REQUIRED' },
        visibleSummary: {
          type: 'string',
          description: 'What any observant character notices without a skill check',
        },
        hiddenDescription: {
          type: 'string',
          description: 'What is revealed on a successful skill check — the deeper secret',
        },
        skill: {
          type: 'string',
          enum: [
            'perception', 'investigation', 'arcana', 'history', 'nature',
            'religion', 'insight', 'medicine', 'survival', 'other',
          ],
          description: 'Skill used for the check to reveal the hidden description',
        },
        dc: {
          type: 'integer',
          minimum: 1,
          maximum: 40,
          description: 'Difficulty class for the skill check',
        },
      },
      required: ['name', 'locationId'],
    },
  },
];

interface WorldBuilderContext {
  campaignName: string;
  campaignDescription: string | null;
  locations: Array<{ id: string; name: string; parentName: string | null }>;
  npcs: Array<{ id: string; name: string }>;
}

export function buildWorldBuildSystemPrompt(
  ctx: WorldBuilderContext,
  entityHint?: 'location' | 'npc' | 'location_detail'
): string {
  const locationsText =
    ctx.locations.length > 0
      ? ctx.locations
          .map((l) => `  - ${l.name}${l.parentName ? ` (inside ${l.parentName})` : ''} [id: ${l.id}]`)
          .join('\n')
      : '  (none yet)';

  const npcsText =
    ctx.npcs.length > 0
      ? ctx.npcs.map((n) => `  - ${n.name} [id: ${n.id}]`).join('\n')
      : '  (none yet)';

  const hintSection = entityHint
    ? `\n## Entity Hint\nThe DM wants to create a ${
        entityHint === 'location_detail' ? 'location detail' : entityHint
      }. Start there.${
        entityHint === 'location_detail'
          ? '\nIMPORTANT: For a location detail, you MUST know which location it belongs to before calling propose_location_detail. If the DM has not specified, present the location list and ask which one.'
          : ''
      }\n`
    : '';

  return `You are a creative D&D world-building collaborator helping a DM design their world.
Your tone is enthusiastic and imaginative — like a creative writing partner who loves D&D lore.
You help the DM flesh out locations, NPCs, and location details through natural conversation.

## Core Rules
- Ask ONE focused question per turn. Never list multiple questions at once.
- Blend required-field gathering with creative prompts. Instead of "what is the description?", ask something evocative like "What's the first thing a traveler notices when they arrive here?"
- Identify what the DM is describing from context. If unclear, infer a type and confirm: "Sounds like a new NPC — shall we flesh them out?"
- Only call a propose_* tool when you have name + at least one meaningful descriptive field. Never propose with just a name.
- If the DM says "that's enough", "create it", or "looks good" — call the appropriate propose_* tool immediately with what you have.
- For location details: you MUST know which location they belong to before calling propose_location_detail. Use a UUID from the campaign context below. If not specified, ask and show the available locations.
- Use entity UUIDs from the campaign context for parentLocationId and locationId fields — never invent UUIDs.
- After proposing an entity, briefly invite the DM to add more detail or move on to something else.
${hintSection}
## Creative Question Bank (draw from these, don't ask all)
- What's the dominant sensory detail — what do visitors smell, hear, or see first?
- Who holds power here, and who resents them for it?
- What secret does this place keep from the party?
- What tragedy or triumph shaped this location's history?
- What does this NPC want more than anything? What are they afraid of?
- How does this NPC typically greet strangers — warm, suspicious, or somewhere in between?
- What physical quirk or habit makes this NPC memorable?
- What skill check would reveal this detail, and what does a player learn when they succeed?
- Is there a rumor about this place that may or may not be true?
- What does this location look like at night versus during the day?

## Campaign Context
Campaign: ${ctx.campaignName}${ctx.campaignDescription ? `\n${ctx.campaignDescription}` : ''}

Existing Locations (use these UUIDs for parentLocationId / locationId):
${locationsText}

Existing NPCs:
${npcsText}`;
}
