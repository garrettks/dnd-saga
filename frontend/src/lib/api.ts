// Typed API client for the dnd-saga backend.
// All requests include the Authorization header when a token is available.
// Locally, the backend's LOCAL_AUTH_BYPASS mode accepts any (or no) token.

const BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001/v1';

// ---- Token management -------------------------------------------------------
// In production this comes from Cognito. Locally it's unused (bypass mode).
let _token: string | null = null;

export function setToken(token: string | null) {
  _token = token;
}

// ---- Core fetch wrapper -----------------------------------------------------
async function apiFetch<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers: HeadersInit = {
    'Content-Type': 'application/json',
    ...(options.headers ?? {}),
  };
  if (_token) (headers as Record<string, string>).Authorization = `Bearer ${_token}`;

  const res = await fetch(`${BASE_URL}${path}`, { ...options, headers });

  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new ApiError(res.status, body.error ?? res.statusText);
  }

  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'ApiError';
  }
}

// ---- Types ------------------------------------------------------------------
export interface Campaign {
  campaignId: string;
  name: string;
  description: string | null;
  role: 'dm' | 'player';
  currentMode: 'exploration' | 'combat' | 'rest';
  memberCount: number;
  createdAt: string;
}

export interface CampaignDetail extends Campaign {
  activeEncounterId: string | null;
  activeSessionId: string | null;
  inviteCode: string | null;
  members: Member[];
}

export interface Member {
  userId: string;
  displayName: string;
  role: 'dm' | 'player';
  characterId: string | null;
  characterName: string | null;
  joinedAt: string;
}

export interface Character {
  characterId: string;
  name: string;
  class: string;
  level: number;
  hpCurrent: number | null;
  hpMax: number | null;
  ownerId: string;
}

export interface Session {
  sessionId: string;
  name: string | null;
  startedAt: string;
  endedAt: string | null;
  status: 'active' | 'ended';
  summaryAvailable: boolean;
}

// ---- Auth -------------------------------------------------------------------
export const auth = {
  me: () => apiFetch<{ userId: string; email: string; displayName: string }>('/auth/me'),
  localRegister: (data: { email: string; password: string; displayName: string }) =>
    apiFetch<{ token: string; user: { userId: string; email: string; displayName: string } }>(
      '/auth/local/register', { method: 'POST', body: JSON.stringify(data) }
    ),
  localLogin: (data: { email: string; password: string }) =>
    apiFetch<{ token: string; user: { userId: string; email: string; displayName: string } }>(
      '/auth/local/login', { method: 'POST', body: JSON.stringify(data) }
    ),
};

