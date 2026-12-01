import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createTokenVerifier } from '../auth/verify-token.js';
import type { ProfileStore } from '../db/profiles.js';
import { statusPageNotFound } from '../status-pages/status-page-service.js';
import { stubAnalyticsService } from '../test-support/analytics-service-stub.js';
import { client } from '../test-support/http.js';
import { stubIncidentService } from '../test-support/incident-service-stub.js';
import { stubMonitorService } from '../test-support/monitor-service-stub.js';
import { stubNotificationService } from '../test-support/notification-service-stub.js';
import { stubStatusPageService } from '../test-support/status-page-service-stub.js';
import { TEST_AUDIENCE, TEST_ISSUER, createTestSigner } from '../test-support/tokens.js';

const signer = await createTestSigner();
const profiles: ProfileStore = {
  async ensure(id) {
    const now = new Date().toISOString();
    return { id, displayName: null, createdAt: now, updatedAt: now };
  },
};

describe('public status page SSR route', () => {
  it('renders HTML with escaped hydration state and preserves 404 semantics for missing slugs', async () => {
    const app = createApp({
      logger: pino({ level: 'silent' }),
      corsOrigins: ['http://localhost:5173'],
      trustProxy: 0,
      verifyAccessToken: createTokenVerifier({
        issuer: TEST_ISSUER,
        audience: TEST_AUDIENCE,
        jwks: signer.jwks,
      }),
      profiles,
      monitors: stubMonitorService(),
      incidents: stubIncidentService(),
      analytics: stubAnalyticsService(),
      notifications: stubNotificationService(),
      statusPages: stubStatusPageService({
        async publicView(slug) {
          if (slug !== 'acme-api') throw statusPageNotFound();
          return {
            title: 'Acme </script><script>alert(1)</script> API',
            description: 'Core platform status',
            overallStatus: 'HEALTHY',
            services: [
              {
                key: 's1',
                name: 'Checkout API',
                status: 'HEALTHY',
                lastCheckedAt: '2026-06-01T00:00:00.000Z',
                availabilityPercent: 99.98,
                days: [],
              },
            ],
            incidents: [],
            historyDays: 90,
            generatedAt: '2026-06-01T00:00:00.000Z',
          };
        },
      }),
      enableSsr: true,
      readiness: async () => ({ database: 'ok', auth: 'ok' }),
    });

    const okRes = await client(app).get('/status/acme-api').expect(200);
    expect(okRes.headers['content-type']).toContain('text/html');
    expect(okRes.text).toContain('Checkout API');
    expect(okRes.text).toContain('window.__RAIN_SSR_DATA__=');
    // Raw </script> injection must be escaped in both markup and hydration script.
    expect(okRes.text).not.toContain('</script><script>alert(1)');
    expect(okRes.text).toContain('\\u003c/script\\u003e');

    await client(app).get('/status/nonexistent-slug').expect(404);
  });
});
