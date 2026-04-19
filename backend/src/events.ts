// Real-time event publishing
// Provider is selected by REALTIME_PROVIDER env var:
//   socket.io  — local dev / LAN mode (default when DEPLOY_TARGET=local)
//   appsync    — production AWS
//
// Call initRealtimeProvider(httpServer) once at startup in local.ts.
// In Lambda (handler.ts) the provider is never attached — AppSync handles
// real-time there independently.

import type { Server as HttpServer } from 'http';
import type { Server as SocketIOServer } from 'socket.io';

// ---------------------------------------------------------------------------
// Provider interface
// ---------------------------------------------------------------------------

interface RealtimeProvider {
  publish(campaignId: string, eventType: string, payload: Record<string, unknown>): Promise<void>;
}

// ---------------------------------------------------------------------------
// Socket.io provider (local / LAN)
// ---------------------------------------------------------------------------

class SocketIOProvider implements RealtimeProvider {
  private io: SocketIOServer;

  constructor(io: SocketIOServer) {
    this.io = io;
  }

  async publish(campaignId: string, eventType: string, payload: Record<string, unknown>): Promise<void> {
    this.io.to(`campaign:${campaignId}`).emit('event', { event: eventType, payload });
  }
}

// ---------------------------------------------------------------------------
// AppSync provider (production AWS)
// ---------------------------------------------------------------------------

class AppSyncProvider implements RealtimeProvider {
  async publish(campaignId: string, eventType: string, payload: Record<string, unknown>): Promise<void> {
    const endpoint = process.env.APPSYNC_ENDPOINT;
    const apiKey = process.env.APPSYNC_API_KEY;

    if (!endpoint || !apiKey) {
      console.log(`[AppSync] campaign=${campaignId} event=${eventType}`, payload);
      return;
    }

    const normalized = endpoint.replace(/\/$/, '');
    const body = {
      channel: `/default/${campaignId}`,
      events: [JSON.stringify({ event: eventType, payload })],
    };

    const res = await fetch(`${normalized}/event`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`AppSync publish failed (${res.status}) ${text}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Factory + singleton
// ---------------------------------------------------------------------------

let provider: RealtimeProvider | null = null;

/**
 * Call once at server startup (local.ts) to attach Socket.io to the HTTP
 * server and initialize the provider. In Lambda deployments this is never
 * called; the AppSync provider is used directly from the first publish().
 */
export function initRealtimeProvider(httpServer?: HttpServer): void {
  const mode = process.env.REALTIME_PROVIDER ?? (process.env.DEPLOY_TARGET === 'local' ? 'socket.io' : 'appsync');

  if (mode === 'socket.io') {
    if (!httpServer) throw new Error('initRealtimeProvider: httpServer required for socket.io mode');
    // Dynamic require so the Lambda bundle never pulls in socket.io
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Server } = require('socket.io') as typeof import('socket.io');
    const io = new Server(httpServer, {
      cors: { origin: '*' },
      path: '/ws',
    });
    io.on('connection', (socket) => {
      socket.on('join', (campaignId: string) => {
        socket.join(`campaign:${campaignId}`);
      });
      socket.on('leave', (campaignId: string) => {
        socket.leave(`campaign:${campaignId}`);
      });
    });
    provider = new SocketIOProvider(io);
    return;
  }

  provider = new AppSyncProvider();
}

/**
 * Publish a real-time event to all clients subscribed to a campaign.
 * Safe to call before initRealtimeProvider — falls back to AppSync in that case.
 */
export async function publish(
  campaignId: string,
  eventType: string,
  payload: Record<string, unknown>
): Promise<void> {
  if (!provider) {
    // Lambda path: no init called, use AppSync directly
    provider = new AppSyncProvider();
  }
  await provider.publish(campaignId, eventType, payload);
}
