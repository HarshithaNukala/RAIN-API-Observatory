import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  BILLING_PLAN_CATALOG,
  type BillingPlan,
  type PaymentProvider,
  type PaymentStatus,
} from '@rain/shared';
import { AppError } from '../errors.js';

export interface GatewaySessionCreated {
  providerSessionId: string;
  clientToken: string;
  checkoutUrl: string | null;
  amountCents: number;
  currency: string;
}

export interface GatewayWebhookEvent {
  providerEventId: string;
  eventType: string;
  orderId: string | null;
  providerSessionId: string | null;
  amountCents: number | null;
  status: PaymentStatus;
}

export interface PaymentGateway {
  readonly provider: PaymentProvider;
  createCheckoutSession(input: {
    ownerId: string;
    orderId: string;
    plan: BillingPlan;
    appBaseUrl?: string;
  }): Promise<GatewaySessionCreated>;
  verifySession(input: {
    providerSessionId: string;
    currentStatus: PaymentStatus;
    simulatedOutcome?: 'SUCCEEDED' | 'FAILED' | 'CANCELED';
  }): Promise<{ status: PaymentStatus; failureReason: string | null }>;
  signWebhookPayload(rawBody: Buffer | string, timestampSec?: number): string;
  verifyWebhookSignature(rawBody: Buffer, signatureHeader: string | undefined): void;
  parseWebhookEvent(rawBody: Buffer): GatewayWebhookEvent;
}

export interface PaymentGatewayOptions {
  provider: PaymentProvider;
  secretKey: string | null;
  webhookSecret: string;
  fetch?: typeof fetch;
}

/** Rejects live payment credentials so real charges can never run in sandbox/assessment builds. */
export function assertSandboxKeyOnly(provider: PaymentProvider, secretKey: string | null): void {
  if (secretKey && /^sk_live_|^rk_live_/.test(secretKey)) {
    throw new AppError(
      400,
      'PAYMENT_LIVE_MODE_FORBIDDEN',
      'Live payment keys are forbidden; only sandbox/test mode keys are permitted.',
    );
  }
  if (provider === 'STRIPE_TEST' && (!secretKey || !secretKey.startsWith('sk_test_'))) {
    throw new AppError(
      503,
      'BILLING_NOT_CONFIGURED',
      'STRIPE_TEST provider requires a sk_test_* key.',
    );
  }
}

function hmacHex(secret: string, payload: string | Buffer): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

function constantTimeHexEqual(aHex: string, bHex: string): boolean {
  if (aHex.length !== bHex.length || !/^[0-9a-f]+$/i.test(aHex) || !/^[0-9a-f]+$/i.test(bHex)) {
    return false;
  }
  return timingSafeEqual(
    Buffer.from(aHex.toLowerCase(), 'hex'),
    Buffer.from(bHex.toLowerCase(), 'hex'),
  );
}

