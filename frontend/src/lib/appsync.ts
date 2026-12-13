'use client';

import { queryClient } from './queryClient';
import { queryKeys } from './queryClient';
import { getApiOrigin } from './api';
import { useDndStore } from '@/store';
import type { DicePrompt, OpportunityAttackOffer } from '@/store';

// ---- Types ------------------------------------------------------------------

interface AppSyncEvent {
  channel: string;
  event: string;
  payload: Record<string, unknown>;
}

// ---- Shared event dispatcher ------------------------------------------------
// Handles all incoming real-time events regardless of transport.

function dispatch(ev: AppSyncEvent) {
  const store = useDndStore.getState();
  const campaignId = (ev.payload.campaignId as string) ?? ev.channel;

  switch (ev.event) {
    // Campaign mode changed
    case 'campaign.mode_changed': {
      store.setMode(
        (ev.payload.mode as 'adventuring' | 'combat' | 'rest') ?? null,
        (ev.payload.encounterId as string) ?? (ev.payload.activeEncounterId as string) ?? null,
      );
      queryClient.invalidateQueries({
        queryKey: queryKeys.campaigns.detail(campaignId),
      });
      // Mode changes start/end/switch rest events, so the cached
      // /rest/active payload is stale. Without this, players see the
      // previous rest type (or a stale "no active rest") after the DM
      // toggles modes, until the next 10s poll.
      queryClient.invalidateQueries({
        queryKey: ['rest', campaignId, 'active'],
      });
      break;
    }

    // Turn advanced in encounter
    case 'encounter.turn_advanced': {
      const nextId =
        (ev.payload.currentTurnCombatantId as string | null | undefined) ??
        (ev.payload.combatantId as string | null | undefined) ??
        null;
      const nextRound =
        (ev.payload.currentRound as number | undefined) ??
        (ev.payload.round as number | undefined);
      if (typeof nextRound === 'number') {
        store.advanceTurn(nextId, nextRound);
      }
      if (ev.payload.encounterId) {
        queryClient.invalidateQueries({
          queryKey: queryKeys.encounters.detail(
            campaignId,
            ev.payload.encounterId as string,
          ),
        });
      }
      break;
    }

    // Phase transition — rolling_initiative → active → ended. We update the
    // store synchronously so the UI doesn't have to wait for the encounter
    // detail refetch to re-route into the turn view.
    case 'encounter.phase_changed': {
      store.setEncounterPhase(
        (ev.payload.phase as 'rolling_initiative' | 'active' | 'ended') ?? null,
        (ev.payload.currentTurnCombatantId as string) ?? null,
      );
      if (ev.payload.phase === 'active' && typeof ev.payload.currentRound === 'number') {
        store.advanceTurn(
          (ev.payload.currentTurnCombatantId as string),
          ev.payload.currentRound as number,
        );
      }
      if (ev.payload.phase === 'ended') {
        store.setMode('adventuring', null);
      }
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(
          campaignId,
          ev.payload.encounterId as string,
        ),
      });
      queryClient.invalidateQueries({
        queryKey: queryKeys.campaigns.detail(campaignId),
      });
      break;
    }

    case 'encounter.ended': {
      store.setMode('adventuring', null);
      store.setEncounterPhase('ended', null);
      const rawSummary = ev.payload.summary as Record<string, unknown> | undefined;
      store.setBattleEndSummary({
        encounterId: ev.payload.encounterId as string,
        encounterName: (ev.payload.encounterName as string) ?? 'Encounter',
        endedAt: (ev.payload.endedAt as string) ?? new Date().toISOString(),
        rounds: (ev.payload.rounds as number) ?? 0,
        autoEnded: Boolean(ev.payload.autoEnded),
        summary: {
          totalKills: Number((rawSummary?.totalKills as number) ?? 0),
          totalDamageTaken: Number((rawSummary?.totalDamageTaken as number) ?? 0),
          totalDamageDealt: Number((rawSummary?.totalDamageDealt as number) ?? 0),
          totalHealingDone: Number((rawSummary?.totalHealingDone as number) ?? 0),
          party: ((rawSummary?.party as Array<Record<string, unknown>>) ?? []).map((p) => ({
            combatantId: typeof p.combatantId === 'string' ? p.combatantId : null,
            characterName: String(p.characterName ?? ''),
            damageTaken: Number(p.damageTaken ?? 0),
            damageDealt: Number(p.damageDealt ?? 0),
            healingDone: Number(p.healingDone ?? 0),
            kills: Number(p.kills ?? 0),
          })),
          defeatedEnemies: ((rawSummary?.defeatedEnemies as Array<{ name: string }>) ?? []),
        },
      });
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(
          campaignId,
          ev.payload.encounterId as string,
        ),
      });
      queryClient.invalidateQueries({
        queryKey: queryKeys.campaigns.detail(campaignId),
      });
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.all(campaignId),
      });
      break;
    }

    case 'encounter.initiative_set': {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(
          campaignId,
          ev.payload.encounterId as string,
        ),
      });
      break;
    }

    case 'encounter.combatant_added':
    case 'encounter.combatant_removed': {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(
          campaignId,
          ev.payload.encounterId as string,
        ),
      });
      if (ev.event === 'encounter.combatant_removed') {
        const removedId = ev.payload.combatantId as string | undefined;
        const prompt = store.activeDicePrompt;
        if (removedId && prompt?.combatantId === removedId) {
          store.setDicePrompt(null);
        }
      }
      break;
    }

    case 'encounter.transient_effect_changed':
    case 'encounter.spell_cast':
    case 'encounter.item_used': {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(
          campaignId,
          ev.payload.encounterId as string,
        ),
      });
      break;
    }

    case 'character.inventory_updated': {
      const characterId = ev.payload.characterId as string | undefined;
      if (characterId) {
        queryClient.invalidateQueries({
          queryKey: queryKeys.characters.detail(campaignId, characterId),
        });
      }
      break;
    }

    // Combatant state changes that should refresh the active encounter view.
    case 'combatant.hp_updated':
    case 'encounter.attack_missed':
    case 'encounter.ac_visibility_changed':
    case 'combatant.death_save_started':
    case 'combatant.death_save_recorded':
    case 'combatant.defeated':
    case 'combatant.stats_updated':
    case 'combatant.condition_applied':
    case 'combatant.condition_removed':
    case 'combatant.action_taken':
    case 'combatant.concentration_changed':
    case 'combatant.concentration_check_required': {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(
          campaignId,
          ev.payload.encounterId as string,
        ),
      });
      const characterId = ev.payload.characterId as string | undefined;
      if (characterId) {
        queryClient.invalidateQueries({
          queryKey: queryKeys.characters.detail(campaignId, characterId),
        });
      }
      queryClient.invalidateQueries({
        queryKey: queryKeys.characters.list(campaignId),
      });
      break;
    }
    case 'encounter.engagement_changed': {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(
          campaignId,
          ev.payload.encounterId as string,
        ),
      });
      break;
    }

    case 'encounter.opportunity_offered': {
      const offer: OpportunityAttackOffer = {
        encounterId: ev.payload.encounterId as string,
        threatenerId: ev.payload.threatenerId as string,
        moverId: ev.payload.moverId as string,
        controllerUserId: (ev.payload.controllerUserId as string) ?? null,
        isEnemyReaction: Boolean(ev.payload.isEnemyReaction),
      };
      if (offer.controllerUserId === store.currentUser?.userId) {
        store.pushOpportunityOffer(offer);
      }
      break;
    }

    case 'encounter.opportunity_resolved': {
      store.dismissOpportunityOffer(
        ev.payload.threatenerId as string,
        ev.payload.moverId as string,
      );
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(
          campaignId,
          ev.payload.encounterId as string,
        ),
      });
      break;
    }

    case 'encounter.enemy_revealed': {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(
          campaignId,
          ev.payload.encounterId as string,
        ),
      });
      break;
    }

    // Character resources updated (HP, spell slots, features)
    case 'character.resources_updated': {
      queryClient.invalidateQueries({
        queryKey: queryKeys.characters.detail(
          campaignId,
          ev.payload.characterId as string,
        ),
      });
      queryClient.invalidateQueries({
        queryKey: queryKeys.party.passives(campaignId),
      });
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.all(campaignId),
      });
      break;
    }

    // Rest progress events — keep the DM's progress card and the player
    // cards in sync as players spend hit dice or click "I'm Done".
    case 'rest.hit_dice_spent': {
      queryClient.invalidateQueries({
        queryKey: ['rest', campaignId, 'active'],
      });
      const characterId = ev.payload.characterId as string | undefined;
      if (characterId) {
        queryClient.invalidateQueries({
          queryKey: queryKeys.characters.detail(campaignId, characterId),
        });
      }
      break;
    }
    case 'rest.player_ready':
    case 'rest.all_players_ready': {
      queryClient.invalidateQueries({
        queryKey: ['rest', campaignId, 'active'],
      });
      break;
    }

    // Session lifecycle
    case 'session.ended': {
      queryClient.invalidateQueries({
        queryKey: queryKeys.sessions.list(campaignId),
      });
      store.setCampaignContext({
        campaignId,
        mode: 'adventuring',
        sessionId: null,
      });
      break;
    }
    case 'session.summary_ready': {
      queryClient.invalidateQueries({
        queryKey: queryKeys.sessions.detail(
          campaignId,
          ev.payload.sessionId as string,
        ),
      });
      queryClient.invalidateQueries({
        queryKey: queryKeys.sessions.summary(
          campaignId,
          ev.payload.sessionId as string,
        ),
      });
      break;
    }

    // Dice prompt from DM
    case 'dice.prompt': {
      const prompt = ev.payload as unknown as DicePrompt;
      if (prompt.targetUserId && prompt.targetUserId !== store.currentUser?.userId) {
        break;
      }
      store.setDicePrompt(prompt);
      break;
    }

    // Player submitted a roll result — DM invalidates active results query
    case 'dice.prompt_result': {
      const { campaignId: cid } = ev.payload as { campaignId: string };
      queryClient.invalidateQueries({ queryKey: ['dice-prompts', 'active', cid] });
      break;
    }

    // DM dismissed all prompts — clear player sheet
    case 'dice.prompts_dismissed': {
      const { campaignId: cid } = ev.payload as { campaignId: string };
      store.setDicePrompt(null);
      queryClient.invalidateQueries({ queryKey: ['dice-prompts', 'pending', cid] });
      break;
    }

    // Structured campaign timeline
    case 'timeline.event_created': {
      queryClient.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.campaigns.detail(campaignId) });
      const refs = (ev.payload?.refs ?? []) as Array<{ entityType?: string; entityId?: string | null }>;
      for (const r of refs) {
        if (r.entityType === 'character' && r.entityId) {
          queryClient.invalidateQueries({
            queryKey: queryKeys.characters.detail(campaignId, r.entityId),
          });
          queryClient.invalidateQueries({
            queryKey: queryKeys.characters.conditions(campaignId, r.entityId),
          });
          queryClient.invalidateQueries({
            queryKey: queryKeys.party.passives(campaignId),
          });
        }
      }
      break;
    }
    case 'timeline.event_updated':
    case 'timeline.event_visibility_changed': {
      queryClient.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.campaigns.detail(campaignId) });
      break;
    }

    // Locations + authored details
    case 'location.set_current': {
      queryClient.invalidateQueries({ queryKey: queryKeys.locations.all(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.campaigns.detail(campaignId) });
      break;
    }
    case 'location.detail_updated':
    case 'location.detail_deleted':
    case 'location.detail_revealed':
    case 'location.detail_added': {
      queryClient.invalidateQueries({ queryKey: queryKeys.locationDetails.all(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.locations.all(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.quests.all(campaignId) });
      break;
    }

    // Interaction scenes
    case 'scene.started': {
      store.setActiveSceneId((ev.payload.sceneId as string) ?? null);
      queryClient.invalidateQueries({ queryKey: queryKeys.interactionScenes.list(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.campaigns.detail(campaignId) });
      break;
    }
    case 'scene.note_added':
    case 'scene.ended': {
      if (ev.event === 'scene.ended') {
        store.setActiveSceneId(null);
      }
      queryClient.invalidateQueries({ queryKey: queryKeys.interactionScenes.list(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
      break;
    }

    // Skill checks (structured Run Check flow)
    case 'skill_check.requested': {
      useDndStore.setState((s) => ({
        pendingCheckRequestCount: s.pendingCheckRequestCount + 1,
      }));
      queryClient.invalidateQueries({ queryKey: queryKeys.skillCheckRequests.all(campaignId) });
      break;
    }
    case 'skill_check.started':
    case 'skill_check.result_submitted':
    case 'skill_check.resolved': {
      if (ev.event === 'skill_check.resolved') {
        useDndStore.setState((s) => ({
          pendingCheckRequestCount: Math.max(0, s.pendingCheckRequestCount - 1),
        }));
      }
      queryClient.invalidateQueries({ queryKey: queryKeys.skillCheckRequests.all(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.locationDetails.all(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.party.passives(campaignId) });
      break;
    }

    // DM AI narration drafts
    case 'dm_draft.proposal_added': {
      const draftId = ev.payload.draftId as string | undefined;
      if (draftId) useDndStore.getState().setDmDraftId(draftId);
      queryClient.invalidateQueries({ queryKey: queryKeys.dmAi.draft(campaignId, draftId ?? null) });
      queryClient.invalidateQueries({ queryKey: queryKeys.dmAi.all(campaignId) });
      break;
    }
    case 'dm_draft.proposal_updated':
    case 'dm_draft.applied':
    case 'dm_draft.cleared': {
      queryClient.invalidateQueries({ queryKey: queryKeys.dmAi.all(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.campaigns.detail(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.npcs.all(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.locations.all(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.quests.all(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.factions.all(campaignId) });
      break;
    }

    // Plan §6 — optional future publishers (no-ops if never emitted)
    case 'disposition.changed':
    case 'npc.introduced': {
      queryClient.invalidateQueries({ queryKey: queryKeys.npcs.all(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
      break;
    }

    // World entity updates
    case 'world.npc_updated': {
      queryClient.invalidateQueries({
        queryKey: queryKeys.npcs.all(campaignId),
      });
      // NPC edits sync onto linked party companions server-side; refresh sheets.
      const linkedCharacterId = ev.payload.linkedCharacterId as string | null | undefined;
      if (linkedCharacterId) {
        queryClient.invalidateQueries({
          queryKey: queryKeys.characters.list(campaignId),
        });
        queryClient.invalidateQueries({
          queryKey: queryKeys.characters.detail(campaignId, linkedCharacterId),
        });
      }
      break;
    }
    case 'world.location_updated': {
      queryClient.invalidateQueries({
        queryKey: queryKeys.locations.all(campaignId),
      });
      break;
    }
    case 'world.quest_updated': {
      queryClient.invalidateQueries({
        queryKey: queryKeys.quests.all(campaignId),
      });
      break;
    }
    case 'world.faction_updated': {
      queryClient.invalidateQueries({
        queryKey: queryKeys.factions.all(campaignId),
      });
      break;
    }

    default:
      break;
  }
}

// ---- Provider selection -----------------------------------------------------

const REALTIME = process.env.NEXT_PUBLIC_REALTIME_PROVIDER ?? 'appsync';

// ---- AppSync transport -------------------------------------------------------

const ENDPOINT = process.env.NEXT_PUBLIC_APPSYNC_ENDPOINT ?? '';
const API_KEY  = process.env.NEXT_PUBLIC_APPSYNC_API_KEY ?? '';

let appSyncWs: WebSocket | null = null;
let appSyncChannel: string | null = null;

function connectAppSync(channel: string) {
  if (!ENDPOINT) return; // no-op: endpoint not configured

  const store = useDndStore.getState();
  if (appSyncWs && appSyncChannel === channel) return;
  disconnectAppSync();

  store.setWsStatus('connecting');

  const url = `${ENDPOINT}/event/realtime`;
  const socket = new WebSocket(url, ['aws-appsync-event-ws', `header-${btoa(JSON.stringify({ host: new URL(ENDPOINT).host, 'x-api-key': API_KEY }))}`]);

  socket.onopen = () => {
    store.setWsStatus('connected');
    socket.send(JSON.stringify({
      type: 'subscribe',
      id: channel,
      channel: `/default/${channel}`,
    }));
  };

  socket.onmessage = (msg: MessageEvent) => {
    try {
      const data = JSON.parse(msg.data as string) as { type: string; event?: string; payload?: Record<string, unknown> };
      if (data.type === 'data' && data.event) {
        dispatch({ channel, event: data.event, payload: data.payload ?? {} });
      }
    } catch {
      // malformed message — ignore
    }
  };

  socket.onclose = () => {
    store.setWsStatus('disconnected');
    appSyncWs = null;
    appSyncChannel = null;
  };

  socket.onerror = () => {
    store.setWsStatus('disconnected');
  };

  appSyncWs = socket;
  appSyncChannel = channel;
}

function disconnectAppSync() {
  if (appSyncWs) {
    appSyncWs.close();
    appSyncWs = null;
    appSyncChannel = null;
  }
}

// ---- Socket.io transport ----------------------------------------------------

let socketIo: import('socket.io-client').Socket | null = null;
let socketIoChannel: string | null = null;

function connectSocketIO(channel: string) {
  const store = useDndStore.getState();

  if (socketIo && socketIoChannel === channel) return;
  disconnectSocketIO();

  store.setWsStatus('connecting');

  // getApiOrigin() rewrites localhost → current page hostname so phone/LAN
  // access works correctly (same logic api.ts uses for fetch calls).
  const origin = getApiOrigin();

  import('socket.io-client').then(({ io }) => {
    const socket = io(origin, { path: '/ws', transports: ['websocket'] });

    socket.on('connect', () => {
      store.setWsStatus('connected');
      socket.emit('join', channel);
    });

    socket.on('event', (data: { event: string; payload: Record<string, unknown> }) => {
      dispatch({ channel, event: data.event, payload: data.payload });
    });

    socket.on('disconnect', () => {
      store.setWsStatus('disconnected');
    });

    socket.on('connect_error', () => {
      store.setWsStatus('disconnected');
    });

    socketIo = socket;
    socketIoChannel = channel;
  });
}

function disconnectSocketIO() {
  if (socketIo) {
    socketIo.disconnect();
    socketIo = null;
    socketIoChannel = null;
  }
}

// ---- Public API (unchanged interface) ---------------------------------------

function connect(channel: string) {
  if (REALTIME === 'socket.io') {
    connectSocketIO(channel);
  } else {
    connectAppSync(channel);
  }
}

function disconnect() {
  if (REALTIME === 'socket.io') {
    disconnectSocketIO();
  } else {
    disconnectAppSync();
  }
}

export const appsync = { connect, disconnect };
