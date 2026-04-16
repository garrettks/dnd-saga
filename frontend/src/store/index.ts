import { create } from 'zustand';

// ---- Types ------------------------------------------------------------------

export interface CurrentUser {
  userId: string;
  email: string;
  displayName: string;
}

export type CampaignMode = 'exploration' | 'combat' | 'rest';
export type WsStatus = 'connected' | 'connecting' | 'disconnected';

export interface DicePrompt {
  type: 'attack' | 'damage' | 'check' | 'save' | 'initiative' | 'custom';
  label: string;
  dice: string;           // e.g. "1d20+5"
  advantage?: 'none' | 'advantage' | 'disadvantage';
  encounterId?: string;
  combatantId?: string;
  targetId?: string;
  meta?: Record<string, unknown>;
}

// ---- Store shape (locked after Phase 1) -------------------------------------

interface DndStore {
  // Auth
  currentUser: CurrentUser | null;
  token: string | null;
  setUser: (user: CurrentUser, token: string) => void;
  clearUser: () => void;

  // Campaign context
  activeCampaignId: string | null;
  campaignMode: CampaignMode | null;
  activeEncounterId: string | null;
  activeSessionId: string | null;
  currentTurnCombatantId: string | null;
  currentRound: number;
  setCampaignContext: (data: {
    campaignId: string;
    mode: CampaignMode | null;
    encounterId?: string | null;
    sessionId?: string | null;
  }) => void;
  setMode: (mode: CampaignMode | null, encounterId?: string | null) => void;
  advanceTurn: (combatantId: string, round: number) => void;

  // AppSync
  wsStatus: WsStatus;
  setWsStatus: (status: WsStatus) => void;

  // UI state
  activeDicePrompt: DicePrompt | null;
  setDicePrompt: (prompt: DicePrompt | null) => void;
  scribeKeeperUserId: string | null;
  setScribeKeeper: (userId: string | null) => void;
}

// ---- Store implementation ---------------------------------------------------

export const useDndStore = create<DndStore>((set) => ({
  // Auth
  currentUser: null,
  token: null,
  setUser: (user, token) => set({ currentUser: user, token }),
  clearUser: () => set({ currentUser: null, token: null }),

  // Campaign context
  activeCampaignId: null,
  campaignMode: null,
  activeEncounterId: null,
  activeSessionId: null,
  currentTurnCombatantId: null,
  currentRound: 0,
  setCampaignContext: (data) =>
    set({
      activeCampaignId: data.campaignId,
      campaignMode: data.mode,
      activeEncounterId: data.encounterId ?? null,
      activeSessionId: data.sessionId ?? null,
    }),
  setMode: (mode, encounterId) =>
    set({ campaignMode: mode, activeEncounterId: encounterId ?? null }),
  advanceTurn: (combatantId, round) =>
    set({ currentTurnCombatantId: combatantId, currentRound: round }),

  // AppSync
  wsStatus: 'disconnected',
  setWsStatus: (status) => set({ wsStatus: status }),

  // UI state
  activeDicePrompt: null,
  setDicePrompt: (prompt) => set({ activeDicePrompt: prompt }),
  scribeKeeperUserId: null,
  setScribeKeeper: (userId) => set({ scribeKeeperUserId: userId }),
}));
