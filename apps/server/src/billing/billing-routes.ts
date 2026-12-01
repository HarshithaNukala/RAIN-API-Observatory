import {
  CreateCheckoutSchema,
  VerifyCheckoutSchema,
  type BillingSummary,
  type CheckoutSession,
  type DataEnvelope,
  type VerifyCheckoutResult,
} from '@rain/shared';
import express, { Router } from 'express';
import { currentUser } from '../auth/require-auth.js';
import { AppError } from '../errors.js';
import type { BillingService } from './billing-service.js';

/** Authenticated workspace billing endpoints. Mounted behind `requireAuth`. */
export function billingRouter(service: BillingService): Router {
  const router = Router();

  router.get('/billing/summary', async (req, res) => {
    const body: DataEnvelope<BillingSummary> = {
      data: await service.summary(currentUser(req).id),
    };
    res.json(body);
  });

  router.post('/billing/checkout', async (req, res) => {
    const input = CreateCheckoutSchema.parse(req.body ?? {});
    const body: DataEnvelope<CheckoutSession> = {
      data: await service.createCheckout(currentUser(req).id, input),
    };
    res.status(201).json(body);
  });

  router.post('/billing/verify', async (req, res) => {
    const input = VerifyCheckoutSchema.parse(req.body);
    const body: DataEnvelope<VerifyCheckoutResult> = {
      data: await service.verifyCheckout(currentUser(req).id, input),
    };
    res.json(body);
  });

  return router;
}

/**
 * Unauthenticated payment webhook receiver; mounted BEFORE `express.json()` and `requireAuth` so
 * raw body bytes remain intact for constant-time HMAC signature verification.
 */
export function billingWebhookRouter(service: BillingService): Router {
  const router = Router();

  router.post(
    '/billing/webhook',
    express.raw({ type: 'application/json', limit: '128kb' }),
    async (req, res) => {
      if (!Buffer.isBuffer(req.body)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Webhook expects raw application/json body');
      }
      const signature = req.get('stripe-signature') ?? req.get('x-rain-signature');
      const result = await service.handleWebhook({ rawBody: req.body, signatureHeader: signature });
      res.json({ data: result });
    },
  );

  return router;
}