// ---- Campaigns --------------------------------------------------------------
export const campaigns = {
  list: () => apiFetch<Campaign[]>('/campaigns'),
  create: (data: { name: string; description?: string }) =>
    apiFetch<Campaign>('/campaigns', { method: 'POST', body: JSON.stringify(data) }),
  get: (id: string) => apiFetch<CampaignDetail>(`/campaigns/${id}`),
  update: (id: string, data: { name?: string; description?: string }) =>
    apiFetch<Campaign>(`/campaigns/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  delete: (id: string) => apiFetch<void>(`/campaigns/${id}`, { method: 'DELETE' }),
  join: (inviteCode: string) =>
    apiFetch<{ campaignId: string; name: string; role: string }>('/campaigns/join', {
      method: 'POST',
      body: JSON.stringify({ inviteCode }),
    }),
  regenerateInvite: (id: string) =>
    apiFetch<{ inviteCode: string }>(`/campaigns/${id}/invite/regenerate`, { method: 'POST' }),
  revokeInvite: (id: string) =>
    apiFetch<void>(`/campaigns/${id}/invite`, { method: 'DELETE' }),
  setMode: (id: string, mode: 'exploration' | 'combat' | 'rest', restType?: 'short' | 'long') =>
    apiFetch<{ campaignId: string; currentMode: string }>(`/campaigns/${id}/mode`, {
      method: 'POST',
      body: JSON.stringify({ mode, restType }),
    }),
};

// ---- Members ----------------------------------------------------------------
export const members = {
  list: (campaignId: string) => apiFetch<Member[]>(`/campaigns/${campaignId}/members`),
  remove: (campaignId: string, userId: string) =>
    apiFetch<void>(`/campaigns/${campaignId}/members/${userId}`, { method: 'DELETE' }),
  transferRole: (campaignId: string, userId: string) =>
    apiFetch<void>(`/campaigns/${campaignId}/members/${userId}/role`, {
      method: 'PATCH',
      body: JSON.stringify({ role: 'dm' }),
    }),
};

// ---- Characters -------------------------------------------------------------
export interface CharacterDetail extends Character {
  subclass:          string | null;
  race:              string | null;
  background:        string | null;
  str: number; dex: number; con: number; int: number; wis: number; cha: number;
  hpTemp:            number;
  ac:                number | null;
  speed:             number | null;
  initiativeModifier: number;
  proficiencyBonus:  number | null;
  spellSlots:        Record<string, number> | null;
  spellSlotsMax:     Record<string, number> | null;
  features:          object[] | null;
  spells:            object[] | null;
  inventory:         object[] | null;
  currency:          { cp: number; sp: number; ep: number; gp: number; pp: number } | null;
  notes:             string | null;
  lastSyncedAt:      string | null;
  ddbCharacterId:    string | null;
}

export interface InventoryItem {
  itemId:      string;
  name:        string;
  quantity:    number;
  weight?:     number;
  equipped?:   boolean;
  slug?:       string;
  description?: string;
}

export interface PersonalCurrency {
  cp: number; sp: number; ep: number; gp: number; pp: number;
}

export const characters = {
  list: (campaignId: string) => apiFetch<Character[]>(`/campaigns/${campaignId}/characters`),
  create: (campaignId: string, data: object) =>
    apiFetch<Character>(`/campaigns/${campaignId}/characters`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  get: (campaignId: string, characterId: string) =>
    apiFetch<CharacterDetail>(`/campaigns/${campaignId}/characters/${characterId}`),
  update: (campaignId: string, characterId: string,
           data: { name?: string; level?: number; hpCurrent?: number; hpTemp?: number; hpMax?: number; ac?: number }) =>
    apiFetch<CharacterDetail>(`/campaigns/${campaignId}/characters/${characterId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  sync: (campaignId: string, characterId: string) =>
    apiFetch<CharacterDetail>(`/campaigns/${campaignId}/characters/${characterId}/sync`, { method: 'POST' }),
  updateResources: (campaignId: string, characterId: string, data: object) =>
    apiFetch<object>(`/campaigns/${campaignId}/characters/${characterId}/resources`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),

  // Personal inventory
  getInventory: (campaignId: string, characterId: string) =>
    apiFetch<InventoryItem[]>(`/campaigns/${campaignId}/characters/${characterId}/inventory`),
  addInventoryItem: (campaignId: string, characterId: string, data: Omit<InventoryItem, 'itemId'>) =>
    apiFetch<InventoryItem>(`/campaigns/${campaignId}/characters/${characterId}/inventory`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateInventoryItem: (campaignId: string, characterId: string, itemId: string,
                        data: Partial<Omit<InventoryItem, 'itemId'>>) =>
    apiFetch<InventoryItem>(`/campaigns/${campaignId}/characters/${characterId}/inventory/${itemId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  deleteInventoryItem: (campaignId: string, characterId: string, itemId: string) =>
    apiFetch<void>(`/campaigns/${campaignId}/characters/${characterId}/inventory/${itemId}`, {
      method: 'DELETE',
    }),

  // Personal currency
  getCurrency: (campaignId: string, characterId: string) =>
    apiFetch<PersonalCurrency>(`/campaigns/${campaignId}/characters/${characterId}/currency`),
  updateCurrency: (campaignId: string, characterId: string, data: Partial<PersonalCurrency>) =>
    apiFetch<PersonalCurrency>(`/campaigns/${campaignId}/characters/${characterId}/currency`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  getCurrencyHistory: (campaignId: string, characterId: string) =>
    apiFetch<object[]>(`/campaigns/${campaignId}/characters/${characterId}/currency/history`),

  // Personal notes
  updateNotes: (campaignId: string, characterId: string, notes: string) =>
    apiFetch<{ characterId: string; notes: string }>(
      `/campaigns/${campaignId}/characters/${characterId}/notes`,
      { method: 'PATCH', body: JSON.stringify({ notes }) }
    ),

  // Alias used by Character Advisor (Phase 10)
  advisor: (campaignId: string, characterId: string, question: string) =>
    apiFetch<{ answer: string; sessionContext?: object }>(
      `/campaigns/${campaignId}/characters/${characterId}/advisor`,
      { method: 'POST', body: JSON.stringify({ question }) }
    ),
};

// ---- Sessions ---------------------------------------------------------------
export const sessions = {
  list: (campaignId: string) => apiFetch<Session[]>(`/campaigns/${campaignId}/sessions`),
  create: (campaignId: string, name?: string) =>
    apiFetch<Session>(`/campaigns/${campaignId}/sessions`, {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),
  get: (campaignId: string, sessionId: string) =>
    apiFetch<Session & { encounterIds: string[]; summary?: string }>(`/campaigns/${campaignId}/sessions/${sessionId}`),
  end: (campaignId: string, sessionId: string) =>
    apiFetch<object>(`/campaigns/${campaignId}/sessions/${sessionId}/end`, { method: 'POST' }),
  summary: (campaignId: string, sessionId: string) =>
    apiFetch<{ sessionId: string; summary: string; generatedAt: string }>(`/campaigns/${campaignId}/sessions/${sessionId}/summary`),
  events: (campaignId: string, sessionId: string) =>
    apiFetch<object[]>(`/campaigns/${campaignId}/sessions/${sessionId}/events`),
};

// ---- Scribe -----------------------------------------------------------------
export const scribe = {
  submit: (campaignId: string, sessionId: string, text: string) =>
    apiFetch<{ entryId: string; status: string }>(`/campaigns/${campaignId}/sessions/${sessionId}/scribe`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
  listForSession: (campaignId: string, sessionId: string) =>
    apiFetch<object[]>(`/campaigns/${campaignId}/sessions/${sessionId}/scribe`),
  pending: (campaignId: string) => apiFetch<object[]>(`/campaigns/${campaignId}/scribe/pending`),
  mine: (campaignId: string) => apiFetch<object[]>(`/campaigns/${campaignId}/scribe/mine`),
  resolve: (campaignId: string, entryId: string, action: 'answer' | 'skip', response?: string) =>
    apiFetch<object>(`/campaigns/${campaignId}/scribe/${entryId}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ action, response }),
    }),
};

