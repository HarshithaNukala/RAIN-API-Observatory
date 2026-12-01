import { createHash, randomUUID } from 'node:crypto';
import {
  BILLING_PLAN_CATALOG,
  type BillingOrder,
  type BillingPlan,
  type BillingSummary,
  type CheckoutSession,
  type CreateCheckoutInput,
  type PaymentProvider,
  type PaymentStatus,
  type SubscriptionStatus,
  type VerifyCheckoutInput,
  type VerifyCheckoutResult,
} from '@rain/shared';
import type { ProfileStore } from '../db/profiles.js';
import type { BillingOrderRow } from '../db/schema.js';
import { AppError } from '../errors.js';
import { NOOP_REALTIME_PUBLISHER, type RealtimePublisher } from '../realtime/ws-hub.js';
import type { BillingRepository } from './billing-repository.js';
import type { PaymentGateway } from './payment-gateway.js';

export interface BillingService {
  summary(ownerId: string): Promise<BillingSummary>;
  createCheckout(ownerId: string, input: CreateCheckoutInput): Promise<CheckoutSession>;
  verifyCheckout(ownerId: string, input: VerifyCheckoutInput): Promise<VerifyCheckoutResult>;
  handleWebhook(input: {
    rawBody: Buffer;
    signatureHeader: string | undefined;
  }): Promise<{ received: true; duplicate: boolean }>;
  resolveMonitorLimit(ownerId: string, defaultLimit: number): Promise<number>;
}

export interface BillingServiceDependencies {
  repository: BillingRepository;
  profiles: ProfileStore;
  gateway: PaymentGateway;
  realtime?: RealtimePublisher;
  baseMonitorLimit: number;
  now?: () => Date;
}

function toOrder(row: BillingOrderRow): BillingOrder {
  return {
    id: row.id,
    provider: row.provider as PaymentProvider,
    providerSessionId: row.providerSessionId,
    planTier: row.planTier as BillingPlan,
    amountCents: row.amountCents,
    currency: row.currency,
    status: row.status as PaymentStatus,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
  };
}

