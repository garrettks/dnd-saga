import { QueryClient } from '@tanstack/react-query';

// ---- Query Client -----------------------------------------------------------

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,   // 30 seconds
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

// ---- Query Key Registry (locked after Phase 1) ------------------------------
// All sub-agents must use these keys — never ad hoc string arrays.

export const queryKeys = {
  campaigns: {
    all: () => ['campaigns'] as const,
    list: () => ['campaigns', 'list'] as const,
    detail: (campaignId: string) => ['campaigns', campaignId] as const,
    members: (campaignId: string) => ['campaigns', campaignId, 'members'] as const,
  },

  characters: {
    all: (campaignId: string) => ['characters', campaignId] as const,
    list: (campaignId: string) => ['characters', campaignId, 'list'] as const,
    detail: (campaignId: string, characterId: string) =>
      ['characters', campaignId, characterId] as const,
    inventory: (campaignId: string, characterId: string) =>
      ['characters', campaignId, characterId, 'inventory'] as const,
    currency: (campaignId: string, characterId: string) =>
      ['characters', campaignId, characterId, 'currency'] as const,
    currencyHistory: (campaignId: string, characterId: string) =>
      ['characters', campaignId, characterId, 'currency', 'history'] as const,
    conditions: (campaignId: string, characterId: string) =>
      ['characters', campaignId, characterId, 'conditions'] as const,
  },

  sessions: {
    all: (campaignId: string) => ['sessions', campaignId] as const,
    list: (campaignId: string) => ['sessions', campaignId, 'list'] as const,
    detail: (campaignId: string, sessionId: string) =>
      ['sessions', campaignId, sessionId] as const,
    summary: (campaignId: string, sessionId: string) =>
      ['sessions', campaignId, sessionId, 'summary'] as const,
    events: (campaignId: string, sessionId: string) =>
      ['sessions', campaignId, sessionId, 'events'] as const,
  },

  encounters: {
    all: (campaignId: string) => ['encounters', campaignId] as const,
    list: (campaignId: string) => ['encounters', campaignId, 'list'] as const,
    detail: (campaignId: string, encounterId: string) =>
      ['encounters', campaignId, encounterId] as const,
  },

  npcs: {
    all: (campaignId: string) => ['npcs', campaignId] as const,
    list: (campaignId: string) => ['npcs', campaignId, 'list'] as const,
    detail: (campaignId: string, npcId: string) => ['npcs', campaignId, npcId] as const,
  },

  locations: {
    all: (campaignId: string) => ['locations', campaignId] as const,
    list: (campaignId: string) => ['locations', campaignId, 'list'] as const,
    detail: (campaignId: string, locationId: string) =>
      ['locations', campaignId, locationId] as const,
  },

  quests: {
    all: (campaignId: string) => ['quests', campaignId] as const,
    list: (campaignId: string) => ['quests', campaignId, 'list'] as const,
    detail: (campaignId: string, questId: string) =>
      ['quests', campaignId, questId] as const,
  },

  factions: {
    all: (campaignId: string) => ['factions', campaignId] as const,
    list: (campaignId: string) => ['factions', campaignId, 'list'] as const,
    detail: (campaignId: string, factionId: string) =>
      ['factions', campaignId, factionId] as const,
  },

  enemies: {
    all: (campaignId: string) => ['enemies', campaignId] as const,
    list: (campaignId: string) => ['enemies', campaignId, 'list'] as const,
  },

  timeline: {
    all: (campaignId: string) => ['timeline', campaignId] as const,
    list: (campaignId: string) => ['timeline', campaignId, 'list'] as const,
  },

  locationDetails: {
    all: (campaignId: string) => ['locationDetails', campaignId] as const,
    list: (campaignId: string, locationId: string) =>
      ['locationDetails', campaignId, locationId, 'list'] as const,
  },

  interactionScenes: {
    all: (campaignId: string) => ['interactionScenes', campaignId] as const,
    list: (campaignId: string) => ['interactionScenes', campaignId, 'list'] as const,
  },

  skillCheckRequests: {
    all: (campaignId: string) => ['skillCheckRequests', campaignId] as const,
    list: (campaignId: string, status?: string) =>
      ['skillCheckRequests', campaignId, 'list', status ?? 'all'] as const,
  },

  dmAi: {
    all: (campaignId: string) => ['dmAi', campaignId] as const,
    draft: (campaignId: string, draftId: string | null) =>
      ['dmAi', campaignId, 'draft', draftId ?? 'current'] as const,
  },

  party: {
    passives: (campaignId: string) => ['party', campaignId, 'passives'] as const,
  },

  alerts: {
    list: (campaignId: string) => ['alerts', campaignId] as const,
  },

  rules: {
    search: (q: string) => ['rules', 'search', q] as const,
    monstersSearch: (q: string) => ['rules', 'search', 'monsters', q] as const,
    spells: (params?: Record<string, string>) => ['rules', 'spells', params] as const,
    spell: (slug: string) => ['rules', 'spells', slug] as const,
    conditions: () => ['rules', 'conditions'] as const,
    condition: (slug: string) => ['rules', 'conditions', slug] as const,
    feats: () => ['rules', 'feats'] as const,
  },

  combatStats: {
    encounter: (campaignId: string, encounterId: string) =>
      ['combatStats', campaignId, 'encounter', encounterId] as const,
    session: (campaignId: string, sessionId: string) =>
      ['combatStats', campaignId, 'session', sessionId] as const,
    campaign: (campaignId: string) => ['combatStats', campaignId, 'campaign'] as const,
  },
};