// ---- Alerts -----------------------------------------------------------------
export const alerts = {
  list: (campaignId: string) => apiFetch<object[]>(`/campaigns/${campaignId}/alerts`),
  dismiss: (campaignId: string, alertId: string) =>
    apiFetch<void>(`/campaigns/${campaignId}/alerts/${alertId}/dismiss`, { method: 'PATCH' }),
  dismissAll: (campaignId: string) =>
    apiFetch<void>(`/campaigns/${campaignId}/alerts/dismiss-all`, { method: 'POST' }),
};

// ---- NPCs -------------------------------------------------------------------
export interface Npc {
  npcId: string; name: string; status: string;
  factionId: string | null; locationId: string | null;
}

export const npcs = {
  list: (campaignId: string) => apiFetch<Npc[]>(`/campaigns/${campaignId}/npcs`),
  create: (campaignId: string, data: object) =>
    apiFetch<Npc>(`/campaigns/${campaignId}/npcs`, { method: 'POST', body: JSON.stringify(data) }),
  get: (campaignId: string, npcId: string) =>
    apiFetch<Npc & { description: string | null; notes: string | null; dmNotes?: string | null }>(
      `/campaigns/${campaignId}/npcs/${npcId}`
    ),
  update: (campaignId: string, npcId: string, data: object) =>
    apiFetch<Npc>(`/campaigns/${campaignId}/npcs/${npcId}`, {
      method: 'PATCH', body: JSON.stringify(data),
    }),
  delete: (campaignId: string, npcId: string) =>
    apiFetch<void>(`/campaigns/${campaignId}/npcs/${npcId}`, { method: 'DELETE' }),
};

