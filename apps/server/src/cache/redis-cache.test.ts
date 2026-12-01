import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { createAnalyticsService } from '../analytics/analytics-service.js';
import type { AnalyticsQueries, AnalyticsRepository } from '../analytics/analytics-repository.js';
import { createInMemoryCache, createRedisCache, type RedisClientLike } from './redis-cache.js';

function spyAnalyticsRepository() {
  let calls = 0;
  const tx: AnalyticsQueries = {
    async findMonitor() {
      return undefined;
    },
    async monitorCounts() {
      return { total: 2, healthy: 2, degraded: 0, down: 0, unknown: 0, paused: 0 };
    },
    async checkTotals() {
      return {
        recorded: 10,
        eligible: 10,
        successful: 10,
        failed: 0,
        slow: 0,
        excluded: 0,
        latencySamples: 10,
        avgMs: 42,
        minMs: 20,
        maxMs: 80,
        p50Ms: 40,
        p95Ms: 75,
        p99Ms: 79,
      };
    },
    async checkBuckets() {
      return [];
    },
    async failureReasons() {
      return [];
    },
    async incidentTotals() {
      return { opened: 0, resolved: 0, currentlyOpen: 0, averageResolutionMs: null };
    },
    async incidentBuckets() {
      return [];
    },
    async topFailingMonitors() {
      return [];
    },
    async topIncidentMonitors() {
      return [];
    },
  };
  const repository: AnalyticsRepository = {
    ...tx,
    async transaction(work) {
      calls++;
      return work(tx);
    },
  };
  return { repository, getCallCount: () => calls };
}

describe('Redis analytics caching & failure resilience', () => {
  it('serves cache hits after initial miss, expires after TTL, and invalidates on write', async () => {
    let timeMs = 1_700_000_000_000;
    const cache = createInMemoryCache(() => timeMs);
    const { repository, getCallCount } = spyAnalyticsRepository();
    const service = createAnalyticsService({
      repository,
      cache,
      cacheTtlSeconds: 30,
      now: () => new Date(timeMs),
    });

    const ownerId = '11111111-1111-4111-8111-111111111111';

    // 1. First request misses cache and queries PostgreSQL.
    const first = await service.overview(ownerId, '24h');
    expect(first.monitors.total).toBe(2);
    expect(getCallCount()).toBe(1);

    // 2. Second request hits cache without hitting PostgreSQL.
    const second = await service.overview(ownerId, '24h');
    expect(second).toEqual(first);
    expect(getCallCount()).toBe(1);

    // 3. Explicit invalidation forces a fresh PostgreSQL query.
    await service.invalidateOwner(ownerId);
    await service.overview(ownerId, '24h');
    expect(getCallCount()).toBe(2);

    // 4. Advancing time past TTL expires the cached entry cleanly.
    timeMs += 31_000;
    await service.overview(ownerId, '24h');
    expect(getCallCount()).toBe(3);
  });

  it('fails open when Redis client throws on get/set/incr without crashing requests', async () => {
    const brokenRedis: RedisClientLike = {
      get: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
      set: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
      del: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
      incr: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
      expire: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
      ping: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
      quit: vi.fn().mockResolvedValue('OK'),
    };
    const cache = createRedisCache({
      redisUrl: 'redis://localhost:6379',
      logger: pino({ level: 'silent' }),
      client: brokenRedis,
    });
    const { repository, getCallCount } = spyAnalyticsRepository();
    const service = createAnalyticsService({ repository, cache, cacheTtlSeconds: 30 });

    const overview = await service.overview('11111111-1111-4111-8111-111111111111', '24h');
    expect(overview.monitors.total).toBe(2);
    await expect(
      service.invalidateOwner('11111111-1111-4111-8111-111111111111'),
    ).resolves.toBeUndefined();
    expect(getCallCount()).toBe(1);
    expect(await cache.ping()).toBe(false);
  });
});
