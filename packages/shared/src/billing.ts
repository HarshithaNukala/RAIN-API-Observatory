import { z } from 'zod';

export const BILLING_PLANS = ['FREE', 'PRO'] as const;
export const BillingPlanSchema = z.enum(BILLING_PLANS);
export type BillingPlan = z.infer<typeof BillingPlanSchema>;

export const SUBSCRIPTION_STATUSES = ['ACTIVE', 'PAST_DUE', 'CANCELED'] as const;
export const SubscriptionStatusSchema = z.enum(SUBSCRIPTION_STATUSES);
export type SubscriptionStatus = z.infer<typeof SubscriptionStatusSchema>;

export const PAYMENT_STATUSES = ['PENDING', 'SUCCEEDED', 'FAILED', 'CANCELED'] as const;
export const PaymentStatusSchema = z.enum(PAYMENT_STATUSES);
export type PaymentStatus = z.infer<typeof PaymentStatusSchema>;

export const PAYMENT_PROVIDERS = ['STRIPE_TEST', 'SANDBOX'] as const;
export const PaymentProviderSchema = z.enum(PAYMENT_PROVIDERS);
export type PaymentProvider = z.infer<typeof PaymentProviderSchema>;

export const BILLING_PLAN_CATALOG: Record<
  BillingPlan,
  { name: string; priceCents: number; currency: 'usd'; monitorLimit: number; description: string }
> = {
  FREE: {
    name: 'Free Observatory',
    priceCents: 0,
    currency: 'usd',
    monitorLimit: 25,
    description: 'Standard API monitoring workspace up to 25 monitors.',
  },
  PRO: {
    name: 'RAIN Pro (Sandbox)',
    priceCents: 1900,
    currency: 'usd',
    monitorLimit: 100,
    description: 'Expanded observatory quota up to 100 monitors (sandbox/test mode only).',
  },
};

export const CreateCheckoutSchema = z.strictObject({
  plan: z.literal('PRO'),
  idempotencyKey: z.string().trim().min(4).max(120).optional(),
});
export type CreateCheckoutInput = z.infer<typeof CreateCheckoutSchema>;

export const VerifyCheckoutSchema = z.strictObject({
  orderId: z.uuid(),
  providerSessionId: z.string().trim().min(4).max(160),
  /** Only honored when provider is SANDBOX to demonstrate test outcomes cleanly; verified server-side. */
  simulatedOutcome: z.enum(['SUCCEEDED', 'FAILED', 'CANCELED']).optional(),
});
export type VerifyCheckoutInput = z.infer<typeof VerifyCheckoutSchema>;

export const BillingOrderSchema = z.object({
  id: z.uuid(),
  planTier: BillingPlanSchema,
  provider: PaymentProviderSchema,
  providerSessionId: z.string(),
  amountCents: z.number().int().nonnegative(),
  currency: z.string().min(3).max(8),
  status: PaymentStatusSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  completedAt: z.iso.datetime().nullable(),
});
export type BillingOrder = z.infer<typeof BillingOrderSchema>;

export const BillingSummarySchema = z.object({
  plan: BillingPlanSchema,
  subscriptionStatus: SubscriptionStatusSchema,
  monitorLimit: z.number().int().positive(),
  sandboxMode: z.literal(true),
  provider: PaymentProviderSchema,
  orders: z.array(BillingOrderSchema),
});
export type BillingSummary = z.infer<typeof BillingSummarySchema>;

export const CheckoutSessionSchema = z.object({
  order: BillingOrderSchema,
  clientSecretToken: z.string().min(16),
  checkoutUrl: z.string().nullable(),
});
export type CheckoutSession = z.infer<typeof CheckoutSessionSchema>;

export const VerifyCheckoutResultSchema = z.object({
  order: BillingOrderSchema,
  summary: BillingSummarySchema,
});
export type VerifyCheckoutResult = z.infer<typeof VerifyCheckoutResultSchema>;