// ---- Locations --------------------------------------------------------------
export interface Location {
  locationId: string; name: string;
  parentLocationId: string | null;
  isCurrentPartyLocation: boolean;
}

export const locations = {
  list: (campaignId: string) => apiFetch<Location[]>(`/campaigns/${campaignId}/locations`),
  create: (campaignId: string, data: object) =>
    apiFetch<Location>(`/campaigns/${campaignId}/locations`, {
      method: 'POST', body: JSON.stringify(data),
    }),
  get: (campaignId: string, locationId: string) =>
    apiFetch<Location & { description: string | null; notes: string | null; dmNotes?: string | null }>(
      `/campaigns/${campaignId}/locations/${locationId}`
    ),
  update: (campaignId: string, locationId: string, data: object) =>
    apiFetch<Location>(`/campaigns/${campaignId}/locations/${locationId}`, {
      method: 'PATCH', body: JSON.stringify(data),
    }),
  delete: (campaignId: string, locationId: string) =>
    apiFetch<void>(`/campaigns/${campaignId}/locations/${locationId}`, { method: 'DELETE' }),
};

// ---- Quests -----------------------------------------------------------------
export interface Quest {
  questId: string; title: string; status: string;
  objectiveCount: number; completedObjectiveCount: number;
}

export const quests = {
  list: (campaignId: string) => apiFetch<Quest[]>(`/campaigns/${campaignId}/quests`),
  create: (campaignId: string, data: object) =>
    apiFetch<Quest>(`/campaigns/${campaignId}/quests`, { method: 'POST', body: JSON.stringify(data) }),
  get: (campaignId: string, questId: string) =>
    apiFetch<Quest & { description: string | null; giverNpcId: string | null; objectives: object[] }>(
      `/campaigns/${campaignId}/quests/${questId}`
    ),
  update: (campaignId: string, questId: string, data: object) =>
    apiFetch<Quest>(`/campaigns/${campaignId}/quests/${questId}`, {
      method: 'PATCH', body: JSON.stringify(data),
    }),
  delete: (campaignId: string, questId: string) =>
    apiFetch<void>(`/campaigns/${campaignId}/quests/${questId}`, { method: 'DELETE' }),
  addObjective: (campaignId: string, questId: string, data: object) =>
    apiFetch<object>(`/campaigns/${campaignId}/quests/${questId}/objectives`, {
      method: 'POST', body: JSON.stringify(data),
    }),
  updateObjective: (campaignId: string, questId: string, objectiveId: string, data: object) =>
    apiFetch<object>(`/campaigns/${campaignId}/quests/${questId}/objectives/${objectiveId}`, {
      method: 'PATCH', body: JSON.stringify(data),
    }),
  deleteObjective: (campaignId: string, questId: string, objectiveId: string) =>
    apiFetch<void>(`/campaigns/${campaignId}/quests/${questId}/objectives/${objectiveId}`, {
      method: 'DELETE',
    }),
};

// ---- Factions ---------------------------------------------------------------
export interface Faction {
  factionId: string; name: string;
  standingValue: number; standingLabel: string;
}

