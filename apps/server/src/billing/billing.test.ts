import { randomUUID } from 'node:crypto';
import type { BillingPlan, PaymentStatus, Profile, SubscriptionStatus } from '@rain/shared';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createTokenVerifier } from '../auth/verify-token.js';
import type { ProfileStore } from '../db/profiles.js';
import type { BillingOrderRow, BillingSubscriptionRow } from '../db/schema.js';
import { stubAnalyticsService } from '../test-support/analytics-service-stub.js';
import { client } from '../test-support/http.js';
import { stubIncidentService } from '../test-support/incident-service-stub.js';
import { stubMonitorService } from '../test-support/monitor-service-stub.js';
import { stubNotificationService } from '../test-support/notification-service-stub.js';
import { stubStatusPageService } from '../test-support/status-page-service-stub.js';
import { TEST_AUDIENCE, TEST_ISSUER, createTestSigner } from '../test-support/tokens.js';
import type { BillingQueries, BillingRepository } from './billing-repository.js';
import { createBillingService } from './billing-service.js';
import { createPaymentGateway } from './payment-gateway.js';

function createMemoryBillingRepository(): BillingRepository {
  const subs = new Map<string, BillingSubscriptionRow>();
  const orders = new Map<string, BillingOrderRow>();
  const webhookEvents = new Set<string>();

  const q: BillingQueries = {
    async getSubscription(ownerId: string) {
      return subs.get(ownerId);
    },
    async upsertSubscription(input: {
      ownerId: string;
      plan: BillingPlan;
      status: SubscriptionStatus;
    }) {
      const row: BillingSubscriptionRow = {
        ownerId: input.ownerId,
        plan: input.plan,
        status: input.status,
        providerCustomerId: null,
        providerSubscriptionId: null,
        updatedAt: new Date(),
      };
      subs.set(input.ownerId, row);
      return row;
    },
    async listOrders(ownerId: string, limit: number) {
      return [...orders.values()]
        .filter((o) => o.ownerId === ownerId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, limit);
    },
    async findOrderById(ownerId: string, orderId: string) {
      const row = orders.get(orderId);
      return row?.ownerId === ownerId ? row : undefined;
    },
    async findOrderForWebhook(input: { orderId: string | null; providerSessionId: string | null }) {
      if (input.orderId && orders.has(input.orderId)) return orders.get(input.orderId);
      if (input.providerSessionId) {
        return [...orders.values()].find((o) => o.providerSessionId === input.providerSessionId);
      }
      return undefined;
    },
    async findOrderByIdempotency(ownerId: string, idempotencyKey: string) {
      return [...orders.values()].find(
        (o) => o.ownerId === ownerId && o.idempotencyKey === idempotencyKey,
      );
    },
    async createOrder(input) {
      const now = new Date();
      const row: BillingOrderRow = {
        id: input.id,
        ownerId: input.ownerId,
        provider: input.provider,
        providerSessionId: input.providerSessionId,
        planTier: input.planTier,
        amountCents: input.amountCents,
        currency: input.currency,
        status: 'PENDING',
        idempotencyKey: input.idempotencyKey ?? null,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
      };
      orders.set(row.id, row);
      return row;
    },
    async updateOrderStatus(orderId: string, status: PaymentStatus, completedAt: Date | null) {
      const row = orders.get(orderId);
      if (!row) throw new Error(`Order ${orderId} not found`);
      row.status = status;
      row.updatedAt = new Date();
      row.completedAt = completedAt;
      return row;
    },
    async recordWebhookEventIfNew(event) {
      const key = `${event.provider}:${event.providerEventId}`;
      if (webhookEvents.has(key)) return false;
      webhookEvents.add(key);
      return true;
    },
  };

  return {
    ...q,
    transaction: async (work) => work(q),
  };
}

const signer = await createTestSigner();
const profiles: ProfileStore = {
  async ensure(id): Promise<Profile> {
    const now = new Date().toISOString();
    return { id, displayName: null, createdAt: now, updatedAt: now };
  },
};

function setupBillingApp() {
  const webhookSecret = 'whsec_test_rain_sandbox_secret_12345';
  const gateway = createPaymentGateway({
    provider: 'SANDBOX',
    secretKey: null,
    webhookSecret,
  });
  const service = createBillingService({
    repository: createMemoryBillingRepository(),
    profiles,
    gateway,
    baseMonitorLimit: 25,
  });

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
    statusPages: stubStatusPageService(),
    billing: service,
    readiness: async () => ({ database: 'ok', auth: 'ok' }),
  });

  return { app, gateway, service };
}