export function createPaymentGateway(options: PaymentGatewayOptions): PaymentGateway {
  assertSandboxKeyOnly(options.provider, options.secretKey);
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);

  return {
    provider: options.provider,

    async createCheckoutSession({ ownerId, orderId, plan, appBaseUrl }) {
      const spec = BILLING_PLAN_CATALOG[plan];
      if (options.provider === 'SANDBOX') {
        const providerSessionId = `cs_test_${randomBytes(12).toString('hex')}`;
        const clientToken = hmacHex(
          options.webhookSecret,
          `${orderId}:${providerSessionId}:${spec.priceCents}:${ownerId}`,
        );
        return {
          providerSessionId,
          clientToken,
          checkoutUrl: null,
          amountCents: spec.priceCents,
          currency: spec.currency,
        };
      }

      const body = new URLSearchParams({
        mode: 'payment',
        'line_items[0][price_data][currency]': spec.currency,
        'line_items[0][price_data][unit_amount]': String(spec.priceCents),
        'line_items[0][price_data][product_data][name]': spec.name,
        'line_items[0][quantity]': '1',
        'metadata[orderId]': orderId,
        'metadata[ownerId]': ownerId,
        'metadata[plan]': plan,
        success_url: `${appBaseUrl ?? 'http://localhost:5173'}/app/billing?status=success`,
        cancel_url: `${appBaseUrl ?? 'http://localhost:5173'}/app/billing?status=canceled`,
      });
      const res = await doFetch('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${options.secretKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body,
      });
      const data = (await res.json()) as {
        id?: string;
        url?: string;
        error?: { message?: string };
      };
      if (!res.ok || !data.id) {
        throw new AppError(
          502,
          'BILLING_INVALID_STATE',
          data.error?.message ?? 'Stripe test session creation failed',
        );
      }
      return {
        providerSessionId: data.id,
        clientToken: hmacHex(options.webhookSecret, `${orderId}:${data.id}`),
        checkoutUrl: data.url ?? null,
        amountCents: spec.priceCents,
        currency: spec.currency,
      };
    },

    async verifySession({ providerSessionId, currentStatus, simulatedOutcome }) {
      if (currentStatus !== 'PENDING') {
        return { status: currentStatus, failureReason: null };
      }
      if (options.provider === 'SANDBOX') {
        const next = simulatedOutcome ?? 'SUCCEEDED';
        return {
          status: next,
          failureReason:
            next === 'FAILED'
              ? 'Simulated sandbox card decline'
              : next === 'CANCELED'
                ? 'Checkout canceled by user'
                : null,
        };
      }

      const res = await doFetch(
        `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(providerSessionId)}`,
        { headers: { Authorization: `Bearer ${options.secretKey}` } },
      );
      const data = (await res.json()) as { payment_status?: string; status?: string };
      if (!res.ok) {
        throw new AppError(502, 'BILLING_INVALID_STATE', 'Unable to verify Stripe test session');
      }
      if (data.payment_status === 'paid') return { status: 'SUCCEEDED', failureReason: null };
      if (data.status === 'expired')
        return { status: 'CANCELED', failureReason: 'Session expired' };
      return { status: 'PENDING', failureReason: null };
    },

    signWebhookPayload(rawBody, timestampSec = Math.floor(Date.now() / 1000)) {
      const payload = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
      const sig = hmacHex(options.webhookSecret, `${timestampSec}.${payload}`);
      return `t=${timestampSec},v1=${sig}`;
    },

    verifyWebhookSignature(rawBody, signatureHeader) {
      if (!signatureHeader) {
        throw new AppError(401, 'PAYMENT_SIGNATURE_INVALID', 'Missing webhook signature header');
      }
      const rawText = rawBody.toString('utf8');
      if (signatureHeader.includes('v1=')) {
        const parts = Object.fromEntries(
          signatureHeader.split(',').map((kv) => kv.split('=').map((s) => s.trim())),
        );
        const ts = parts.t;
        const v1 = parts.v1;
        if (!ts || !v1) {
          throw new AppError(
            401,
            'PAYMENT_SIGNATURE_INVALID',
            'Malformed webhook signature header',
          );
        }
        const expected = hmacHex(options.webhookSecret, `${ts}.${rawText}`);
        if (!constantTimeHexEqual(expected, v1)) {
          throw new AppError(401, 'PAYMENT_SIGNATURE_INVALID', 'Invalid webhook signature');
        }
        return;
      }

      const candidate = signatureHeader.replace(/^sha256=/i, '').trim();
      const expected = hmacHex(options.webhookSecret, rawBody);
      if (!constantTimeHexEqual(expected, candidate)) {
        throw new AppError(401, 'PAYMENT_SIGNATURE_INVALID', 'Invalid webhook signature');
      }
    },

    parseWebhookEvent(rawBody) {
      const parsed = JSON.parse(rawBody.toString('utf8')) as {
        id?: string;
        type?: string;
        data?: {
          object?: {
            id?: string;
            amount_total?: number;
            payment_status?: string;
            metadata?: { orderId?: string };
          };
        };
        orderId?: string;
        providerSessionId?: string;
        amountCents?: number;
        status?: PaymentStatus;
      };
      const eventId = parsed.id;
      const eventType = parsed.type;
      if (!eventId || !eventType) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Webhook payload requires id and type');
      }
      const obj = parsed.data?.object;
      const status: PaymentStatus =
        parsed.status ??
        (eventType === 'checkout.session.completed' || obj?.payment_status === 'paid'
          ? 'SUCCEEDED'
          : eventType === 'checkout.session.expired'
            ? 'CANCELED'
            : eventType === 'payment_intent.payment_failed' ||
                eventType === 'payment.failed' ||
                eventType === 'checkout.session.async_payment_failed'
              ? 'FAILED'
              : 'PENDING');
      return {
        providerEventId: eventId,
        eventType,
        orderId: parsed.orderId ?? obj?.metadata?.orderId ?? null,
        providerSessionId: parsed.providerSessionId ?? obj?.id ?? null,
        amountCents: parsed.amountCents ?? obj?.amount_total ?? null,
        status,
      };
    },
  };
}