export const factions = {
  list: (campaignId: string) => apiFetch<Faction[]>(`/campaigns/${campaignId}/factions`),
  create: (campaignId: string, data: object) =>
    apiFetch<Faction>(`/campaigns/${campaignId}/factions`, {
      method: 'POST', body: JSON.stringify(data),
    }),
  get: (campaignId: string, factionId: string) =>
    apiFetch<Faction & { description: string | null; updatedAt: string }>(
      `/campaigns/${campaignId}/factions/${factionId}`
    ),
  update: (campaignId: string, factionId: string, data: object) =>
    apiFetch<Faction>(`/campaigns/${campaignId}/factions/${factionId}`, {
      method: 'PATCH', body: JSON.stringify(data),
    }),
  updateStanding: (campaignId: string, factionId: string, standingValue: number) =>
    apiFetch<Faction>(`/campaigns/${campaignId}/factions/${factionId}/standing`, {
      method: 'PATCH', body: JSON.stringify({ standingValue }),
    }),
  delete: (campaignId: string, factionId: string) =>
    apiFetch<void>(`/campaigns/${campaignId}/factions/${factionId}`, { method: 'DELETE' }),
};

// ---- Encounters (extended with attack) --------------------------------------
export interface AttackRequest {
  attackerId: string;
  targetId: string;
  d20FaceValue: number;
  d20FaceValue2?: number;
  damageDice: number[];
  damageBonus?: number;
  damageType?: string;
  attackBonus?: number;
  advantage?: 'none' | 'advantage' | 'disadvantage';
}

export interface AttackResult {
  hit: boolean;
  critical?: boolean;
  d20: number;
  attackTotal: number;
  targetAc: number | null;
  rawDamage?: number;
  finalDamage?: number;
  damageType?: string | null;
  hpCurrent?: number;
  hpTemp?: number;
}

export const encounters = {
  list:   (campaignId: string) => apiFetch<object[]>(`/campaigns/${campaignId}/encounters`),
  create: (campaignId: string, data: object) =>
    apiFetch<object>(`/campaigns/${campaignId}/encounters`, { method: 'POST', body: JSON.stringify(data) }),
  get:    (campaignId: string, encounterId: string) =>
    apiFetch<object>(`/campaigns/${campaignId}/encounters/${encounterId}`),
  end:    (campaignId: string, encounterId: string) =>
    apiFetch<object>(`/campaigns/${campaignId}/encounters/${encounterId}/end`, { method: 'POST' }),
  addCombatant: (campaignId: string, encounterId: string, data: object) =>
    apiFetch<object>(`/campaigns/${campaignId}/encounters/${encounterId}/combatants`, {
      method: 'POST', body: JSON.stringify(data),
    }),
  removeCombatant: (campaignId: string, encounterId: string, combatantId: string) =>
    apiFetch<void>(`/campaigns/${campaignId}/encounters/${encounterId}/combatants/${combatantId}`, {
      method: 'DELETE',
    }),
  setInitiative: (campaignId: string, encounterId: string, combatantId: string, initiative: number) =>
    apiFetch<void>(
      `/campaigns/${campaignId}/encounters/${encounterId}/combatants/${combatantId}/initiative`,
      { method: 'PATCH', body: JSON.stringify({ initiative }) }
    ),
  nextTurn: (campaignId: string, encounterId: string) =>
    apiFetch<object>(`/campaigns/${campaignId}/encounters/${encounterId}/turn/next`, { method: 'POST' }),
  updateHp: (campaignId: string, encounterId: string, combatantId: string,
             data: { hpCurrent?: number; hpTemp?: number; hpMax?: number }) =>
    apiFetch<object>(
      `/campaigns/${campaignId}/encounters/${encounterId}/combatants/${combatantId}/hp`,
      { method: 'PATCH', body: JSON.stringify(data) }
    ),
  attack: (campaignId: string, encounterId: string, data: AttackRequest) =>
    apiFetch<AttackResult>(`/campaigns/${campaignId}/encounters/${encounterId}/attacks`, {
      method: 'POST', body: JSON.stringify(data),
    }),
  deathSave: (campaignId: string, encounterId: string, combatantId: string, roll: number) =>
    apiFetch<object>(
      `/campaigns/${campaignId}/encounters/${encounterId}/combatants/${combatantId}/death-save`,
      { method: 'POST', body: JSON.stringify({ roll }) }
    ),
  addCondition: (campaignId: string, encounterId: string, combatantId: string,
                 condition: string, durationRounds?: number) =>
    apiFetch<object>(
      `/campaigns/${campaignId}/encounters/${encounterId}/combatants/${combatantId}/conditions`,
      { method: 'POST', body: JSON.stringify({ condition, durationRounds }) }
    ),
  removeCondition: (campaignId: string, encounterId: string, combatantId: string, condition: string) =>
    apiFetch<void>(
      `/campaigns/${campaignId}/encounters/${encounterId}/combatants/${combatantId}/conditions/${condition}`,
      { method: 'DELETE' }
    ),
  setConcentration: (campaignId: string, encounterId: string, combatantId: string, spellName: string) =>
    apiFetch<object>(
      `/campaigns/${campaignId}/encounters/${encounterId}/combatants/${combatantId}/concentration`,
      { method: 'POST', body: JSON.stringify({ spellName }) }
    ),
  clearConcentration: (campaignId: string, encounterId: string, combatantId: string) =>
    apiFetch<void>(
      `/campaigns/${campaignId}/encounters/${encounterId}/combatants/${combatantId}/concentration`,
      { method: 'DELETE' }
    ),
};