export function createBillingService(deps: BillingServiceDependencies): BillingService {
  const { repository, profiles, gateway, baseMonitorLimit } = deps;
  const realtime = deps.realtime ?? NOOP_REALTIME_PUBLISHER;
  const now = deps.now ?? (() => new Date());

  const monitorLimitForPlan = (plan: BillingPlan) =>
    plan === 'PRO'
      ? Math.max(baseMonitorLimit, BILLING_PLAN_CATALOG.PRO.monitorLimit)
      : baseMonitorLimit;

  async function buildSummary(ownerId: string): Promise<BillingSummary> {
    const [sub, orders] = await Promise.all([
      repository.getSubscription(ownerId),
      repository.listOrders(ownerId, 20),
    ]);
    const plan: BillingPlan = (sub?.plan as BillingPlan | undefined) ?? 'FREE';
    const subscriptionStatus: SubscriptionStatus =
      (sub?.status as SubscriptionStatus | undefined) ?? 'ACTIVE';
    return {
      plan,
      subscriptionStatus,
      monitorLimit: monitorLimitForPlan(plan),
      sandboxMode: true,
      provider: gateway.provider,
      orders: orders.map(toOrder),
    };
  }

  async function publishBillingUpdate(ownerId: string, plan: BillingPlan): Promise<void> {
    await realtime.publish(ownerId, {
      type: 'billing.updated',
      timestamp: now().toISOString(),
      payload: { plan, monitorLimit: monitorLimitForPlan(plan) },
    });
  }

  return {
    summary: buildSummary,

    async createCheckout(ownerId, input) {
      await profiles.ensure(ownerId);
      if (input.idempotencyKey) {
        const existing = await repository.findOrderByIdempotency(ownerId, input.idempotencyKey);
        if (existing) {
          return {
            order: toOrder(existing),
            clientSecretToken: gateway.signWebhookPayload(existing.id),
            checkoutUrl: null,
          };
        }
      }

      const orderId = randomUUID();
      const session = await gateway.createCheckoutSession({
        ownerId,
        orderId,
        plan: input.plan,
      });
      const row = await repository.createOrder({
        id: orderId,
        ownerId,
        provider: gateway.provider,
        providerSessionId: session.providerSessionId,
        planTier: input.plan,
        amountCents: session.amountCents,
        currency: session.currency,
        ...(input.idempotencyKey !== undefined && { idempotencyKey: input.idempotencyKey }),
      });
      return {
        order: toOrder(row),
        clientSecretToken: session.clientToken,
        checkoutUrl: session.checkoutUrl,
      };
    },

    async verifyCheckout(ownerId, input) {
      const existing = await repository.findOrderById(ownerId, input.orderId);
      if (!existing || existing.providerSessionId !== input.providerSessionId) {
        throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment order not found');
      }

      const verification = await gateway.verifySession({
        providerSessionId: existing.providerSessionId,
        currentStatus: existing.status as PaymentStatus,
        ...(input.simulatedOutcome !== undefined && { simulatedOutcome: input.simulatedOutcome }),
      });

      const updated = await repository.transaction(async (tx) => {
        if (verification.status === existing.status) {
          return existing;
        }
        const completedAt = verification.status === 'PENDING' ? null : now();
        const saved = await tx.updateOrderStatus(existing.id, verification.status, completedAt);
        if (verification.status === 'SUCCEEDED') {
          await tx.upsertSubscription({
            ownerId,
            plan: existing.planTier as BillingPlan,
            status: 'ACTIVE',
          });
        }
        return saved;
      });

      if (verification.status === 'SUCCEEDED' && existing.status !== 'SUCCEEDED') {
        await publishBillingUpdate(ownerId, existing.planTier as BillingPlan);
      }

      return {
        order: toOrder(updated),
        summary: await buildSummary(ownerId),
      };
    },

    async handleWebhook({ rawBody, signatureHeader }) {
      gateway.verifyWebhookSignature(rawBody, signatureHeader);
      const event = gateway.parseWebhookEvent(rawBody);
      const payloadHash = createHash('sha256').update(rawBody).digest('hex');

      const result = await repository.transaction(async (tx) => {
        const order = await tx.findOrderForWebhook({
          orderId: event.orderId,
          providerSessionId: event.providerSessionId,
        });
        const isNew = await tx.recordWebhookEventIfNew({
          provider: gateway.provider,
          providerEventId: event.providerEventId,
          eventType: event.eventType,
          orderId: order?.id ?? null,
          signatureVerified: true,
          payloadHash,
        });
        if (!isNew) {
          return { duplicate: true as const, upgradedOwnerId: null as string | null, plan: null };
        }
        if (order) {
          if (event.amountCents !== null && event.amountCents !== order.amountCents) {
            throw new AppError(
              400,
              'PAYMENT_AMOUNT_MISMATCH',
              'Webhook payment amount does not match server order total',
            );
          }
          const completedAt = event.status === 'PENDING' ? null : now();
          await tx.updateOrderStatus(order.id, event.status, completedAt);
          if (event.status === 'SUCCEEDED') {
            const plan = order.planTier as BillingPlan;
            await tx.upsertSubscription({ ownerId: order.ownerId, plan, status: 'ACTIVE' });
            return { duplicate: false as const, upgradedOwnerId: order.ownerId, plan };
          }
        }
        return { duplicate: false as const, upgradedOwnerId: null as string | null, plan: null };
      });

      if (result.upgradedOwnerId && result.plan) {
        await publishBillingUpdate(result.upgradedOwnerId, result.plan);
      }
      return { received: true, duplicate: result.duplicate };
    },

    async resolveMonitorLimit(ownerId, defaultLimit) {
      const sub = await repository.getSubscription(ownerId);
      return sub?.plan === 'PRO' && sub.status === 'ACTIVE'
        ? Math.max(defaultLimit, BILLING_PLAN_CATALOG.PRO.monitorLimit)
        : defaultLimit;
    },
  };
}
