import { create } from 'zustand';
import { persist } from 'zustand/middleware';

// ---- Types ------------------------------------------------------------------

export interface CurrentUser {
  userId: string;
  email: string;
  displayName: string;
}

export type CampaignMode = 'adventuring' | 'combat' | 'rest';
export type EncounterPhase = 'rolling_initiative' | 'active' | 'ended';
export type WsStatus = 'connected' | 'connecting' | 'disconnected';

export interface DicePrompt {
  type: 'attack' | 'damage' | 'check' | 'save' | 'initiative' | 'custom';
  label: string;
  dice: string;           // e.g. "1d20+5"
  advantage?: 'none' | 'advantage' | 'disadvantage';
  encounterId?: string;
  combatantId?: string;
  targetId?: string;
  targetUserId?: string;
  meta?: Record<string, unknown>;
}

export interface AssistantBubblePosition {
  x: number;
  y: number;
}

export interface OpportunityAttackOffer {
  encounterId: string;
  threatenerId: string;
  threatenerName?: string;
  moverId: string;
  moverName?: string;
  controllerUserId: string | null;
  isEnemyReaction: boolean;
}

export interface BattleEndPartyStat {
  combatantId: string | null;
  characterName: string;
  damageTaken: number;
  damageDealt: number;
  healingDone: number;
  kills: number;
}

export interface BattleEndSummary {
  encounterId: string;
  encounterName: string;
  endedAt: string;
  rounds: number;
  autoEnded: boolean;
  summary: {
    totalKills: number;
    totalDamageTaken: number;
    totalDamageDealt: number;
    totalHealingDone: number;
    party: BattleEndPartyStat[];
    defeatedEnemies: Array<{ name: string }>;
  };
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
  encounterPhase: EncounterPhase | null;
  setCampaignContext: (data: {
    campaignId: string;
    mode: CampaignMode | null;
    encounterId?: string | null;
    sessionId?: string | null;
  }) => void;
  setMode: (mode: CampaignMode | null, encounterId?: string | null) => void;
  advanceTurn: (combatantId: string | null, round: number) => void;
  setEncounterPhase: (phase: EncounterPhase | null, currentTurnCombatantId?: string | null) => void;
  battleEndSummary: BattleEndSummary | null;
  setBattleEndSummary: (summary: BattleEndSummary | null) => void;

  // AppSync
  wsStatus: WsStatus;
  setWsStatus: (status: WsStatus) => void;

  // UI state
  activeDicePrompt: DicePrompt | null;
  setDicePrompt: (prompt: DicePrompt | null) => void;
  dicePromptAwaitingDm: boolean;
  setDicePromptAwaitingDm: (v: boolean) => void;
  opportunityOffers: OpportunityAttackOffer[];
  pushOpportunityOffer: (offer: OpportunityAttackOffer) => void;
  dismissOpportunityOffer: (threatenerId: string, moverId: string) => void;
  /** Active interaction scene for this campaign (DM + participants use in later UI). */
  activeSceneId: string | null;
  setActiveSceneId: (sceneId: string | null) => void;
  /** DM-only pending inbound skill-check requests (optional UI hint). */
  pendingCheckRequestCount: number;
  setPendingCheckRequestCount: (n: number) => void;
  /** Open DM narration draft id for the assistant panel. */
  dmDraftId: string | null;
  setDmDraftId: (draftId: string | null) => void;
  /** When opening the DM assistant from combat, start on Table log (narrate tab value). */
  dmAssistTab: 'ask' | 'narrate' | 'build';
  setDmAssistTab: (tab: 'ask' | 'narrate' | 'build') => void;
  assistantBubblePosition: AssistantBubblePosition;
  assistantOpen: boolean;
  setAssistantBubblePosition: (position: AssistantBubblePosition) => void;
  setAssistantOpen: (open: boolean) => void;
}

// ---- Store implementation ---------------------------------------------------

export const useDndStore = create<DndStore>()(
  persist(
    (set) => ({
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
      encounterPhase: null,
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
      setEncounterPhase: (phase, currentTurnCombatantId) =>
        set((state) => ({
          encounterPhase: phase,
          currentTurnCombatantId: currentTurnCombatantId ?? state.currentTurnCombatantId,
        })),
      battleEndSummary: null,
      setBattleEndSummary: (summary) => set({ battleEndSummary: summary }),

      // AppSync
      wsStatus: 'disconnected',
      setWsStatus: (status) => set({ wsStatus: status }),

      // UI state
      activeDicePrompt: null,
      setDicePrompt: (prompt) =>
        set({ activeDicePrompt: prompt, ...(prompt === null ? { dicePromptAwaitingDm: false } : {}) }),
      dicePromptAwaitingDm: false,
      setDicePromptAwaitingDm: (v) => set({ dicePromptAwaitingDm: v }),
      opportunityOffers: [],
      pushOpportunityOffer: (offer) =>
        set((state) => ({
          opportunityOffers: [
            ...state.opportunityOffers.filter(
              (o) => o.threatenerId !== offer.threatenerId || o.moverId !== offer.moverId
            ),
            offer,
          ],
        })),
      dismissOpportunityOffer: (threatenerId, moverId) =>
        set((state) => ({
          opportunityOffers: state.opportunityOffers.filter(
            (o) => o.threatenerId !== threatenerId || o.moverId !== moverId
          ),
        })),
      activeSceneId: null,
      setActiveSceneId: (sceneId) => set({ activeSceneId: sceneId }),
      pendingCheckRequestCount: 0,
      setPendingCheckRequestCount: (n) => set({ pendingCheckRequestCount: Math.max(0, n) }),
      dmDraftId: null,
      setDmDraftId: (draftId) => set({ dmDraftId: draftId }),
      dmAssistTab: 'ask',
      setDmAssistTab: (tab) => set({ dmAssistTab: tab }),
      assistantBubblePosition: { x: 16, y: 88 },
      assistantOpen: false,
      setAssistantBubblePosition: (position) => set({ assistantBubblePosition: position }),
      setAssistantOpen: (open) => set({ assistantOpen: open }),
    }),
    {
      name: 'dnd-store',
      partialize: (state) => ({
        assistantBubblePosition: state.assistantBubblePosition,
      }),
    },
  ),
);