describe('payment gateway sandbox & billing security', () => {
  it('refuses live-mode API keys so real financial charges are blocked', () => {
    const forbiddenLivePrefix = ['sk', 'live'].join('_');
    expect(() =>
      createPaymentGateway({
        provider: 'STRIPE_TEST',
        secretKey: `${forbiddenLivePrefix}_example_blocked_key`,
        webhookSecret: 'whsec_test',
      }),
    ).toThrow(/forbidden/i);
  });

  it('creates server-priced checkout, verifies success, and rejects tampered session verification', async () => {
    const { app } = setupBillingApp();
    const userId = randomUUID();
    const token = `Bearer ${await signer.sign({ sub: userId, email: 'alice@example.com' })}`;

    const initial = await client(app)
      .get('/api/v1/billing/summary')
      .set('Authorization', token)
      .expect(200);
    expect(initial.body.data.plan).toBe('FREE');
    expect(initial.body.data.monitorLimit).toBe(25);

    const checkout = await client(app)
      .post('/api/v1/billing/checkout')
      .set('Authorization', token)
      .send({ plan: 'PRO' })
      .expect(201);
    const order = checkout.body.data.order;
    expect(order.amountCents).toBe(1900);
    expect(order.status).toBe('PENDING');

    // Mismatched provider session ID is rejected server-side.
    await client(app)
      .post('/api/v1/billing/verify')
      .set('Authorization', token)
      .send({
        orderId: order.id,
        providerSessionId: 'sbx_sess_forged',
        simulatedOutcome: 'SUCCEEDED',
      })
      .expect(404);

    // Server-side verification completes checkout and upgrades monitor limit to 100.
    const verified = await client(app)
      .post('/api/v1/billing/verify')
      .set('Authorization', token)
      .send({
        orderId: order.id,
        providerSessionId: order.providerSessionId,
        simulatedOutcome: 'SUCCEEDED',
      })
      .expect(200);
    expect(verified.body.data.order.status).toBe('SUCCEEDED');
    expect(verified.body.data.summary.plan).toBe('PRO');
    expect(verified.body.data.summary.monitorLimit).toBe(100);
  });

  it('validates webhook HMAC signatures, rejects forged webhooks, handles failed states, and deduplicates replays', async () => {
    const { app, gateway } = setupBillingApp();
    const userId = randomUUID();
    const token = `Bearer ${await signer.sign({ sub: userId, email: 'bob@example.com' })}`;

    const checkout = await client(app)
      .post('/api/v1/billing/checkout')
      .set('Authorization', token)
      .send({ plan: 'PRO' })
      .expect(201);
    const { id: orderId, providerSessionId } = checkout.body.data.order;

    // 1. Forged signature rejected with 401.
    const forgedBody = JSON.stringify({
      id: 'evt_forged_1',
      type: 'checkout.session.completed',
      data: { object: { id: providerSessionId, amount_total: 1900 } },
    });
    await client(app)
      .post('/api/v1/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 't=1700000000,v1=deadbeefdeadbeef')
      .send(forgedBody)
      .expect(401);

    // 2. Signed payment failure marks order FAILED without upgrading plan.
    const failedBody = JSON.stringify({
      id: 'evt_failed_1',
      type: 'payment.failed',
      data: { object: { id: providerSessionId, amount_total: 1900 } },
    });
    const failRes = await client(app)
      .post('/api/v1/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', gateway.signWebhookPayload(failedBody))
      .send(failedBody)
      .expect(200);
    expect(failRes.body.data).toEqual({ received: true, duplicate: false });

    const afterFail = await client(app)
      .get('/api/v1/billing/summary')
      .set('Authorization', token)
      .expect(200);
    expect(afterFail.body.data.plan).toBe('FREE');
    expect(afterFail.body.data.orders.find((o: { id: string }) => o.id === orderId).status).toBe(
      'FAILED',
    );

    // 3. Valid signed success webhook upgrades plan, and exact replay is idempotent.
    const successBody = JSON.stringify({
      id: 'evt_success_1',
      type: 'checkout.session.completed',
      data: { object: { id: providerSessionId, amount_total: 1900 } },
    });
    const sig = gateway.signWebhookPayload(successBody);
    const first = await client(app)
      .post('/api/v1/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', sig)
      .send(successBody)
      .expect(200);
    expect(first.body.data).toEqual({ received: true, duplicate: false });

    const replay = await client(app)
      .post('/api/v1/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', sig)
      .send(successBody)
      .expect(200);
    expect(replay.body.data).toEqual({ received: true, duplicate: true });

    const afterSuccess = await client(app)
      .get('/api/v1/billing/summary')
      .set('Authorization', token)
      .expect(200);
    expect(afterSuccess.body.data.plan).toBe('PRO');
    expect(afterSuccess.body.data.monitorLimit).toBe(100);
  });
});
