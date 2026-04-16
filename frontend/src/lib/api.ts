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
export const characters = {
  list: (campaignId: string) => apiFetch<Character[]>(`/campaigns/${campaignId}/characters`),
  create: (campaignId: string, data: object) =>
    apiFetch<Character>(`/campaigns/${campaignId}/characters`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  get: (campaignId: string, characterId: string) =>
    apiFetch<object>(`/campaigns/${campaignId}/characters/${characterId}`),
  sync: (campaignId: string, characterId: string) =>
    apiFetch<object>(`/campaigns/${campaignId}/characters/${characterId}/sync`, { method: 'POST' }),
  updateResources: (campaignId: string, characterId: string, data: object) =>
    apiFetch<object>(`/campaigns/${campaignId}/characters/${characterId}/resources`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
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
