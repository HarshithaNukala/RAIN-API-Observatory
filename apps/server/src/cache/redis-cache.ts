import { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { safeError } from '../safe-error.js';

export interface CacheStore {
  readonly enabled: boolean;
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<void>;
  incr(key: string, ttlSeconds: number): Promise<number | null>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

export const NOOP_CACHE: CacheStore = {
  enabled: false,
  async get() {
    return null;
  },
  async set() {},
  async del() {},
  async incr() {
    return null;
  },
  async ping() {
    return true;
  },
  async close() {},
};

/**
 * In-memory TTL cache implementing the exact `CacheStore` contract for deterministic unit tests
 * and single-process test doubles.
 */
export function createInMemoryCache(now: () => number = () => Date.now()): CacheStore {
  const entries = new Map<string, { value: string; expiresAt: number }>();

  const readValid = (key: string) => {
    const entry = entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= now()) {
      entries.delete(key);
      return null;
    }
    return entry;
  };

  return {
    enabled: true,
    async get<T>(key: string): Promise<T | null> {
      const entry = readValid(key);
      return entry ? (JSON.parse(entry.value) as T) : null;
    },
    async set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
      const ttl = Math.max(1, Math.floor(ttlSeconds));
      entries.set(key, { value: JSON.stringify(value), expiresAt: now() + ttl * 1000 });
    },
    async del(key: string): Promise<void> {
      entries.delete(key);
    },
    async incr(key: string, ttlSeconds: number): Promise<number> {
      const existing = readValid(key);
      const next = (existing ? Number(existing.value) : 0) + 1;
      const ttl = Math.max(1, Math.floor(ttlSeconds));
      entries.set(key, { value: String(next), expiresAt: now() + ttl * 1000 });
      return next;
    },
    async ping(): Promise<boolean> {
      return true;
    },
    async close(): Promise<void> {
      entries.clear();
    },
  };
}

export interface RedisClientLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, expiryMode: 'EX', time: number): Promise<unknown>;
  del(key: string): Promise<unknown>;
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
  ping(): Promise<string>;
  quit(): Promise<unknown>;
  on?(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface RedisCacheOptions {
  redisUrl: string;
  logger: Logger;
  client?: RedisClientLike;
}

/**
 * Production Redis cache adapter using `ioredis` with fail-open semantics: any connection error or
 * timeout logs a warning and degrades cleanly to a cache miss so PostgreSQL stays available.
 */
export function createRedisCache(options: RedisCacheOptions): CacheStore {
  const client: RedisClientLike =
    options.client ??
    new Redis(options.redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      connectTimeout: 2_000,
      retryStrategy: (times) => (times <= 3 ? times * 200 : null),
    });

  let warned = false;
  const warnOnce = (op: string, err: unknown) => {
    if (!warned) {
      warned = true;
      options.logger.warn({ op, error: safeError(err) }, 'redis unavailable; failing open');
    }
  };

  client.on?.('error', (err: unknown) => warnOnce('connection', err));
  client.on?.('ready', () => {
    warned = false;
  });

  return {
    enabled: true,

    async get<T>(key: string): Promise<T | null> {
      try {
        const raw = await client.get(key);
        if (raw === null) return null;
        return JSON.parse(raw) as T;
      } catch (err) {
        warnOnce('get', err);
        return null;
      }
    },

    async set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
      const ttl = Math.max(1, Math.floor(ttlSeconds));
      try {
        await client.set(key, JSON.stringify(value), 'EX', ttl);
      } catch (err) {
        warnOnce('set', err);
      }
    },

    async del(key: string): Promise<void> {
      try {
        await client.del(key);
      } catch (err) {
        warnOnce('del', err);
      }
    },

    async incr(key: string, ttlSeconds: number): Promise<number | null> {
      const ttl = Math.max(1, Math.floor(ttlSeconds));
      try {
        const next = await client.incr(key);
        await client.expire(key, ttl);
        return next;
      } catch (err) {
        warnOnce('incr', err);
        return null;
      }
    },

    async ping(): Promise<boolean> {
      try {
        return (await client.ping()) === 'PONG';
      } catch (err) {
        warnOnce('ping', err);
        return false;
      }
    },

    async close(): Promise<void> {
      try {
        await client.quit();
      } catch {
        // Ignore shutdown close errors when Redis was already unreachable.
      }
    },
  };
}
