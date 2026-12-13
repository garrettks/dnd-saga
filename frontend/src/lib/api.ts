// Typed API client for the dnd-saga backend.
// All requests include the Authorization header when a token is available.
// Locally, the backend's LOCAL_AUTH_BYPASS mode accepts any (or no) token.

function trimTrailingSlash(value: string): string {
  return value.endsWith('/') ? value.slice(0, -1) : value;
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
}

function resolveBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL;

  // Browser runtime: support LAN/mobile testing by resolving localhost to the current host.
  if (typeof window !== 'undefined') {
    const currentHost = window.location.hostname;
    const currentProtocol = window.location.protocol === 'https:' ? 'https:' : 'http:';

    if (configured) {
      try {
        const parsed = new URL(configured);
        if (isLoopbackHost(parsed.hostname) && !isLoopbackHost(currentHost)) {
          parsed.hostname = currentHost;
        }
        return trimTrailingSlash(parsed.toString());
      } catch {
        return trimTrailingSlash(configured);
      }
    }

    return `${currentProtocol}//${currentHost}:3001/v1`;
  }

  return trimTrailingSlash(configured ?? 'http://localhost:3001/v1');
}

const BASE_URL = resolveBaseUrl();

/**
 * Returns the backend origin (scheme + host[:port]) without any API path prefix.
 * Useful for resolving relative URLs returned by the backend (e.g. uploaded
 * avatars served from `/uploads/...`) against the correct host.
 */
export function getApiOrigin(): string {
  try {
    return new URL(BASE_URL).origin;
  } catch {
    return BASE_URL.replace(/\/v1\/?$/, '');
  }
}

/**
 * Resolves a URL that may be relative to the backend (e.g. `/uploads/avatars/foo.jpg`)
 * into an absolute URL. Absolute URLs are returned unchanged.
 */
export function resolveBackendUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (/^(https?:)?\/\//i.test(url) || url.startsWith('data:') || url.startsWith('blob:')) {
    return url;
  }
  const origin = getApiOrigin();
  return `${origin}${url.startsWith('/') ? url : `/${url}`}`;
}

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
  const isFormData = options.body instanceof FormData;
  const headers: HeadersInit = {
    ...(options.headers ?? {}),
  };
  if (!isFormData && !(headers as Record<string, string>)['Content-Type']) {
    (headers as Record<string, string>)['Content-Type'] = 'application/json';
  }
  if (_token) (headers as Record<string, string>).Authorization = `Bearer ${_token}`;

  const res = await fetch(`${BASE_URL}${path}`, { ...options, headers });

  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText })) as {
      error?: string;
      details?: Array<{ path?: string; message?: string }>;
    };
    let message = body.error ?? res.statusText;
    if (Array.isArray(body.details) && body.details.length > 0) {
      const detail = body.details
        .map((d) => [d.path, d.message].filter(Boolean).join(': '))
        .filter(Boolean)
        .join('; ');
      if (detail) message = `${message} (${detail})`;
    }
    throw new ApiError(res.status, message);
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

/** Prefer the API's message when a mutation/query fails. */
export function apiErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError && err.message) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

// ---- NDJSON streaming helper ------------------------------------------------
// Streams newline-delimited JSON events from a POST endpoint. Each event has
// the shape { type: 'chunk' | 'done' | 'error', ... }. Non-2xx responses are
// thrown as ApiError before any stream handling begins.
export type AdvisorAction =
  | { kind: 'add_item'; name: string; quantity?: number; description?: string }
  | { kind: 'remove_item'; name: string; quantity?: number }
  | { kind: 'adjust_currency'; cp?: number; sp?: number; ep?: number; gp?: number; pp?: number }
  | { kind: 'adjust_hp'; delta: number; reason?: string }
  | { kind: 'append_notes'; text: string }
  | { kind: 'transfer_currency'; targetId: string; targetType: 'character' | 'npc'; targetName: string; cp?: number; sp?: number; ep?: number; gp?: number; pp?: number }
  | { kind: 'give_item'; targetId: string; targetType: 'character' | 'npc'; targetName: string; name: string; quantity?: number }
  | { kind: 'heal_other'; targetId: string; targetName: string; delta: number; reason?: string }
  | { kind: 'adjust_spell_slots'; level: number; delta: number; reason?: string };

export interface AdvisorActionProposal {
  id: string;
  kind: AdvisorAction['kind'];
  summary: string;
  payload: AdvisorAction;
}

export interface AdvisorActionResult {
  status: 'success';
  action: AdvisorAction;
  result: Record<string, unknown>;
  message: string;
}

export interface WorldBuildProposal {
  kind: 'location' | 'npc' | 'location_detail';
  payload: Record<string, unknown>;
}

/** Player chronicle: a proposed timeline entry awaiting confirmation. */
export interface PlayerChronicleProposal {
  id: string;
  kind: 'log_event';
  summary: string;
  category: 'combat' | 'adventuring' | 'interaction';
  payload: { summary: string; category: string };
  status: 'pending';
}

export interface NdjsonEvent {
  type: string;
  text?: string;
  /** DM table log: assistant text without raw &lt;action&gt; tags when `type === 'draft'`. */
  assistantText?: string;
  draftId?: string;
  proposalCount?: number;
  message?: string;
  /** DM table log: status message during processing (context build, item search, etc.). */
  status?: string;
  /** DM table log: a single proposal streamed inline as it is extracted. */
  proposal?: DmDraftProposalRow | WorldBuildProposal | PlayerChronicleProposal;
  citations?: Array<{ entityType: string; name: string }>;
  id?: string;
  kind?: AdvisorAction['kind'];
  summary?: string;
  payload?: AdvisorAction;
  [key: string]: unknown;
}

