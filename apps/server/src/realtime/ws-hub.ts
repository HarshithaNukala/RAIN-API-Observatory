import {
  REALTIME_EVENT_TYPES,
  RealtimeClientMessageSchema,
  RealtimeEventSchema,
  type RealtimeEvent,
} from '@rain/shared';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { WebSocket, WebSocketServer } from 'ws';
import type { VerifyAccessToken } from '../auth/verify-token.js';
import { safeError } from '../safe-error.js';

export const REALTIME_REDIS_CHANNEL = 'rain:realtime:events';

export interface RealtimePublisher {
  publish(ownerId: string, event: RealtimeEvent): Promise<void>;
  close(): Promise<void>;
}

export const NOOP_REALTIME_PUBLISHER: RealtimePublisher = {
  async publish() {},
  async close() {},
};

export interface RealtimeBridge {
  readonly mode: 'redis-pubsub' | 'in-process';
  publish(ownerId: string, event: RealtimeEvent): Promise<void>;
  close(): Promise<void>;
}

export function createRedisRealtimePublisher(redisUrl: string, logger: Logger): RealtimePublisher {
  return createRealtimeBridge({ redisUrl, logger });
}

/**
 * Publishes real-time owner-scoped events across worker and API processes via Redis Pub/Sub when
 * configured, or calls an in-process listener directly in single-process / unit-test setups.
 */
export function createRealtimeBridge(options: {
  redisUrl?: string | null;
  logger: Logger;
  onEvent?: (ownerId: string, event: RealtimeEvent) => void;
}): RealtimeBridge {
  if (!options.redisUrl) {
    return {
      mode: 'in-process',
      async publish(ownerId, event) {
        options.onEvent?.(ownerId, event);
      },
      async close() {},
    };
  }

  const pub = new Redis(options.redisUrl, {
    lazyConnect: true,
    enableOfflineQueue: false,
    connectTimeout: 2_000,
    maxRetriesPerRequest: 1,
  });
  pub.on('error', (err) => {
    options.logger.warn({ error: safeError(err) }, 'realtime redis publish error');
  });

  return {
    mode: 'redis-pubsub',
    async publish(ownerId, event) {
      options.onEvent?.(ownerId, event);
      try {
        if (pub.status === 'wait') await pub.connect();
        if (pub.status === 'ready') {
          await pub.publish(REALTIME_REDIS_CHANNEL, JSON.stringify({ ownerId, event }));
        }
      } catch (err) {
        options.logger.warn({ error: safeError(err) }, 'failed to publish realtime event to Redis');
      }
    },
    async close() {
      try {
        await pub.quit();
      } catch {
        pub.disconnect();
      }
    },
  };
}

export interface RealtimeHubOptions {
  verifyAccessToken: VerifyAccessToken;
  logger: Logger;
  redisUrl?: string | null;
  path?: string;
  maxConnectionsPerUser?: number;
  maxTotalConnections?: number;
  authTimeoutMs?: number;
  heartbeatMs?: number;
}

export interface RealtimeHub {
  readonly path: string;
  readonly activeConnections: number;
  connectionsForUser(ownerId: string): number;
  attach(server: HttpServer): void;
  emitToUser(ownerId: string, event: RealtimeEvent): number;
  close(): Promise<void>;
}

const VALID_TYPES = new Set<string>(REALTIME_EVENT_TYPES);

