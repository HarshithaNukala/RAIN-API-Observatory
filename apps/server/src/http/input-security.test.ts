import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createTokenVerifier } from '../auth/verify-token.js';
import type { ProfileStore } from '../db/profiles.js';
import { stubAnalyticsService } from '../test-support/analytics-service-stub.js';
import { client } from '../test-support/http.js';
import { stubIncidentService } from '../test-support/incident-service-stub.js';
import { stubMonitorService } from '../test-support/monitor-service-stub.js';
import { stubNotificationService } from '../test-support/notification-service-stub.js';
import { stubStatusPageService } from '../test-support/status-page-service-stub.js';
import { TEST_AUDIENCE, TEST_ISSUER, createTestSigner } from '../test-support/tokens.js';

const signer = await createTestSigner();
const authHeader = async () =>
  `Bearer ${await signer.sign({ sub: '11111111-1111-4111-8111-111111111111', email: 'alice@example.com' })}`;

function buildTestApp() {
  const profiles: ProfileStore = {
    async ensure(id) {
      const now = new Date().toISOString();
      return { id, displayName: null, createdAt: now, updatedAt: now };
    },
  };
  return createApp({
    logger: pino({ level: 'silent' }),
    corsOrigins: ['http://localhost:5173'],
    trustProxy: 0,
    verifyAccessToken: createTokenVerifier({
      issuer: TEST_ISSUER,
      audience: TEST_AUDIENCE,
      jwks: signer.jwks,
    }),
    profiles,
    monitors: stubMonitorService({
      list: async () => ({
        items: [],
        nextCursor: null,
        total: 0,
        quota: { used: 0, limit: 25 },
      }),
    }),
    incidents: stubIncidentService(),
    analytics: stubAnalyticsService(),
    notifications: stubNotificationService(),
    statusPages: stubStatusPageService(),
    readiness: async () => ({ database: 'ok', auth: 'ok' }),
  });
}

describe('input security & injection awareness middleware', () => {
  it('rejects MongoDB/NoSQL operator injection in JSON bodies and query parameters', async () => {
    const app = buildTestApp();
    const token = await authHeader();

    const bodyRes = await client(app)
      .post('/api/v1/monitors')
      .set('Authorization', token)
      .send({ name: { $ne: '' }, url: 'https://api.example.com/health' })
      .expect(400);
    expect(bodyRes.body.error.code).toBe('VALIDATION_ERROR');

    const queryRes = await client(app)
      .get('/api/v1/monitors?search[$ne]=1')
      .set('Authorization', token)
      .expect(400);
    expect(queryRes.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects prototype pollution payloads and unexpected non-object top-level JSON bodies', async () => {
    const app = buildTestApp();
    const token = await authHeader();

    const protoRes = await client(app)
      .post('/api/v1/monitors')
      .set('Authorization', token)
      .set('Content-Type', 'application/json')
      .send('{"__proto__":{"isAdmin":true},"name":"test"}')
      .expect(400);
    expect(protoRes.body.error.code).toBe('VALIDATION_ERROR');

    const arrayRes = await client(app)
      .post('/api/v1/monitors')
      .set('Authorization', token)
      .send(['unexpected-array'])
      .expect(400);
    expect(arrayRes.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects excessively long query values, null bytes, and invalid UUID IDs cleanly', async () => {
    const app = buildTestApp();
    const token = await authHeader();

    await client(app)
      .get(`/api/v1/monitors?search=${'a'.repeat(600)}`)
      .set('Authorization', token)
      .expect(400);

    await client(app)
      .get('/api/v1/monitors?search=bad%00byte')
      .set('Authorization', token)
      .expect(400);

    const sqliId = await client(app)
      .get("/api/v1/monitors/1' OR '1'='1")
      .set('Authorization', token)
      .expect(404);
    expect(sqliId.body.error.code).toBe('MONITOR_NOT_FOUND');
  });

  it('preserves legitimate requests with punctuation in search queries', async () => {
    const app = buildTestApp();
    const token = await authHeader();

    await client(app)
      .get('/api/v1/monitors?search=Payments%20%26%20Checkout')
      .set('Authorization', token)
      .expect(200);
  });
});