export async function streamNdjson(
  path: string,
  body: unknown,
  onEvent: (event: NdjsonEvent) => void,
  options: { signal?: AbortSignal } = {}
): Promise<void> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/x-ndjson',
  };
  if (_token) headers.Authorization = `Bearer ${_token}`;

  const res = await fetch(`${BASE_URL}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: options.signal,
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({ error: res.statusText }));
    throw new ApiError(res.status, errBody.error ?? res.statusText);
  }

  if (!res.body) {
    throw new ApiError(500, 'No response body for stream');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);
        if (line) {
          try {
            onEvent(JSON.parse(line));
          } catch {
            // Skip malformed line; stream may have partial data.
          }
        }
        newlineIdx = buffer.indexOf('\n');
      }
    }

    const tail = buffer.trim();
    if (tail) {
      try {
        onEvent(JSON.parse(tail));
      } catch {
        // Ignore malformed trailing line.
      }
    }
  } finally {
    reader.releaseLock();
  }
}

// ---- Types ------------------------------------------------------------------
export interface Campaign {
  campaignId: string;
  name: string;
  description: string | null;
  role: 'dm' | 'player';
  currentMode: 'adventuring' | 'combat' | 'rest';
  status?: 'active' | 'complete';
  memberCount: number;
  createdAt: string;
}

export interface CampaignDetail extends Campaign {
  campaignSummary?: string | null;
  activeEncounterId: string | null;
  activeSessionId: string | null;
  inviteCode: string | null;
  restType: 'short' | 'long' | null;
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
  kind?: 'pc' | 'companion';
  linkedNpcId?: string | null;
  assignedUserId?: string | null;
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

// Row returned by GET /auth/me/importable-characters. Powers the "import
// inventory from a previous campaign" picker shown during character link.
export interface ImportableCharacter {
  characterId: string;
  campaignId: string;
  campaignName: string;
  name: string;
  class: string;
  level: number;
  itemCount: number;
  gp: number;
  lastSyncedAt: string | null;
}

export const auth = {
  me: () => apiFetch<{ userId: string; email: string; displayName: string; avatarUrl?: string | null; defaultDdbUrl?: string | null }>('/auth/me'),
  getProfile: () =>
    apiFetch<{ userId: string; email: string; displayName: string; avatarUrl?: string | null; defaultDdbUrl: string | null }>(
      '/auth/me/profile'
    ),
  updateProfile: (data: { defaultDdbUrl: string | null }) =>
    apiFetch<{ userId: string; email: string; displayName: string; avatarUrl?: string | null; defaultDdbUrl: string | null }>(
      '/auth/me/profile',
      { method: 'PATCH', body: JSON.stringify(data) }
    ),
  localRegister: (data: { email: string; password: string; displayName: string }) =>
    apiFetch<{ token: string; user: { userId: string; email: string; displayName: string } }>(
      '/auth/local/register', { method: 'POST', body: JSON.stringify(data) }
    ),
  localLogin: (data: { email: string; password: string }) =>
    apiFetch<{ token: string; user: { userId: string; email: string; displayName: string } }>(
      '/auth/local/login', { method: 'POST', body: JSON.stringify(data) }
    ),
  importableCharacters: (excludeCampaignId?: string) =>
    apiFetch<ImportableCharacter[]>(
      `/auth/me/importable-characters${excludeCampaignId ? `?excludeCampaignId=${encodeURIComponent(excludeCampaignId)}` : ''}`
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
  setMode: (id: string, mode: 'adventuring' | 'combat' | 'rest', restType?: 'short' | 'long') =>
    apiFetch<{ campaignId: string; currentMode: string }>(`/campaigns/${id}/mode`, {
      method: 'POST',
      body: JSON.stringify({ mode, restType }),
    }),
  complete: (id: string) =>
    apiFetch<{ campaignId: string; status: 'complete'; campaignSummary?: string }>(
      `/campaigns/${id}/complete`,
      { method: 'POST' }
    ),
  reopen: (id: string) =>
    apiFetch<{ campaignId: string; status: 'active' }>(`/campaigns/${id}/reopen`, {
      method: 'POST',
    }),
  broadcastDicePrompt: (
    id: string,
    data: {
      targetUserIds: string[];
      type: 'check' | 'save' | 'custom';
      label: string;
      dice: string;
      advantage?: 'none' | 'advantage' | 'disadvantage';
      meta?: Record<string, unknown>;
      /** Skill key (e.g. 'perception') — backend resolves per-character modifier. */
      skill?: string;
      /** Ability abbreviation (e.g. 'dex') — backend resolves saving throw modifier. */
      ability?: string;
    }
  ) =>
    apiFetch<{ campaignId: string; targets: number }>(`/campaigns/${id}/dice-prompts`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  getPendingDicePrompts: (id: string) =>
    apiFetch<Array<{
      id: string;
      type: string;
      label: string;
      dice: string;
      advantage: 'none' | 'advantage' | 'disadvantage';
      meta: Record<string, unknown>;
      result: number | null;
    }>>(`/campaigns/${id}/dice-prompts/pending`),
  clearPendingDicePrompt: (id: string, promptId: string) =>
    apiFetch<void>(`/campaigns/${id}/dice-prompts/${promptId}`, { method: 'DELETE' }),
  submitDicePromptResult: (
    id: string,
    promptId: string,
    data: { total: number; d20?: number; d20FaceValue2?: number }
  ) =>
    apiFetch<{ total: number; inspirationUsed: boolean; inspirationD20: number | null }>(
      `/campaigns/${id}/dice-prompts/${promptId}/result`,
      {
        method: 'PATCH',
        body: JSON.stringify(data),
      }
    ),
  getActiveDicePrompts: (id: string) =>
    apiFetch<ActiveDicePromptResult[]>(`/campaigns/${id}/dice-prompts/active`),
  dismissAllDicePrompts: (id: string) =>
    apiFetch<void>(`/campaigns/${id}/dice-prompts`, { method: 'DELETE' }),
};

export interface ActiveDicePromptResult {
  promptId: string;
  targetUserId: string;
  characterName: string | null;
  label: string;
  result: number | null;
  submittedAt: string | null;
}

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
  linkCharacter: (
    campaignId: string,
    userId: string,
    ddbUrl: string,
    options?: { importFromCharacterId?: string }
  ) =>
    apiFetch<{ characterId: string; name: string; class: string; level: number; importedItemCount: number | null }>(
      `/campaigns/${campaignId}/members/${userId}/character`,
      {
        method: 'POST',
        body: JSON.stringify({ ddbUrl, importFromCharacterId: options?.importFromCharacterId }),
      }
    ),
  linkMyCharacter: (
    campaignId: string,
    ddbUrl?: string,
    options?: { importFromCharacterId?: string }
  ) =>
    apiFetch<{ characterId: string; name: string; class: string; level: number; importedItemCount: number | null }>(
      `/campaigns/${campaignId}/members/me/character`,
      {
        method: 'POST',
        body: JSON.stringify({ ddbUrl, importFromCharacterId: options?.importFromCharacterId }),
      }
    ),
};

// ---- Characters -------------------------------------------------------------
/** Persistent out-of-combat conditions (migration 028). */
export interface CharacterConditionPersistent {
  id: string;
  characterId: string;
  condition: string;
  source: string | null;
  notes: string | null;
  expiresAt: string | null;
  appliedAt: string;
  appliedByUserId: string | null;
  appliedViaEventId: string | null;
}

export interface CharacterSpell {
  name: string;
  slug: string;
  level: number;
  school: string | null;
  prepared: boolean;
  alwaysPrepared: boolean;
  concentration: boolean;
  ritual: boolean;
  castingTime: string | null;
  range: string | null;
  duration: string | null;
  components: string[];
  material: string | null;
  description: string;
  higherLevelDescription: string | null;
  source: string;
}

export type CustomActionEffect = 'attack' | 'save' | 'heal' | 'utility';
export type AbilityKey = 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha';

/** DM-authored action on a character profile (a bonus action by default). */
export interface CustomActionPayload {
  name: string;
  description?: string | null;
  actionSlot: 'action' | 'bonus_action';
  effect: CustomActionEffect;
  attackBonus?: number | null;
  damage?: string | null;
  damageType?: string | null;
  saveAbility?: AbilityKey | null;
  saveDc?: number | null;
  halfOnSave: boolean;
  healing?: string | null;
  selfOnly: boolean;
  /** Set to make this a spell cast (burns a slot when spellLevel > 0). */
  spellName?: string | null;
  spellLevel?: number | null;
  concentration: boolean;
  /** Null = unlimited. */
  usesMax?: number | null;
  usesRemaining?: number | null;
  recharge?: 'short' | 'long' | null;
  displayOrder?: number;
}

export interface CustomAction extends CustomActionPayload {
  id: string;
  characterId: string;
  description: string | null;
  attackBonus: number | null;
  damage: string | null;
  damageType: string | null;
  saveAbility: AbilityKey | null;
  saveDc: number | null;
  healing: string | null;
  spellName: string | null;
  spellLevel: number | null;
  usesMax: number | null;
  usesRemaining: number | null;
  recharge: 'short' | 'long' | null;
  displayOrder: number;
}

export interface CustomActionUseResult {
  actionId: string;
  name: string;
  effect: CustomActionEffect;
  slotLevel: number;
  usesRemaining: number | null;
  outcomes: Array<{ targetId: string; damage?: number; healed?: number; saved?: boolean }>;
}

export interface CharacterDetail extends Character {
  ownerUserId:       string;
  kind?:             'pc' | 'companion';
  linkedNpcId?:      string | null;
  assignedUserId?:   string | null;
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
  features:          Array<{
    name: string;
    slug?: string;
    usesRemaining: number | null;
    usesMax: number | null;
    rechargeOn: 'short' | 'long' | 'dawn' | null;
  }> | null;
  traits:            Array<{
    source: 'class' | 'subclass' | 'race' | 'feat' | 'background';
    className?: string;
    subclass?: string;
    name: string;
    slug: string;
    description: string;
    level?: number | null;
  }> | null;
  proficiencies:     {
    skills: string[];
    savingThrows: string[];
    languages: string[];
    armor: string[];
    weapons: string[];
    tools: string[];
    expertise: string[];
  } | null;
  spells:            CharacterSpell[] | null;
  savingThrows:      Record<string, { mod: number; proficient: boolean }> | null;
  skills:            Record<string, { mod: number; proficient: boolean; expertise: boolean; ability: string }> | null;
  inventory:         object[] | null;
  currency:          { cp: number; sp: number; ep: number; gp: number; pp: number } | null;
  speeds:            { walk: number; fly: number; swim: number; climb: number; burrow: number } | null;
  senses:            { darkvision: number; blindsight: number; tremorsense: number; truesight: number } | null;
  passivePerception: number | null;
  passiveInsight:    number | null;
  passiveInvestigation: number | null;
  hitDice:           Array<{ class: string; die: string; total: number; remaining: number }> | null;
  deathSaveSuccesses: number;
  deathSaveFailures: number;
  damageResistances: string[];
  damageImmunities: string[];
  damageVulnerabilities: string[];
  conditionImmunities: string[];
  activeConditions:  string[];
  inspiration:       boolean;
  spellcasting:      Array<{
    className: string;
    ability: string;
    saveDc: number;
    attackBonus: number;
    cantripsKnown: number | null;
    slots: Record<string, number>;
    slotsMax: Record<string, number>;
  }> | null;
  attacks:           Array<{
    id: string;
    name: string;
    attackBonus: number;
    damage: string | null;
    damageType: string | null;
    secondaryDamage?: string | null;
    secondaryDamageType?: string | null;
    range: string | null;
    properties: string[];
    source: string;
    isMelee?: boolean;
    isSpell?: boolean;
    saveDc?: number | null;
    saveAbility?: string | null;
    aoeType?: string | null;
    aoeSize?: number | null;
    notes?: string | null;
  }> | null;
  /** DM-authored custom actions (bonus actions, etc.). */
  customActions?:    CustomAction[];
  hitDiceCurrent:    number | null;
  arcaneRecoveryUsed: boolean;
  notes:             string | null;
  backstory:         string | null;
  lastSyncedAt:      string | null;
  ddbCharacterId:    string | null;
  rawDdbJson?:       Record<string, unknown> | null;
  avatarUrl?:        string | null;
  avatar_url?:       string | null;
}

// PATCH /characters/:id payload. Runtime fields (name/hp/ac/subclass) are
// editable by the owner or assigned companion controller; the remaining
// full-sheet authoring fields are DM-only and only for companions (enforced
// server-side).
export interface CharacterPatch {
  name?:      string;
  level?:     number;
  hpCurrent?: number;
  hpTemp?:    number;
  hpMax?:     number;
  ac?:        number;
  subclass?:  string | null;
  class?:     string;
  race?:      string | null;
  background?: string | null;
  speed?:     number;
  initiativeModifier?: number;
  proficiencyBonus?:   number;
  str?: number; dex?: number; con?: number; int?: number; wis?: number; cha?: number;
  damageResistances?:    string[];
  damageImmunities?:     string[];
  damageVulnerabilities?: string[];
  conditionImmunities?:  string[];
  savingThrows?: Record<string, { mod: number; proficient: boolean }>;
  skills?:       Record<string, { mod: number; proficient: boolean; expertise: boolean; ability: string }>;
  senses?:       Record<string, number>;
  proficiencies?: Record<string, string[]>;
  spellSlotsMax?: Record<string, number>;
  spellcasting?: Array<Record<string, unknown>>;
  spells?:       Array<Record<string, unknown>>;
  traits?:       Array<Record<string, unknown>>;
  features?:     Array<Record<string, unknown>>;
  hitDice?:      Array<Record<string, unknown>>;
  passivePerception?:    number | null;
  passiveInsight?:       number | null;
  passiveInvestigation?: number | null;
  inspiration?:  boolean;
  backstory?:    string | null;
}

// Mirrors the gameplay metadata captured by the inventory add flow. All fields
// beyond name/quantity are optional so manual entries remain lightweight; SRD
// matches and player-tagged items can populate the rest to drive automation
// (combat use windows, attunement, weapon/armor blocks).
export interface InventoryItem {
  itemId:      string;
  name:        string;
  quantity:    number;
  weight?:     number;
  equipped?:   boolean;
  slug?:       string;
  description?: string;
  source?:     'srd-equipment' | 'srd-magic-item' | 'manual' | string;
  category?:   string;
  rarity?:     string;
  cost?:       string;
  attunement?: boolean;
  equipable?:  boolean;
  consumable?: boolean;
  itemType?:   'weapon' | 'armor' | 'gear' | 'tool' | 'magic' | 'consumable' | 'other';
  usage?:      'action' | 'bonus' | 'reaction' | 'free' | 'passive' | 'ritual' | 'consumable';
  charges?:    { current: number; max: number; recharge?: 'short_rest' | 'long_rest' | 'dawn' | 'dusk' | 'never' };
  weapon?:     {
    category?: string;
    range?: string;
    damage?: string;
    damageType?: string;
    rangeNormal?: number;
    rangeLong?: number;
    properties: string[];
  };
  armor?:      {
    category?: string;
    baseAc?: number;
    dexBonus?: boolean;
    maxBonus?: number;
    strMinimum?: number;
    stealthDisadvantage?: boolean;
  };
  tags?:       string[];
  notes?:      string;
}

// Returned by the SRD item search endpoint. Maps cleanly into InventoryItem
// (the fields are a strict subset apart from itemId/quantity/equipped, which
// the add flow supplies).
export interface ItemSearchResult {
  name: string;
  slug: string;
  source: 'srd-equipment' | 'srd-magic-item' | 'srd-valuables';
  category: string;
  rarity?: string;
  weight?: number;
  cost?: string;
  description?: string;
  attunement?: boolean;
  equipable: boolean;
  consumable: boolean;
  weapon?: {
    category?: string;
    range?: string;
    damage?: string;
    damageType?: string;
    rangeNormal?: number;
    rangeLong?: number;
    properties: string[];
  };
  armor?: {
    category?: string;
    baseAc?: number;
    dexBonus?: boolean;
    maxBonus?: number;
    strMinimum?: number;
    stealthDisadvantage?: boolean;
  };
}

export interface PersonalCurrency {
  cp: number; sp: number; ep: number; gp: number; pp: number;
}

export interface CustomAttackPayload {
  name:                 string;
  abilityModifier:      'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha' | 'none';
  proficient:           boolean;
  attackBonusOverride?: number | null;
  damage?:              string | null;
  damageType?:          string | null;
  secondaryDamage?:     string | null;
  secondaryDamageType?: string | null;
  isMelee:              boolean;
  rangeNormal?:         number | null;
  rangeLong?:           number | null;
  aoeType?:             'cone' | 'sphere' | 'cube' | 'line' | 'cylinder' | null;
  aoeSize?:             number | null;
  properties:           string[];
  isSpell:              boolean;
  saveAbility?:         'Str' | 'Dex' | 'Con' | 'Int' | 'Wis' | 'Cha' | null;
  saveDcOverride?:      number | null;
  notes?:               string | null;
  displayOrder?:        number;
}

export interface CustomWeaponPayload {
  name: string;
  category?: string | null;
  damage?: string | null;
  damageType?: string | null;
  rangeNormal?: number | null;
  rangeLong?: number | null;
  properties: string[];
  notes?: string | null;
  displayOrder?: number;
  source?: string;
  sourceRef?: string | null;
  isCustomized?: boolean;
}

export interface AttackProfilePayload extends CustomAttackPayload {
  weaponId?: string | null;
  source?: string;
  sourceRef?: string | null;
  isCustomized?: boolean;
}

export type CombatRuleTrigger = 'attack_roll' | 'damage_roll';
export type CombatRuleCover = 'none' | 'half' | 'three_quarters' | 'total';

export interface CombatRulePredicate {
  attackIds?: string[];
  attackNames?: string[];
  attackSources?: string[];
  damageTypes?: string[];
  attackRange?: 'melee' | 'ranged';
  attackPropertiesAny?: string[];
  attackPropertiesAll?: string[];
  attackPropertiesNone?: string[];
  isSpellAttack?: boolean;
  isWeaponAttack?: boolean;
  targetCover?: CombatRuleCover;
  flanking?: boolean;
  rangedInMelee?: boolean;
  attackerConditionsAny?: string[];
  attackerConditionsAll?: string[];
  attackerConditionsNone?: string[];
  targetConditionsAny?: string[];
  targetConditionsAll?: string[];
  targetConditionsNone?: string[];
  activeFeaturesAny?: string[];
  activeFeaturesAll?: string[];
  activeFeaturesNone?: string[];
  targetIds?: string[];
}

export interface CombatRuleDice {
  count: number;
  faces: number;
}

export interface CombatRuleAttackRollDice extends CombatRuleDice {
  mode: 'add' | 'subtract';
}

export interface CombatRuleEffect {
  advantage?: 'advantage' | 'disadvantage';
  attackBonus?: number;
  attackRollDice?: CombatRuleAttackRollDice;
  targetCoverAcBonus?: number;
  damageBonus?: number;
  extraDice?: CombatRuleDice;
  reason?: string;
}

export interface CombatRulePayload {
  name: string;
  trigger: CombatRuleTrigger;
  predicate: CombatRulePredicate;
  effect: CombatRuleEffect;
  priority?: number;
  active?: boolean;
  notes?: string | null;
}

export interface CharacterCombatConfig {
  weapons: Array<CustomWeaponPayload & { id: string; displayOrder: number }>;
  attackProfiles: Array<AttackProfilePayload & { id: string; displayOrder: number }>;
  rules: Array<CombatRulePayload & { id: string; priority: number; active: boolean }>;
}

export interface CombatRuleReason {
  source: 'condition' | 'transient_effect' | 'rule' | 'override';
  label: string;
  detail?: string;
  ruleId?: string;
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
  getConditions: (campaignId: string, characterId: string) =>
    apiFetch<CharacterConditionPersistent[]>(
      `/campaigns/${campaignId}/characters/${characterId}/conditions`
    ),
  update: (campaignId: string, characterId: string, data: CharacterPatch) =>
    apiFetch<CharacterDetail>(`/campaigns/${campaignId}/characters/${characterId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  sync: (campaignId: string, characterId: string) =>
    apiFetch<CharacterDetail>(`/campaigns/${campaignId}/characters/${characterId}/sync`, { method: 'POST' }),
  assignCompanion: (campaignId: string, characterId: string, assignedUserId: string | null) =>
    apiFetch<{ characterId: string; assignedUserId: string | null; assignedUserName: string | null }>(
      `/campaigns/${campaignId}/characters/${characterId}/companion-assignment`,
      { method: 'PATCH', body: JSON.stringify({ assignedUserId }) }
    ),
  uploadAvatar: (campaignId: string, characterId: string, file: File) => {
    const formData = new FormData();
    formData.append('avatar', file);
    return apiFetch<{ characterId: string; avatarUrl: string }>(
      `/campaigns/${campaignId}/characters/${characterId}/avatar`,
      { method: 'POST', body: formData }
    );
  },
  removeAvatar: (campaignId: string, characterId: string) =>
    apiFetch<void>(`/campaigns/${campaignId}/characters/${characterId}/avatar`, { method: 'DELETE' }),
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

  useInventoryItem: (campaignId: string, characterId: string, itemId: string) =>
    apiFetch<{ eventId: string; summary: string }>(
      `/campaigns/${campaignId}/characters/${characterId}/items/${itemId}/use`,
      { method: 'POST' }
    ),

  // Personal currency
  getCurrency: (campaignId: string, characterId: string) =>
    apiFetch<PersonalCurrency>(`/campaigns/${campaignId}/characters/${characterId}/currency`),
  updateCurrency: (campaignId: string, characterId: string, data: Partial<PersonalCurrency> & { note?: string }) =>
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

  advisor: (
    campaignId: string,
    characterId: string,
    message: string,
    conversationHistory?: Array<{ role: 'user' | 'assistant'; content: string }>
  ) =>
    apiFetch<{ answer: string }>(
      `/campaigns/${campaignId}/characters/${characterId}/advisor`,
      { method: 'POST', body: JSON.stringify({ message, conversationHistory }) }
    ),

  advisorStream: (
    campaignId: string,
    characterId: string,
    message: string,
    conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }> | undefined,
    onEvent: (event: NdjsonEvent) => void,
    options?: { signal?: AbortSignal }
  ) =>
    streamNdjson(
      `/campaigns/${campaignId}/characters/${characterId}/advisor`,
      { message, conversationHistory },
      onEvent,
      options
    ),

  applyAdvisorAction: (
    campaignId: string,
    characterId: string,
    action: AdvisorAction
  ) =>
    apiFetch<AdvisorActionResult>(
      `/campaigns/${campaignId}/characters/${characterId}/advisor/actions/apply`,
      { method: 'POST', body: JSON.stringify({ action }) }
    ),

  // Custom attacks
  createAttack: (campaignId: string, characterId: string, data: CustomAttackPayload) =>
    apiFetch<{ id: string }>(
      `/campaigns/${campaignId}/characters/${characterId}/attacks`,
      { method: 'POST', body: JSON.stringify(data) }
    ),
  updateAttack: (campaignId: string, characterId: string, attackId: string, data: CustomAttackPayload) =>
    apiFetch<void>(
      `/campaigns/${campaignId}/characters/${characterId}/attacks/${attackId}`,
      { method: 'PUT', body: JSON.stringify(data) }
    ),
  deleteAttack: (campaignId: string, characterId: string, attackId: string) =>
    apiFetch<void>(
      `/campaigns/${campaignId}/characters/${characterId}/attacks/${attackId}`,
      { method: 'DELETE' }
    ),
  getCombatConfig: (campaignId: string, characterId: string) =>
    apiFetch<CharacterCombatConfig>(`/campaigns/${campaignId}/characters/${characterId}/combat-config`),
  createWeapon: (campaignId: string, characterId: string, data: CustomWeaponPayload) =>
    apiFetch<{ id: string }>(
      `/campaigns/${campaignId}/characters/${characterId}/weapons`,
      { method: 'POST', body: JSON.stringify(data) }
    ),
  updateWeapon: (campaignId: string, characterId: string, weaponId: string, data: CustomWeaponPayload) =>
    apiFetch<void>(
      `/campaigns/${campaignId}/characters/${characterId}/weapons/${weaponId}`,
      { method: 'PUT', body: JSON.stringify(data) }
    ),
  deleteWeapon: (campaignId: string, characterId: string, weaponId: string) =>
    apiFetch<void>(
      `/campaigns/${campaignId}/characters/${characterId}/weapons/${weaponId}`,
      { method: 'DELETE' }
    ),
  createAttackProfile: (campaignId: string, characterId: string, data: AttackProfilePayload) =>
    apiFetch<{ id: string }>(
      `/campaigns/${campaignId}/characters/${characterId}/attack-profiles`,
      { method: 'POST', body: JSON.stringify(data) }
    ),
  updateAttackProfile: (campaignId: string, characterId: string, profileId: string, data: AttackProfilePayload) =>
    apiFetch<void>(
      `/campaigns/${campaignId}/characters/${characterId}/attack-profiles/${profileId}`,
      { method: 'PUT', body: JSON.stringify(data) }
    ),
  deleteAttackProfile: (campaignId: string, characterId: string, profileId: string) =>
    apiFetch<void>(
      `/campaigns/${campaignId}/characters/${characterId}/attack-profiles/${profileId}`,
      { method: 'DELETE' }
    ),
  createCombatRule: (campaignId: string, characterId: string, data: CombatRulePayload) =>
    apiFetch<{ id: string }>(
      `/campaigns/${campaignId}/characters/${characterId}/combat-rules`,
      { method: 'POST', body: JSON.stringify(data) }
    ),
  updateCombatRule: (campaignId: string, characterId: string, ruleId: string, data: CombatRulePayload) =>
    apiFetch<void>(
      `/campaigns/${campaignId}/characters/${characterId}/combat-rules/${ruleId}`,
      { method: 'PUT', body: JSON.stringify(data) }
    ),
  deleteCombatRule: (campaignId: string, characterId: string, ruleId: string) =>
    apiFetch<void>(
      `/campaigns/${campaignId}/characters/${characterId}/combat-rules/${ruleId}`,
      { method: 'DELETE' }
    ),
  createCustomAction: (campaignId: string, characterId: string, data: CustomActionPayload) =>
    apiFetch<CustomAction>(
      `/campaigns/${campaignId}/characters/${characterId}/custom-actions`,
      { method: 'POST', body: JSON.stringify(data) }
    ),
  updateCustomAction: (campaignId: string, characterId: string, actionId: string, data: CustomActionPayload) =>
    apiFetch<CustomAction>(
      `/campaigns/${campaignId}/characters/${characterId}/custom-actions/${actionId}`,
      { method: 'PUT', body: JSON.stringify(data) }
    ),
  deleteCustomAction: (campaignId: string, characterId: string, actionId: string) =>
    apiFetch<void>(
      `/campaigns/${campaignId}/characters/${characterId}/custom-actions/${actionId}`,
      { method: 'DELETE' }
    ),
};