export function createRealtimeHub(options: RealtimeHubOptions): RealtimeHub {
  const wsPath = options.path ?? '/ws';
  const maxPerUser = options.maxConnectionsPerUser ?? 10;
  const maxTotal = options.maxTotalConnections ?? 1000;
  const authTimeoutMs = options.authTimeoutMs ?? 5_000;
  const heartbeatMs = options.heartbeatMs ?? 30_000;

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 16 * 1024,
  });

  const userSockets = new Map<string, Set<WebSocket>>();
  const socketOwners = new Map<WebSocket, string>();
  const aliveSockets = new WeakMap<WebSocket, boolean>();
  let totalConnections = 0;
  let closed = false;

  let subscriber: Redis | null = null;
  if (options.redisUrl) {
    subscriber = new Redis(options.redisUrl, {
      lazyConnect: true,
      connectTimeout: 2_000,
    });
    subscriber.on('error', (err) => {
      options.logger.warn({ error: safeError(err) }, 'realtime redis subscriber error');
    });
    subscriber.on('message', (_channel, raw) => {
      try {
        const parsed = JSON.parse(raw) as { ownerId?: unknown; event?: unknown };
        if (typeof parsed.ownerId !== 'string') return;
        const ev = RealtimeEventSchema.safeParse(parsed.event);
        if (ev.success) emitToUser(parsed.ownerId, ev.data);
      } catch {
        // Ignore malformed pubsub frames.
      }
    });
    void subscriber
      .connect()
      .then(() => subscriber?.subscribe(REALTIME_REDIS_CHANNEL))
      .catch((err) => {
        options.logger.warn({ error: safeError(err) }, 'realtime redis subscribe failed');
      });
  }

  const heartbeat = setInterval(() => {
    for (const socket of socketOwners.keys()) {
      if (aliveSockets.get(socket) === false) {
        socket.terminate();
        continue;
      }
      aliveSockets.set(socket, false);
      if (socket.readyState === WebSocket.OPEN) {
        socket.ping();
      }
    }
  }, heartbeatMs);
  heartbeat.unref();

  function unregister(socket: WebSocket) {
    const ownerId = socketOwners.get(socket);
    if (ownerId) {
      socketOwners.delete(socket);
      const bucket = userSockets.get(ownerId);
      if (bucket) {
        bucket.delete(socket);
        if (bucket.size === 0) userSockets.delete(ownerId);
      }
    }
    totalConnections = Math.max(0, totalConnections - 1);
  }

  function registerAuthenticated(socket: WebSocket, ownerId: string) {
    let bucket = userSockets.get(ownerId);
    if (!bucket) {
      bucket = new Set();
      userSockets.set(ownerId, bucket);
    }
    if (bucket.size >= maxPerUser) {
      socket.close(4008, 'Too many WebSocket connections for account');
      return false;
    }
    bucket.add(socket);
    socketOwners.set(socket, ownerId);
    aliveSockets.set(socket, true);

    const welcome: RealtimeEvent = {
      type: 'system.status',
      timestamp: new Date().toISOString(),
      payload: {
        connected: true,
        workerBridge: subscriber ? 'redis-pubsub' : 'in-process',
        activeConnections: bucket.size,
      },
    };
    socket.send(JSON.stringify(welcome));
    return true;
  }

  function emitToUser(ownerId: string, event: RealtimeEvent): number {
    if (!VALID_TYPES.has(event.type)) return 0;
    const bucket = userSockets.get(ownerId);
    if (!bucket || bucket.size === 0) return 0;
    const serialized = JSON.stringify(event);
    let delivered = 0;
    for (const socket of bucket) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(serialized);
        delivered++;
      }
    }
    return delivered;
  }

  async function authenticateToken(rawToken: string, socket: WebSocket): Promise<boolean> {
    try {
      const user = await options.verifyAccessToken(rawToken);
      if (closed || socket.readyState !== WebSocket.OPEN) return false;
      return registerAuthenticated(socket, user.id);
    } catch {
      if (socket.readyState === WebSocket.OPEN) {
        socket.close(4001, 'Unauthorized');
      }
      return false;
    }
  }

  function handleConnection(socket: WebSocket, req: IncomingMessage) {
    totalConnections++;
    let authed = false;
    const authTimer = setTimeout(() => {
      if (!authed && socket.readyState === WebSocket.OPEN) {
        socket.close(4001, 'Authentication timeout');
      }
    }, authTimeoutMs);
    authTimer.unref();

    socket.on('pong', () => {
      aliveSockets.set(socket, true);
    });

    socket.on('close', () => {
      clearTimeout(authTimer);
      unregister(socket);
    });

    socket.on('error', (err) => {
      clearTimeout(authTimer);
      options.logger.debug({ error: safeError(err) }, 'websocket client error');
      unregister(socket);
    });

    // Optional Authorization Bearer header on upgrade (non-browser clients / tests).
    const authHeader = req.headers.authorization;
    const bearer = /^Bearer[ ]+([A-Za-z0-9._~+/-]+=*)$/i.exec(authHeader ?? '')?.[1];
    if (bearer) {
      void authenticateToken(bearer, socket).then((ok) => {
        authed = ok;
        clearTimeout(authTimer);
      });
    }

    socket.on('message', (data) => {
      let decoded: unknown;
      try {
        decoded = JSON.parse(typeof data === 'string' ? data : data.toString('utf8'));
      } catch {
        socket.close(4002, 'Invalid JSON frame');
        return;
      }

      const msg = RealtimeClientMessageSchema.safeParse(decoded);
      if (!msg.success) {
        socket.close(4002, 'Unsupported WebSocket message');
        return;
      }

      if (msg.data.type === 'auth') {
        if (authed) return;
        void authenticateToken(msg.data.token, socket).then((ok) => {
          authed = ok;
          clearTimeout(authTimer);
        });
        return;
      }

      if (msg.data.type === 'ping' && authed && socket.readyState === WebSocket.OPEN) {
        aliveSockets.set(socket, true);
        socket.send(JSON.stringify({ type: 'pong', timestamp: new Date().toISOString() }));
      }
    });
  }

  function rejectUpgrade(socket: Duplex, statusLine: string) {
    socket.write(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  }

  return {
    path: wsPath,
    get activeConnections() {
      return socketOwners.size;
    },
    connectionsForUser(ownerId) {
      return userSockets.get(ownerId)?.size ?? 0;
    },
    attach(server) {
      server.on('upgrade', (req, socket, head) => {
        const pathname = URL.parse(req.url ?? '', 'http://localhost')?.pathname;
        if (pathname !== wsPath) {
          rejectUpgrade(socket, '404 Not Found');
          return;
        }
        if (closed || totalConnections >= maxTotal) {
          rejectUpgrade(socket, '503 Service Unavailable');
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          handleConnection(ws, req);
        });
      });
    },
    emitToUser,
    async close() {
      closed = true;
      clearInterval(heartbeat);
      for (const client of wss.clients) {
        client.close(1001, 'Server shutting down');
      }
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
      if (subscriber) {
        try {
          await subscriber.quit();
        } catch {
          subscriber.disconnect();
        }
      }
      userSockets.clear();
      socketOwners.clear();
    },
  };
}
