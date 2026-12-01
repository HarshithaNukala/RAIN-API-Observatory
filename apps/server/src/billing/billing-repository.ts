import type { BillingPlan, PaymentProvider, PaymentStatus, SubscriptionStatus } from '@rain/shared';
import { and, desc, eq, or } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import {
  billingOrders,
  billingSubscriptions,
  billingWebhookEvents,
  type BillingOrderRow,
  type BillingSubscriptionRow,
} from '../db/schema.js';

export interface BillingWebhookInsert {
  provider: PaymentProvider;
  providerEventId: string;
  eventType: string;
  orderId: string | null;
  signatureVerified: boolean;
  payloadHash: string;
}

export interface BillingQueries {
  getSubscription(ownerId: string): Promise<BillingSubscriptionRow | undefined>;
  upsertSubscription(input: {
    ownerId: string;
    plan: BillingPlan;
    status: SubscriptionStatus;
  }): Promise<BillingSubscriptionRow>;
  createOrder(input: {
    id: string;
    ownerId: string;
    provider: PaymentProvider;
    providerSessionId: string;
    planTier: BillingPlan;
    amountCents: number;
    currency: string;
    idempotencyKey?: string;
  }): Promise<BillingOrderRow>;
  findOrderById(ownerId: string, orderId: string): Promise<BillingOrderRow | undefined>;
  findOrderByIdempotency(
    ownerId: string,
    idempotencyKey: string,
  ): Promise<BillingOrderRow | undefined>;
  findOrderForWebhook(input: {
    orderId: string | null;
    providerSessionId: string | null;
  }): Promise<BillingOrderRow | undefined>;
  updateOrderStatus(
    orderId: string,
    status: PaymentStatus,
    completedAt: Date | null,
  ): Promise<BillingOrderRow>;
  listOrders(ownerId: string, limit: number): Promise<BillingOrderRow[]>;
  recordWebhookEventIfNew(event: BillingWebhookInsert): Promise<boolean>;
}

export interface BillingRepository extends BillingQueries {
  transaction<T>(work: (tx: BillingQueries) => Promise<T>): Promise<T>;
}

type Executor = Database | Parameters<Parameters<Database['transaction']>[0]>[0];

function queries(db: Executor): BillingQueries {
  return {
    async getSubscription(ownerId) {
      const [row] = await db
        .select()
        .from(billingSubscriptions)
        .where(eq(billingSubscriptions.ownerId, ownerId))
        .limit(1);
      return row;
    },

    async upsertSubscription({ ownerId, plan, status }) {
      const now = new Date();
      const [row] = await db
        .insert(billingSubscriptions)
        .values({ ownerId, plan, status, updatedAt: now })
        .onConflictDoUpdate({
          target: billingSubscriptions.ownerId,
          set: { plan, status, updatedAt: now },
        })
        .returning();
      if (!row) throw new Error('Billing subscription upsert returned no row');
      return row;
    },

    async createOrder(input) {
      const [row] = await db
        .insert(billingOrders)
        .values({
          id: input.id,
          ownerId: input.ownerId,
          provider: input.provider,
          providerSessionId: input.providerSessionId,
          planTier: input.planTier,
          amountCents: input.amountCents,
          currency: input.currency,
          status: 'PENDING',
          idempotencyKey: input.idempotencyKey ?? null,
        })
        .returning();
      if (!row) throw new Error('Billing order insert returned no row');
      return row;
    },

    async findOrderById(ownerId, orderId) {
      const [row] = await db
        .select()
        .from(billingOrders)
        .where(and(eq(billingOrders.id, orderId), eq(billingOrders.ownerId, ownerId)))
        .limit(1);
      return row;
    },

    async findOrderByIdempotency(ownerId, idempotencyKey) {
      const [row] = await db
        .select()
        .from(billingOrders)
        .where(
          and(eq(billingOrders.ownerId, ownerId), eq(billingOrders.idempotencyKey, idempotencyKey)),
        )
        .limit(1);
      return row;
    },

    async findOrderForWebhook({ orderId, providerSessionId }) {
      if (orderId && providerSessionId) {
        const [row] = await db
          .select()
          .from(billingOrders)
          .where(
            or(
              eq(billingOrders.id, orderId),
              eq(billingOrders.providerSessionId, providerSessionId),
            ),
          )
          .limit(1);
        return row;
      }
      if (orderId) {
        const [row] = await db
          .select()
          .from(billingOrders)
          .where(eq(billingOrders.id, orderId))
          .limit(1);
        return row;
      }
      if (providerSessionId) {
        const [row] = await db
          .select()
          .from(billingOrders)
          .where(eq(billingOrders.providerSessionId, providerSessionId))
          .limit(1);
        return row;
      }
      return undefined;
    },

    async updateOrderStatus(orderId, status, completedAt) {
      const [row] = await db
        .update(billingOrders)
        .set({ status, completedAt, updatedAt: new Date() })
        .where(eq(billingOrders.id, orderId))
        .returning();
      if (!row) throw new Error('Billing order update returned no row');
      return row;
    },

    async listOrders(ownerId, limit) {
      return db
        .select()
        .from(billingOrders)
        .where(eq(billingOrders.ownerId, ownerId))
        .orderBy(desc(billingOrders.createdAt))
        .limit(limit);
    },

    async recordWebhookEventIfNew(event) {
      const inserted = await db
        .insert(billingWebhookEvents)
        .values(event)
        .onConflictDoNothing({
          target: [billingWebhookEvents.provider, billingWebhookEvents.providerEventId],
        })
        .returning({ id: billingWebhookEvents.id });
      return inserted.length > 0;
    },
  };
}

export function createBillingRepository(db: Database): BillingRepository {
  return {
    ...queries(db),
    transaction: (work) => db.transaction((tx) => work(queries(tx))),
  };
}