// ---- Party inventory -------------------------------------------------------
export interface PartyInventoryItem {
  itemId: string;
  name: string;
  quantity: number;
  description?: string | null;
  slug?: string | null;
  source?: string | null;
  addedAt?: string | null;
}

export const partyInventory = {
  list: (campaignId: string) =>
    apiFetch<PartyInventoryItem[]>(`/campaigns/${campaignId}/inventory`),
  transferFrom: (campaignId: string, sourceCampaignId: string, options?: { includeCurrency?: boolean }) =>
    apiFetch<{ itemsMoved: number }>(
      `/campaigns/${campaignId}/inventory/transfer-from/${sourceCampaignId}`,
      { method: 'POST', body: JSON.stringify({ includeCurrency: options?.includeCurrency ?? false }) }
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
  patchSummary: (campaignId: string, sessionId: string, summary: string) =>
    apiFetch<{ sessionId: string; summary: string }>(
      `/campaigns/${campaignId}/sessions/${sessionId}/summary`,
      { method: 'PATCH', body: JSON.stringify({ summary }) }
    ),
  recapStream: (
    campaignId: string,
    sessionId: string,
    onEvent: (event: NdjsonEvent) => void,
    options?: { signal?: AbortSignal; persist?: boolean }
  ) =>
    streamNdjson(
      `/campaigns/${campaignId}/sessions/${sessionId}/recap?persist=${options?.persist === false ? '0' : '1'}`,
      {},
      onEvent,
      options
    ),
  events: (campaignId: string, sessionId: string) =>
    apiFetch<object[]>(`/campaigns/${campaignId}/sessions/${sessionId}/events`),
};

// ---- Structured timeline + world tools (Phase 2+ routes) ---------------------

export interface TimelineEventRef {
  entityType: string;
  entityId: string | null;
  label: string | null;
}

export interface TimelineListRow {
  eventId: string;
  sessionId: string | null;
  sceneId: string | null;
  category: string;
  eventType: string;
  visibility: string;
  originatedVia: string;
  summary: string;
  eventData: Record<string, unknown>;
  occurredAt: string;
  refs: TimelineEventRef[];
}

export interface LocationDetailRow {
  detailId: string;
  locationId: string;
  name: string;
  visibleSummary: string | null;
  hiddenDescription: string | null;
  skill: string | null;
  dc: number | null;
  revealed: boolean;
  revealedAt: string | null;
  revealedByEventId: string | null;
  questId: string | null;
  orderIndex: number;
}

export interface InteractionSceneRow {
  sceneId: string;
  campaignId: string;
  sessionId: string | null;
  locationId: string | null;
  name: string;
  status: string;
  startedAt: string;
  endedAt: string | null;
  finalSummary: string | null;
}

export interface SkillCheckRequestRow {
  requestId: string;
  sessionId: string | null;
  requesterUserId: string;
  targetKind: string;
  targetId: string | null;
  skill: string;
  note: string | null;
  status: string;
  dc: number | null;
  groupCheck: boolean;
  createdAt: string;
  resolvedAt: string | null;
}

export interface SkillCheckResultRow {
  characterId: string;
  characterName: string;
  total: number;
  d20: number;
  passed: boolean;
  submittedAt: string;
}

export interface SkillCheckRequestDetail {
  request: SkillCheckRequestRow;
  results: SkillCheckResultRow[];
}

export interface DmNarrationDraftRow {
  id: string;
  campaignId: string;
  dmUserId: string;
  sessionId: string | null;
  sceneId: string | null;
  status: string;
  chatHistory: unknown;
  askHistory: unknown;
  createdAt: string;
  appliedAt: string | null;
}

export interface DmDraftProposalRow {
  id: string;
  kind: string;
  payload: unknown;
  summary: string;
  proposedRefs: unknown;
  unresolvedRefs: unknown;
  orderIndex: number;
  status: string;
  error: string | null;
  createdAt: string;
}

export interface PartyPassiveRow {
  characterId: string;
  name: string;
  inspiration: boolean;
  passive: {
    perception: number;
    investigation: number;
    insight: number;
  };
}

export const timeline = {
  list: (
    campaignId: string,
    params?: {
      category?: 'combat' | 'adventuring' | 'interaction';
      entityType?: string;
      entityId?: string;
      sessionId?: string;
      sceneId?: string;
      cursor?: string;
      limit?: number;
    }
  ) => {
    const q = new URLSearchParams();
    if (params?.category) q.set('category', params.category);
    if (params?.entityType && params?.entityId) {
      q.set('entityType', params.entityType);
      q.set('entityId', params.entityId);
    }
    if (params?.sessionId) q.set('sessionId', params.sessionId);
    if (params?.sceneId) q.set('sceneId', params.sceneId);
    if (params?.cursor) q.set('cursor', params.cursor);
    if (params?.limit != null) q.set('limit', String(params.limit));
    const suffix = q.toString() ? `?${q.toString()}` : '';
    return apiFetch<TimelineListRow[]>(`/campaigns/${campaignId}/timeline${suffix}`);
  },
  patch: (
    campaignId: string,
    eventId: string,
    data: { summary?: string; visibility?: 'public' | 'dm_only'; category?: 'combat' | 'adventuring' | 'interaction' }
  ) =>
    apiFetch<{ eventId: string; category: string; visibility: string; summary: string }>(
      `/campaigns/${campaignId}/timeline/${eventId}`,
      { method: 'PATCH', body: JSON.stringify(data) }
    ),
  delete: (campaignId: string, eventId: string) =>
    apiFetch<void>(`/campaigns/${campaignId}/timeline/${eventId}`, { method: 'DELETE' }),
};

export const locationDetails = {
  list: (campaignId: string, locationId: string) =>
    apiFetch<LocationDetailRow[]>(`/campaigns/${campaignId}/locations/${locationId}/details`),
  create: (
    campaignId: string,
    locationId: string,
    data: {
      name: string;
      visibleSummary?: string;
      hiddenDescription?: string;
      skill?: string;
      dc?: number | null;
      questId?: string | null;
    }
  ) =>
    apiFetch<{ detailId: string; eventId: string }>(
      `/campaigns/${campaignId}/locations/${locationId}/details`,
      { method: 'POST', body: JSON.stringify(data) }
    ),
  update: (
    campaignId: string,
    locationId: string,
    detailId: string,
    data: Partial<{
      name: string;
      visibleSummary: string;
      hiddenDescription: string;
      skill: string | null;
      dc: number | null;
      questId: string | null;
      revealed: boolean;
    }>
  ) =>
    apiFetch<LocationDetailRow>(
      `/campaigns/${campaignId}/locations/${locationId}/details/${detailId}`,
      { method: 'PATCH', body: JSON.stringify(data) }
    ),
  delete: (campaignId: string, locationId: string, detailId: string) =>
    apiFetch<void>(
      `/campaigns/${campaignId}/locations/${locationId}/details/${detailId}`,
      { method: 'DELETE' }
    ),
  reveal: (campaignId: string, locationId: string, detailId: string) =>
    apiFetch<{ detailId: string; eventId: string }>(
      `/campaigns/${campaignId}/locations/${locationId}/details/${detailId}/reveal`,
      { method: 'POST' }
    ),
};

export interface InteractionSceneParticipantRow {
  participantType: 'character' | 'npc';
  participantId: string;
  name: string;
}

export const interactionScenes = {
  list: (campaignId: string) =>
    apiFetch<InteractionSceneRow[]>(`/campaigns/${campaignId}/interaction-scenes`),
  get: (campaignId: string, sceneId: string) =>
    apiFetch<{ scene: InteractionSceneRow; participants: InteractionSceneParticipantRow[] }>(
      `/campaigns/${campaignId}/interaction-scenes/${sceneId}`
    ),
  create: (
    campaignId: string,
    data: {
      sessionId?: string;
      locationId?: string;
      name: string;
      participants?: Array<{ participantType: 'character' | 'npc'; participantId: string }>;
    }
  ) =>
    apiFetch<{ sceneId: string }>(`/campaigns/${campaignId}/interaction-scenes`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  addNote: (campaignId: string, sceneId: string, note: string) =>
    apiFetch<{ sceneId: string; eventId: string }>(
      `/campaigns/${campaignId}/interaction-scenes/${sceneId}/note`,
      { method: 'POST', body: JSON.stringify({ note }) }
    ),
  end: (campaignId: string, sceneId: string, finalSummary?: string) =>
    apiFetch<{ sceneId: string; eventId: string }>(
      `/campaigns/${campaignId}/interaction-scenes/${sceneId}/end`,
      {
        method: 'POST',
        body: JSON.stringify({
          ...(finalSummary !== undefined && finalSummary.trim() !== ''
            ? { finalSummary: finalSummary.trim() }
            : {}),
        }),
      }
    ),
  updateParticipants: (
    campaignId: string,
    sceneId: string,
    data: {
      add?: Array<{ participantType: 'character' | 'npc'; participantId: string }>;
      remove?: Array<{ participantType: 'character' | 'npc'; participantId: string }>;
    }
  ) =>
    apiFetch<void>(`/campaigns/${campaignId}/interaction-scenes/${sceneId}/participants`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
};

export const skillCheckRequests = {
  list: (campaignId: string, status?: 'pending' | 'running' | 'resolved' | 'dismissed') => {
    const q = status ? `?status=${encodeURIComponent(status)}` : '';
    return apiFetch<SkillCheckRequestRow[]>(`/campaigns/${campaignId}/skill-check-requests${q}`);
  },
  get: (campaignId: string, requestId: string) =>
    apiFetch<SkillCheckRequestDetail>(`/campaigns/${campaignId}/skill-check-requests/${requestId}`),
  create: (
    campaignId: string,
    data: {
      sessionId?: string;
      targetKind: 'location_detail' | 'scene' | 'free';
      targetId?: string;
      skill: string;
      note?: string;
    }
  ) =>
    apiFetch<{ requestId: string }>(`/campaigns/${campaignId}/skill-check-requests`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  run: (
    campaignId: string,
    requestId: string,
    data: {
      dc: number;
      characterIds: string[];
      groupCheck?: boolean;
      /** Server resolves using passive scores — no dice prompts (Perception / Investigation / Insight only). */
      resolveWithPassives?: boolean;
      advantage?: 'none' | 'advantage' | 'disadvantage';
    }
  ) =>
    apiFetch<{
      requestId: string;
      dc: number;
      groupCheck: boolean;
      targets: string[];
    }>(`/campaigns/${campaignId}/skill-check-requests/${requestId}/run`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  submitResult: (
    campaignId: string,
    requestId: string,
    data: {
      characterId: string;
      total: number;
      d20: number;
      d20FaceValue2?: number;
      spendInspiration?: boolean;
      advantage?: 'none' | 'advantage' | 'disadvantage';
    }
  ) =>
    apiFetch<{
      requestId: string;
      characterId: string;
      passed: boolean;
      total?: number;
      d20?: number;
      inspirationUsed?: boolean;
      inspirationD20?: number | null;
    }>(
      `/campaigns/${campaignId}/skill-check-requests/${requestId}/results`,
      { method: 'POST', body: JSON.stringify(data) }
    ),
  compileReveal: (
    campaignId: string,
    requestId: string,
    data: {
      revealDetailIds?: string[];
      narration?: string;
      grantInspirationCharacterIds?: string[];
    }
  ) =>
    apiFetch<{
      requestId: string;
      groupCheck: boolean;
      success: boolean;
      revealedDetailIds: string[];
    }>(`/campaigns/${campaignId}/skill-check-requests/${requestId}/compile-reveal`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
};

export const dmAdjust = {
  apply: (campaignId: string, kind: string, payload: Record<string, unknown>) =>
    apiFetch<{ eventId: string; eventType: string; resultId: string | null }>(
      `/campaigns/${campaignId}/adjust`,
      { method: 'POST', body: JSON.stringify({ kind, payload }) }
    ),
};

export const party = {
  passives: (campaignId: string) => apiFetch<PartyPassiveRow[]>(`/campaigns/${campaignId}/party/passives`),
};

export const dmAi = {
  askStream: (
    campaignId: string,
    message: string,
    conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }> | undefined,
    onEvent: (event: NdjsonEvent) => void,
    options?: { signal?: AbortSignal }
  ) =>
    streamNdjson(
      `/campaigns/${campaignId}/dm-ai/ask`,
      { message, conversationHistory },
      onEvent,
      options
    ),
  narrateStream: (
    campaignId: string,
    message: string,
    conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }> | undefined,
    onEvent: (event: NdjsonEvent) => void,
    options?: { signal?: AbortSignal; sessionId?: string; sceneId?: string | null }
  ) => {
    const body: Record<string, unknown> = { message, conversationHistory };
    if (options?.sessionId !== undefined) body.sessionId = options.sessionId;
    if (options?.sceneId !== undefined) body.sceneId = options.sceneId;
    return streamNdjson(
      `/campaigns/${campaignId}/dm-ai/narrate`,
      body,
      onEvent,
      { signal: options?.signal }
    );
  },
  listDrafts: (campaignId: string) =>
    apiFetch<{ draft: DmNarrationDraftRow | null; proposals: DmDraftProposalRow[] }>(
      `/campaigns/${campaignId}/dm-ai/drafts`
    ),
  getDraft: (campaignId: string, draftId: string) =>
    apiFetch<{ draft: DmNarrationDraftRow; proposals: DmDraftProposalRow[] }>(
      `/campaigns/${campaignId}/dm-ai/drafts/${draftId}`
    ),
  createDraft: (
    campaignId: string,
    body?: { sessionId?: string; sceneId?: string | null }
  ) =>
    apiFetch<{ id: string; sessionId: string | null; sceneId: string | null }>(
      `/campaigns/${campaignId}/dm-ai/drafts`,
      {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      }
    ),
  discardDraft: (campaignId: string, draftId: string) =>
    apiFetch<void>(`/campaigns/${campaignId}/dm-ai/drafts/${draftId}`, { method: 'DELETE' }),
  /** Clear persisted Table log chat and dismiss pending/edited proposals (same draft id). */
  clearTableLog: (campaignId: string, draftId: string) =>
    apiFetch<void>(
      `/campaigns/${campaignId}/dm-ai/drafts/${draftId}/clear-table-log`,
      { method: 'POST' }
    ),
  /** Clear persisted Ask chat history only. */
  clearAsk: (campaignId: string, draftId: string) =>
    apiFetch<void>(
      `/campaigns/${campaignId}/dm-ai/drafts/${draftId}/clear-ask`,
      { method: 'POST' }
    ),
  patchProposal: (
    campaignId: string,
    draftId: string,
    proposalId: string,
    data: { payload?: unknown; summary?: string }
  ) =>
    apiFetch<unknown>(
      `/campaigns/${campaignId}/dm-ai/drafts/${draftId}/proposals/${proposalId}`,
      { method: 'PATCH', body: JSON.stringify(data) }
    ),
  dismissProposal: (campaignId: string, draftId: string, proposalId: string) =>
    apiFetch<void>(
      `/campaigns/${campaignId}/dm-ai/drafts/${draftId}/proposals/${proposalId}`,
      { method: 'DELETE' }
    ),
  applyDraft: (campaignId: string, draftId: string) =>
    apiFetch<{ draftId: string; outcomes: unknown }>(
      `/campaigns/${campaignId}/dm-ai/drafts/${draftId}/apply`,
      { method: 'POST' }
    ),
  reorderProposals: (campaignId: string, draftId: string, proposalIds: string[]) =>
    apiFetch<void>(`/campaigns/${campaignId}/dm-ai/drafts/${draftId}/proposal-order`, {
      method: 'PATCH',
      body: JSON.stringify({ proposalIds }),
    }),
  worldBuildStream: (
    campaignId: string,
    message: string,
    conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }>,
    entityHint: 'location' | 'npc' | 'location_detail' | undefined,
    onEvent: (event: NdjsonEvent) => void,
    options?: { signal?: AbortSignal }
  ) =>
    streamNdjson(
      `/campaigns/${campaignId}/dm-ai/build`,
      { message, conversationHistory, entityHint },
      onEvent,
      options
    ),
  worldBuildApply: (
    campaignId: string,
    kind: 'location' | 'npc' | 'location_detail',
    payload: Record<string, unknown>
  ) =>
    apiFetch<{ id: string; name: string }>(
      `/campaigns/${campaignId}/dm-ai/build/apply`,
      { method: 'POST', body: JSON.stringify({ kind, payload }) }
    ),
};

// ---- Player AI --------------------------------------------------------------
export const playerAi = {
  chatStream: (
    campaignId: string,
    message: string,
    conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }> | undefined,
    onEvent: (event: NdjsonEvent) => void,
    options?: { signal?: AbortSignal }
  ) =>
    streamNdjson(
      `/campaigns/${campaignId}/player-ai/chat`,
      { message, conversationHistory },
      onEvent,
      { signal: options?.signal }
    ),

  logTimelineEntry: (
    campaignId: string,
    body: { summary: string; category: 'combat' | 'adventuring' | 'interaction' }
  ) =>
    apiFetch<{
      eventId: string;
      summary: string;
      category: string;
      occurredAt: string;
    }>(`/campaigns/${campaignId}/player-ai/log`, {
      method: 'POST',
      body: JSON.stringify(body),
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
export interface NpcDispositionRow {
  characterId: string | null;
  characterName: string | null;
  disposition: string;
  updatedAt: string;
}

export interface Npc {
  npcId: string; name: string; status: string;
  factionId: string | null; locationId: string | null;
  statBlockSource?: 'srd' | 'saved_enemy' | null;
  statBlockRef?: string | null;
  hasStatBlock?: boolean;
  /** DM-only roster hint from stat block (e.g. "AC 15 · HP 12/40"). */
  combatBrief?: string | null;
  /** Visible lines for viewer: party + PCs (DM sees all). */
  dispositionSummary?: string | null;
  showInWorldRoster?: boolean;
  travelsWithParty?: boolean;
  linkedCharacterId?: string | null;
}

export interface NpcStatBlockRef {
  source: 'srd' | 'saved_enemy' | null;
  ref: string | null;
  profile?: Record<string, unknown> | null;
}

export const npcs = {
  list: (campaignId: string) => apiFetch<Npc[]>(`/campaigns/${campaignId}/npcs`),
  create: (campaignId: string, data: object) =>
    apiFetch<Npc>(`/campaigns/${campaignId}/npcs`, { method: 'POST', body: JSON.stringify(data) }),
  get: (campaignId: string, npcId: string) =>
    apiFetch<
      Npc & {
        description: string | null;
        notes: string | null;
        dmNotes?: string | null;
        dispositions?: NpcDispositionRow[];
        statBlockProfile?: Record<string, unknown> | null;
        hasStatBlock?: boolean;
      }
    >(`/campaigns/${campaignId}/npcs/${npcId}`),
  update: (campaignId: string, npcId: string, data: object) =>
    apiFetch<Npc>(`/campaigns/${campaignId}/npcs/${npcId}`, {
      method: 'PATCH', body: JSON.stringify(data),
    }),
  promoteToParty: (campaignId: string, npcId: string, assignedUserId?: string | null) =>
    apiFetch<Character>(`/campaigns/${campaignId}/npcs/${npcId}/promote-to-party`, {
      method: 'POST',
      body: JSON.stringify({ assignedUserId: assignedUserId ?? null }),
    }),
  delete: (campaignId: string, npcId: string) =>
    apiFetch<void>(`/campaigns/${campaignId}/npcs/${npcId}`, { method: 'DELETE' }),
};

// ---- Locations --------------------------------------------------------------
export interface Location {
  locationId: string; name: string;
  parentLocationId: string | null;
  isCurrentPartyLocation: boolean;
  showInWorldRoster?: boolean;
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
  setCurrent: (campaignId: string, locationId: string) =>
    apiFetch<{ locationId: string; eventId: string }>(
      `/campaigns/${campaignId}/locations/${locationId}/set-current`,
      { method: 'POST' }
    ),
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
  damageDice?: number[];
  damageTotal?: number;
  damageBonus?: number;
  damageType?: string;
  attackBonus?: number;
  advantage?: 'none' | 'advantage' | 'disadvantage';
  skipFeatureBonuses?: boolean;
}

export interface AttackResult {
  hit: boolean;
  critical?: boolean;
  d20: number;
  attackTotal: number;
  targetAc: number | null;
  awaitingDamage?: boolean;
  inspirationUsed?: boolean;
  inspirationD20?: number | null;
  rawDamage?: number;
  finalDamage?: number;
  damageType?: string | null;
  hpCurrent?: number;
  hpTemp?: number;
}

export interface SavedEnemy {
  enemyId: string;
  name: string;
  hpMax: number;
  ac: number;
  initiativeModifier: number;
  speed?: string | null;
  creatureType?: string | null;
  cr?: string | null;
  damageResistances: string[];
  damageImmunities: string[];
  damageVulnerabilities: string[];
  legendaryResistance: number;
  profile?: Record<string, unknown>;
  perceptionDc?: number | null;
  createdAt: string;
  updatedAt: string;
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
  setInitiative: (
    campaignId: string,
    encounterId: string,
    combatantId: string,
    payload: { d20: number; modifier?: number } | { initiative: number },
  ) =>
    apiFetch<{
      combatantId: string;
      initiative: number;
      d20: number | null;
      modifier: number;
      phaseChanged: boolean;
      currentTurnCombatantId: string | null;
      inspirationUsed?: boolean;
      inspirationD20?: number | null;
    }>(
      `/campaigns/${campaignId}/encounters/${encounterId}/combatants/${combatantId}/initiative`,
      { method: 'PATCH', body: JSON.stringify(payload) }
    ),
  promptInitiativeAll: (campaignId: string, encounterId: string) =>
    apiFetch<{ encounterId: string; sent: number; targets: number }>(
      `/campaigns/${campaignId}/encounters/${encounterId}/initiative/prompt-all`,
      { method: 'POST' }
    ),
  promptInitiativeEnemies: (campaignId: string, encounterId: string) =>
    apiFetch<{ encounterId: string; sent: number; targets: number }>(
      `/campaigns/${campaignId}/encounters/${encounterId}/initiative/prompt-enemies`,
      { method: 'POST' }
    ),
  submitInitiativeBulk: (
    campaignId: string,
    encounterId: string,
    rolls: Array<{ combatantId: string; d20?: number; initiative?: number }>,
  ) =>
    apiFetch<{
      applied: Array<{ combatantId: string; initiative: number; d20: number | null; modifier: number }>;
      phaseChanged: boolean;
      currentTurnCombatantId: string | null;
    }>(
      `/campaigns/${campaignId}/encounters/${encounterId}/initiative/bulk`,
      { method: 'POST', body: JSON.stringify({ rolls }) }
    ),
  useItem: (
    campaignId: string,
    encounterId: string,
    combatantId: string,
    data: {
      partyItemId?: string;
      characterItemName?: string;
      healingDice?: number[];
      targetCombatantId?: string;
      isHealing?: boolean;
    },
  ) =>
    apiFetch<{
      consumed: string;
      healed: number;
      hp: { hpCurrent: number | null; hpMax: number | null; hpTemp: number | null } | null;
    }>(
      `/campaigns/${campaignId}/encounters/${encounterId}/combatants/${combatantId}/use-item`,
      { method: 'POST', body: JSON.stringify(data) }
    ),
  castSpell: (
    campaignId: string,
    encounterId: string,
    combatantId: string,
    data: {
      spellName: string;
      slotLevel: number;
      actionSlot?: 'action' | 'bonus_action';
      targetIds?: string[];
      d20FaceValues?: number[];
      damageDice?: number[];
      targetSaves?: Array<{ targetId: string; roll: number; modifier?: number }>;
      healingDice?: number[];
      useConcentration?: boolean;
      manualDamage?: { total: number; damageType: string; savedTargetIds?: string[]; halfOnSave?: boolean };
      manualHeal?: { total: number };
    },
  ) =>
    apiFetch<{
      spellName: string;
      slotLevel: number;
      resolver: string;
      outcomes: Array<{ targetId: string; hit?: boolean; saved?: boolean; damage?: number; healed?: number; critical?: boolean }>;
    }>(
      `/campaigns/${campaignId}/encounters/${encounterId}/combatants/${combatantId}/cast-spell`,
      { method: 'POST', body: JSON.stringify(data) }
    ),
  useCustomAction: (
    campaignId: string,
    encounterId: string,
    combatantId: string,
    actionId: string,
    data: {
      targets?: Array<{ targetId: string; saved?: boolean }>;
      damageTotal?: number;
      damageType?: string;
      healTotal?: number;
      slotLevel?: number;
    } = {},
  ) =>
    apiFetch<CustomActionUseResult>(
      `/campaigns/${campaignId}/encounters/${encounterId}/combatants/${combatantId}/custom-actions/${actionId}/use`,
      { method: 'POST', body: JSON.stringify(data) }
    ),
  nextTurn: (campaignId: string, encounterId: string) =>
    apiFetch<object>(`/campaigns/${campaignId}/encounters/${encounterId}/turn/next`, { method: 'POST' }),
  logTurnAction: (
    campaignId: string,
    encounterId: string,
    combatantId: string,
    data: {
      actionSlot: 'action' | 'bonus_action' | 'reaction' | 'movement' | 'free' | 'legendary';
      actionKind: string;
      payload?: Record<string, unknown>;
      movementFt?: number;
    }
  ) =>
    apiFetch<{ combatantId: string; actionSlot: string; actionKind: string }>(
      `/campaigns/${campaignId}/encounters/${encounterId}/combatants/${combatantId}/turn-action`,
      { method: 'POST', body: JSON.stringify(data) }
    ),
  updateHp: (campaignId: string, encounterId: string, combatantId: string,
             data: { hpCurrent?: number; hpTemp?: number; hpMax?: number }) =>
    apiFetch<object>(
      `/campaigns/${campaignId}/encounters/${encounterId}/combatants/${combatantId}/hp`,
      { method: 'PATCH', body: JSON.stringify(data) }
    ),
  updateCombatantStats: (
    campaignId: string,
    encounterId: string,
    combatantId: string,
    data: {
      ac?: number;
      hpMax?: number;
      initiativeModifier?: number;
      perceptionDc?: number;
      damageResistances?: string[];
      damageImmunities?: string[];
      damageVulnerabilities?: string[];
      profilePatch?: Record<string, unknown>;
    }
  ) =>
    apiFetch<object>(
      `/campaigns/${campaignId}/encounters/${encounterId}/combatants/${combatantId}/stats`,
      { method: 'PATCH', body: JSON.stringify(data) }
    ),
  setAcVisibility: (
    campaignId: string,
    encounterId: string,
    combatantId: string,
    acVisible: boolean
  ) =>
    apiFetch<{ combatantId: string; acVisible: boolean }>(
      `/campaigns/${campaignId}/encounters/${encounterId}/combatants/${combatantId}/ac-visibility`,
      { method: 'PATCH', body: JSON.stringify({ acVisible }) }
    ),
  perceptionPrompt: (
    campaignId: string,
    encounterId: string,
    combatantId: string,
    data: { userIds: string[]; dc?: number }
  ) =>
    apiFetch<{ encounterId: string; combatantId: string; userIds: string[]; dc: number }>(
      `/campaigns/${campaignId}/encounters/${encounterId}/combatants/${combatantId}/perception-prompt`,
      { method: 'POST', body: JSON.stringify(data) }
    ),
  perceptionCheck: (
    campaignId: string,
    encounterId: string,
    combatantId: string,
    roll: number
  ) =>
    apiFetch<{
      success: boolean;
      dc: number;
      total: number;
      inspirationUsed?: boolean;
      inspirationD20?: number | null;
    }>(
      `/campaigns/${campaignId}/encounters/${encounterId}/combatants/${combatantId}/perception-check`,
      { method: 'POST', body: JSON.stringify({ roll }) }
    ),
  attack: (campaignId: string, encounterId: string, data: AttackRequest) =>
    apiFetch<AttackResult>(`/campaigns/${campaignId}/encounters/${encounterId}/attacks`, {
      method: 'POST', body: JSON.stringify(data),
    }),
  attackFromSheet: (
    campaignId: string,
    encounterId: string,
    data: {
      attackerId: string;
      targetId: string;
      attackId?: string;
      attackName?: string;
      d20FaceValue: number;
      d20FaceValue2?: number;
      // Omit to get a phase-1 (to-hit only) response that tells the client
      // what damage dice to roll next. Provide to apply damage (phase-2).
      damageDice?: number[];
      advantageOverride?: 'none' | 'advantage' | 'disadvantage';
      attackRange?: 'melee' | 'ranged';
      targetCover?: CombatRuleCover;
      flanking?: boolean;
      rangedInMelee?: boolean;
      attackRollDiceFaces?: number[];
    }
  ) =>
    apiFetch<{
      phase: 'to_hit' | 'resolved';
      hit: boolean;
      critical?: boolean;
      d20: number;
      attackTotal: number;
      targetAc: number | null;
      targetEffectiveAc?: number | null;
      advantage: 'none' | 'advantage' | 'disadvantage';
      attackId?: string;
      attackName: string;
      damageType?: string | null;
      modifierReasons?: {
        advantage: CombatRuleReason[];
        disadvantage: CombatRuleReason[];
        attackBonus: CombatRuleReason[];
        attackRollDice?: CombatRuleReason[];
        targetCover?: CombatRuleReason[];
        damageBonus: CombatRuleReason[];
      };
      attackRollDice?: Array<{
        faces: number;
        value: number;
        mode: 'add' | 'subtract';
        source?: string;
        ruleId?: string;
      }>;
      attackRollDiceTotal?: number;
      targetCoverAcBonus?: number;
      // Present on phase === 'to_hit' with hit === true so the client knows
      // how many dice of what size to prompt the user to roll.
      damageSpec?: string;
      damageDiceCount?: number;
      damageDiceSides?: number;
      damageBonus?: number;
      featureExtraDice?: Array<{ count: number; faces: number; source?: string; ruleId?: string }>;
      // Present on phase === 'resolved' with hit === true.
      finalDamage?: number;
      hpCurrent?: number;
      hpTemp?: number;
      inspirationUsed?: boolean;
      inspirationD20?: number | null;
    }>(`/campaigns/${campaignId}/encounters/${encounterId}/attacks/from-sheet`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  addEngagement: (
    campaignId: string,
    encounterId: string,
    data: { combatantA: string; combatantB: string; oneWay?: boolean }
  ) =>
    apiFetch<{ encounterId: string; combatantA: string; combatantB: string }>(
      `/campaigns/${campaignId}/encounters/${encounterId}/engagements`,
      { method: 'POST', body: JSON.stringify(data) }
    ),
  removeEngagement: (
    campaignId: string,
    encounterId: string,
    data: { combatantA: string; combatantB: string }
  ) =>
    apiFetch<void>(
      `/campaigns/${campaignId}/encounters/${encounterId}/engagements`,
      { method: 'DELETE', body: JSON.stringify(data) }
    ),
  resolveOpportunity: (
    campaignId: string,
    encounterId: string,
    data: { threatenerId: string; moverId: string; accepted: boolean }
  ) =>
    apiFetch<{ threatenerId: string; moverId: string; accepted: boolean }>(
      `/campaigns/${campaignId}/encounters/${encounterId}/opportunity-resolve`,
      { method: 'POST', body: JSON.stringify(data) }
    ),
  deathSave: (campaignId: string, encounterId: string, combatantId: string, roll: number) =>
    apiFetch<{
      successes: number;
      failures: number;
      isStable: boolean;
      isDead: boolean;
      hpCurrent: number | null;
      roll?: number;
      inspirationUsed?: boolean;
      inspirationD20?: number | null;
    }>(
      `/campaigns/${campaignId}/encounters/${encounterId}/combatants/${combatantId}/death-save`,
      { method: 'POST', body: JSON.stringify({ roll }) }
    ),
  concentrationSave: (campaignId: string, encounterId: string, combatantId: string, roll: number) =>
    apiFetch<{
      saved: boolean;
      dc: number;
      totalWithModifier: number;
      spellName: string | null;
      concentrationDropped: boolean;
      d20?: number;
      inspirationUsed?: boolean;
      inspirationD20?: number | null;
    }>(
      `/campaigns/${campaignId}/encounters/${encounterId}/combatants/${combatantId}/concentration-save`,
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
  activateFeature: (
    campaignId: string,
    encounterId: string,
    combatantId: string,
    data: { featureSlug: string; markedTargetId?: string; healingDice?: number[] }
  ) =>
    apiFetch<{
      featureSlug: string;
      featureName: string;
      isActive: boolean;
      usesRemaining: number;
      hpCurrent?: number;
      flags?: string[];
    }>(
      `/campaigns/${campaignId}/encounters/${encounterId}/combatants/${combatantId}/activate-feature`,
      { method: 'POST', body: JSON.stringify(data) }
    ),
  deactivateFeature: (
    campaignId: string,
    encounterId: string,
    combatantId: string,
    featureSlug: string,
  ) =>
    apiFetch<void>(
      `/campaigns/${campaignId}/encounters/${encounterId}/combatants/${combatantId}/active-features/${encodeURIComponent(featureSlug)}`,
      { method: 'DELETE' }
    ),
};

// ---- Saved Enemies ----------------------------------------------------------
export const enemies = {
  list: (campaignId: string) =>
    apiFetch<SavedEnemy[]>(`/campaigns/${campaignId}/enemies`),
  create: (campaignId: string, data: Omit<SavedEnemy, 'enemyId' | 'createdAt' | 'updatedAt'>) =>
    apiFetch<SavedEnemy>(`/campaigns/${campaignId}/enemies`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  update: (
    campaignId: string,
    enemyId: string,
    data: Partial<Omit<SavedEnemy, 'enemyId' | 'createdAt' | 'updatedAt'>>
  ) =>
    apiFetch<SavedEnemy>(`/campaigns/${campaignId}/enemies/${enemyId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  remove: (campaignId: string, enemyId: string) =>
    apiFetch<void>(`/campaigns/${campaignId}/enemies/${enemyId}`, { method: 'DELETE' }),
};

// ---- Combat Stats -----------------------------------------------------------
export const combatStats = {
  encounter: (campaignId: string, encounterId: string) =>
    apiFetch<object>(`/campaigns/${campaignId}/stats/encounters/${encounterId}/stats`),
  session: (campaignId: string, sessionId: string) =>
    apiFetch<object>(`/campaigns/${campaignId}/stats/session/${sessionId}`),
  campaign: (campaignId: string) =>
    apiFetch<object>(`/campaigns/${campaignId}/stats`),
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
  arcaneRecovery: (
    campaignId: string,
    data: { characterId: string; slots: Record<string, number> }
  ) =>
    apiFetch<{ spellSlots: Record<string, number>; arcaneRecoveryUsed: boolean }>(
      `/campaigns/${campaignId}/rest/arcane-recovery`,
      { method: 'POST', body: JSON.stringify(data) }
    ),
};

// ---- Rules ------------------------------------------------------------------
export const rules = {
  search: (q: string) => apiFetch<{ results: object[] }>(`/rules/search?q=${encodeURIComponent(q)}`),
  monstersSearch: (q: string) =>
    apiFetch<{ results: object[] }>(`/rules/search/monsters?q=${encodeURIComponent(q)}`),
  // Searches SRD equipment + magic items by name and returns normalized item
  // configs the add-item form can prefill from.
  itemsSearch: (q: string, limit?: number) =>
    apiFetch<{ results: ItemSearchResult[] }>(
      `/rules/items/search?q=${encodeURIComponent(q)}${limit ? `&limit=${limit}` : ''}`
    ),
  spells: (params?: { level?: number; class?: string; school?: string }) =>
    apiFetch<object>(`/rules/spells?${new URLSearchParams(params as Record<string, string>)}`),
  spell: (slug: string) => apiFetch<object>(`/rules/spells/${slug}`),
  conditions: () => apiFetch<object>('/rules/conditions'),
  condition: (slug: string) => apiFetch<object>(`/rules/conditions/${slug}`),
  feats: () => apiFetch<object>('/rules/feats'),
  feat: (slug: string) => apiFetch<object>(`/rules/feats/${slug}`),
  enrich: (data: {
    text: string;
    entityTypes?: string[];
    k?: number;
  }) =>
    apiFetch<{
      matches: Array<{ title: string; text: string; source: string; entityType: string; score: number }>;
    }>('/rules/enrich', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
};

// ---------------------------------------------------------------------------
// Spell resolver types (mirrors backend/src/services/spellResolvers.ts)
// ---------------------------------------------------------------------------

export interface DiceSpec {
  count: number;
  faces: number;
  bonus?: number;
  addsSpellMod?: boolean;
}

export type SpellResolverData =
  | { kind: 'narration_only' }
  | {
      kind: 'attack_roll';
      damageType: string;
      diceBySlot?: Record<string, DiceSpec>;
      diceByCharLevel?: Record<string, DiceSpec>;
    }
  | {
      kind: 'save_half' | 'save_none';
      save: string;
      damageType: string;
      diceBySlot?: Record<string, DiceSpec>;
      diceByCharLevel?: Record<string, DiceSpec>;
    }
  | {
      kind: 'auto_hit';
      damageType: string;
      dicePerDart: DiceSpec;
      dartsPerSlot?: Record<string, number>;
    }
  | {
      kind: 'heal';
      diceBySlot: Record<string, DiceSpec>;
      addsSpellMod: boolean;
    };

export interface SpellInfo {
  name: string;
  index: string;
  castingTime: string;
  concentration: boolean;
  resolver: SpellResolverData;
}

export const spells = {
  getResolvers: (names: string[]) => {
    const params = names.map((n) => `names[]=${encodeURIComponent(n)}`).join('&');
    return apiFetch<SpellInfo[]>(`/spells/resolver?${params}`);
  },
};