// ---- Combat Stats -----------------------------------------------------------
export const combatStats = {
  encounter: (campaignId: string, encounterId: string) =>
    apiFetch<object>(`/campaigns/${campaignId}/stats/encounter/${encounterId}`),
  session: (campaignId: string, sessionId: string) =>
    apiFetch<object>(`/campaigns/${campaignId}/stats/session/${sessionId}`),
  campaign: (campaignId: string) =>
    apiFetch<object>(`/campaigns/${campaignId}/stats/campaign`),
};

// ---- Rest -------------------------------------------------------------------
export interface HitDiceResult {
  hpRecovered: number;
  hpCurrent: number;
  hpMax: number;
}

export interface RestPlayerProgress {
  characterId: string;
  userId: string;
  isReady: boolean;
  hpRecovered: number;
  hitDiceSpent: number;
}

export interface RestActiveState {
  restId: string;
  restType: 'short' | 'long';
  status: string;
  startedAt: string;
  playerProgress: RestPlayerProgress[];
}

export const rest = {
  getActive: (campaignId: string) =>
    apiFetch<RestActiveState>(`/campaigns/${campaignId}/rest/active`),
  spendHitDice: (
    campaignId: string,
    data: { characterId: string; diceType: string; rollResult: number }
  ) =>
    apiFetch<HitDiceResult>(`/campaigns/${campaignId}/rest/hit-dice`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  markReady: (campaignId: string) =>
    apiFetch<{ userId: string; isReady: boolean; allPlayersReady: boolean }>(
      `/campaigns/${campaignId}/rest/ready`,
      { method: 'POST' }
    ),
};

// ---- Rules ------------------------------------------------------------------
export const rules = {
  search: (q: string) => apiFetch<{ results: object[] }>(`/rules/search?q=${encodeURIComponent(q)}`),
  spells: (params?: { level?: number; class?: string; school?: string }) =>
    apiFetch<object>(`/rules/spells?${new URLSearchParams(params as Record<string, string>)}`),
  spell: (slug: string) => apiFetch<object>(`/rules/spells/${slug}`),
  conditions: () => apiFetch<object>('/rules/conditions'),
  condition: (slug: string) => apiFetch<object>(`/rules/conditions/${slug}`),
  feats: () => apiFetch<object>('/rules/feats'),
  feat: (slug: string) => apiFetch<object>(`/rules/feats/${slug}`),
  assistant: (question: string, characterId?: string, campaignId?: string) =>
    apiFetch<{ answer: string; citations: object[] }>('/rules/assistant', {
      method: 'POST',
      body: JSON.stringify({ question, characterId, campaignId }),
    }),
};
