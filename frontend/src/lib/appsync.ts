'use client';

import { queryClient } from './queryClient';
import { queryKeys } from './queryClient';
import { useDndStore } from '@/store';
import type { DicePrompt } from '@/store';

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

  switch (ev.event) {
    // Campaign mode changed
    case 'campaign.mode_changed': {
      store.setMode(
        (ev.payload.mode as 'exploration' | 'combat' | 'rest') ?? null,
        (ev.payload.encounterId as string) ?? null,
      );
      queryClient.invalidateQueries({
        queryKey: queryKeys.campaigns.detail(ev.payload.campaignId as string),
      });
      break;
    }

    // Turn advanced in encounter
    case 'encounter.turn_advanced': {
      store.advanceTurn(
        ev.payload.combatantId as string,
        ev.payload.round as number,
      );
      break;
    }

    // Combatant HP / death saves / concentration changed
    case 'combatant.hp_updated':
    case 'encounter.attack_missed':
    case 'combatant.death_save_succeeded':
    case 'combatant.death_save_failed':
    case 'combatant.died':
    case 'combatant.concentration_changed': {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(
          ev.payload.campaignId as string,
          ev.payload.encounterId as string,
        ),
      });
      break;
    }

    // Character resources updated (HP, spell slots, features)
    case 'character.resources_updated': {
      queryClient.invalidateQueries({
        queryKey: queryKeys.characters.detail(
          ev.payload.campaignId as string,
          ev.payload.characterId as string,
        ),
      });
      break;
    }

    // Session lifecycle
    case 'session.ended': {
      queryClient.invalidateQueries({
        queryKey: queryKeys.sessions.all(ev.payload.campaignId as string),
      });
      store.setCampaignContext({
        campaignId: ev.payload.campaignId as string,
        mode: 'exploration',
        sessionId: null,
      });
      break;
    }
    case 'session.summary_ready': {
      queryClient.invalidateQueries({
        queryKey: queryKeys.sessions.detail(
          ev.payload.campaignId as string,
          ev.payload.sessionId as string,
        ),
      });
      break;
    }

    // Dice prompt from DM
    case 'dice.prompt': {
      store.setDicePrompt(ev.payload as unknown as DicePrompt);
      break;
    }

    // Scribe keeper assignment
    case 'scribe.keeper_changed': {
      store.setScribeKeeper((ev.payload.userId as string) ?? null);
      break;
    }

    // World entity updates
    case 'world.npc_updated': {
      queryClient.invalidateQueries({
        queryKey: queryKeys.npcs.all(ev.payload.campaignId as string),
      });
      break;
    }
    case 'world.location_updated': {
      queryClient.invalidateQueries({
        queryKey: queryKeys.locations.all(ev.payload.campaignId as string),
      });
      break;
    }
    case 'world.quest_updated': {
      queryClient.invalidateQueries({
        queryKey: queryKeys.quests.all(ev.payload.campaignId as string),
      });
      break;
    }
    case 'world.faction_updated': {
      queryClient.invalidateQueries({
        queryKey: queryKeys.factions.all(ev.payload.campaignId as string),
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

  // Derive the server origin from the API URL (strip /v1 path)
  const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001/v1';
  const origin = apiUrl.replace(/\/v1\/?$/, '');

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
