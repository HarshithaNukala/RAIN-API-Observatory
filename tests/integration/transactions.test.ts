import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createBillingRepository } from '../../apps/server/src/billing/billing-repository.js';
import { createBillingService } from '../../apps/server/src/billing/billing-service.js';
import { createPaymentGateway } from '../../apps/server/src/billing/payment-gateway.js';
import { createProfileStore } from '../../apps/server/src/db/profiles.js';
import {
  billingOrders,
  billingSubscriptions,
  billingWebhookEvents,
  monitorHeaders,
  monitors,
} from '../../apps/server/src/db/schema.js';
import { createHarness, type Harness, type TestUser } from './harness.js';

describe('PostgreSQL transactions & rollback guarantees (integration)', () => {
  let h: Harness;
  let user: TestUser;

  beforeAll(async () => {
    h = await createHarness({ maxMonitorsPerUser: 25 });
    user = await h.createUser();
  });

  afterAll(async () => {
    await h?.close();
  });

  beforeEach(async () => {
    await h.db.delete(billingWebhookEvents);
    await h.db.delete(billingOrders);
    await h.db.delete(billingSubscriptions);
    await h.db.delete(monitors);
  });

  it('commits monitor + headers atomically and rolls back partial writes when a later insert fails', async () => {
    await createProfileStore(h.db).ensure(user.id);

    // Rollback test: insert a monitor inside a transaction, then fail on a duplicate header name
    // constraint violation. Neither the monitor nor any header row may remain committed.
    const failedMonitorId = randomUUID();
    await expect(
      h.db.transaction(async (tx) => {
        await tx.insert(monitors).values({
          id: failedMonitorId,
          ownerId: user.id,
          name: 'Rolled Back Monitor',
          url: 'https://api.example.com/health',
          method: 'GET',
          expectedStatusCode: 200,
          timeoutMs: 5000,
          latencyThresholdMs: 1000,
          checkIntervalSeconds: 60,
        });
        await tx.insert(monitorHeaders).values({
          monitorId: failedMonitorId,
          headerName: 'Authorization',
          valueCiphertext: 'a',
          valueIv: 'b',
          valueAuthTag: 'c',
          encryptionKeyVersion: 1,
        });
        await tx.insert(monitorHeaders).values({
          monitorId: failedMonitorId,
          headerName: 'Authorization',
          valueCiphertext: 'd',
          valueIv: 'e',
          valueAuthTag: 'f',
          encryptionKeyVersion: 1,
        });
      }),
    ).rejects.toThrow();

    expect(await h.db.select().from(monitors).where(eq(monitors.id, failedMonitorId))).toHaveLength(
      0,
    );
    expect(
      await h.db.select().from(monitorHeaders).where(eq(monitorHeaders.monitorId, failedMonitorId)),
    ).toHaveLength(0);

    // Commit test: valid multi-table write succeeds atomically.
    const committedMonitorId = randomUUID();
    await h.db.transaction(async (tx) => {
      await tx.insert(monitors).values({
        id: committedMonitorId,
        ownerId: user.id,
        name: 'Committed Monitor',
        url: 'https://api.example.com/health',
        method: 'GET',
        expectedStatusCode: 200,
        timeoutMs: 5000,
        latencyThresholdMs: 1000,
        checkIntervalSeconds: 60,
      });
      await tx.insert(monitorHeaders).values({
        monitorId: committedMonitorId,
        headerName: 'X-Api-Key',
        valueCiphertext: 'a',
        valueIv: 'b',
        valueAuthTag: 'c',
        encryptionKeyVersion: 1,
      });
    });

    expect(
      await h.db.select().from(monitors).where(eq(monitors.id, committedMonitorId)),
    ).toHaveLength(1);
    expect(
      await h.db
        .select()
        .from(monitorHeaders)
        .where(eq(monitorHeaders.monitorId, committedMonitorId)),
    ).toHaveLength(1);
  });

  it('commits billing upgrade atomically on valid webhook and rolls back on amount mismatch', async () => {
    const webhookSecret = 'whsec_pg_tx_test_secret_12345';
    const gateway = createPaymentGateway({
      provider: 'SANDBOX',
      secretKey: null,
      webhookSecret,
    });
    const billing = createBillingService({
      repository: createBillingRepository(h.db),
      profiles: createProfileStore(h.db),
      gateway,
      baseMonitorLimit: 25,
    });

    const session = await billing.createCheckout(user.id, { plan: 'PRO' });

    // Tampered amount inside signed payload aborts the transaction AFTER inserting webhook event row:
    // webhook event row MUST roll back cleanly so order & subscription stay untouched.
    const badAmountBody = JSON.stringify({
      id: 'evt_bad_amt_1',
      type: 'checkout.session.completed',
      data: { object: { id: session.order.providerSessionId, amount_total: 100 } },
    });
    await expect(
      billing.handleWebhook({
        rawBody: Buffer.from(badAmountBody),
        signatureHeader: gateway.signWebhookPayload(badAmountBody),
      }),
    ).rejects.toThrow(/amount/i);

    expect(await h.db.select().from(billingWebhookEvents)).toHaveLength(0);
    expect(await billing.resolveMonitorLimit(user.id, 25)).toBe(25);

    // Valid webhook commits order status, webhook event log, and PRO subscription together.
    const okBody = JSON.stringify({
      id: 'evt_ok_1',
      type: 'checkout.session.completed',
      data: { object: { id: session.order.providerSessionId, amount_total: 1900 } },
    });
    const sig = gateway.signWebhookPayload(okBody);
    expect(
      await billing.handleWebhook({ rawBody: Buffer.from(okBody), signatureHeader: sig }),
    ).toEqual({
      received: true,
      duplicate: false,
    });
    // Replay is idempotent.
    expect(
      await billing.handleWebhook({ rawBody: Buffer.from(okBody), signatureHeader: sig }),
    ).toEqual({
      received: true,
      duplicate: true,
    });

    expect(await billing.resolveMonitorLimit(user.id, 25)).toBe(100);
    const [orderRow] = await h.db
      .select()
      .from(billingOrders)
      .where(eq(billingOrders.id, session.order.id));
    const [subRow] = await h.db
      .select()
      .from(billingSubscriptions)
      .where(eq(billingSubscriptions.ownerId, user.id));
    expect(orderRow?.status).toBe('SUCCEEDED');
    expect(subRow?.plan).toBe('PRO');
  });
});
