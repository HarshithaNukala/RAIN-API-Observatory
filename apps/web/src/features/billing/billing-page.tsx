import { BILLING_PLAN_CATALOG, type CheckoutSession, type PaymentStatus } from '@rain/shared';
import { CheckCircle2, CreditCard, ShieldCheck, Sparkles, XCircle } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Accent, ErrorState, PageHeader } from '@/components/page';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  IconBadge,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Badge } from '@/components/ui/misc';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { ApiError } from '@/lib/api-client';
import { useBillingSummary, useCreateCheckout, useVerifyCheckout } from './api';

const STATUS_BADGE: Record<
  PaymentStatus,
  { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }
> = {
  SUCCEEDED: { label: 'Succeeded', tone: 'success' },
  PENDING: { label: 'Pending', tone: 'warning' },
  FAILED: { label: 'Failed', tone: 'danger' },
  CANCELED: { label: 'Canceled', tone: 'neutral' },
};

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function BillingPage() {
  const summary = useBillingSummary();
  const checkout = useCreateCheckout();
  const verify = useVerifyCheckout();
  const [activeSession, setActiveSession] = useState<CheckoutSession | null>(null);

  async function startProCheckout() {
    try {
      const session = await checkout.mutateAsync({ plan: 'PRO' });
      setActiveSession(session);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not start sandbox checkout.');
    }
  }

  async function completeSandboxPayment(outcome: 'SUCCEEDED' | 'FAILED' | 'CANCELED') {
    if (!activeSession) return;
    try {
      const res = await verify.mutateAsync({
        orderId: activeSession.order.id,
        providerSessionId: activeSession.order.providerSessionId,
        simulatedOutcome: outcome,
      });
      setActiveSession(null);
      if (res.order.status === 'SUCCEEDED') {
        toast.success('Workspace upgraded to RAIN Pro (Sandbox). Quota is now 100 monitors.');
      } else if (res.order.status === 'FAILED') {
        toast.error('Sandbox payment failed cleanly; plan remains unchanged.');
      } else {
        toast.message('Sandbox checkout canceled.');
      }
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Payment verification failed.');
    }
  }

  return (
    <div className="grid gap-6 sm:gap-7">
      <PageHeader
        eyebrow="Workspace"
        title={
          <>
            Plan &amp; <Accent>Billing</Accent>
          </>
        }
        description="Sandbox test-mode subscription management. Prices and verification stay strictly server-side."
      />

      <Alert variant="info">
        <ShieldCheck className="size-4" aria-hidden />
        <span>
          <strong>Sandbox test mode active.</strong> No real cards or financial charges are
          processed; server verification and signed webhooks control quota entitlements.
        </span>
      </Alert>

      {summary.isPending ? (
        <Skeleton className="h-56 rounded-2xl" />
      ) : summary.isError ? (
        <ErrorState
          title="Couldn't load billing summary"
          error={summary.error}
          onRetry={() => void summary.refetch()}
          retrying={summary.isFetching}
        />
      ) : (
        <>
          <div className="grid gap-6 md:grid-cols-2">
            <Card>
              <CardHeader>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <CardTitle>{BILLING_PLAN_CATALOG[summary.data.plan].name}</CardTitle>
                    <CardDescription>
                      Current workspace plan ({summary.data.provider})
                    </CardDescription>
                  </div>
                  <IconBadge>
                    <CreditCard aria-hidden />
                  </IconBadge>
                </div>
              </CardHeader>
              <CardContent className="grid gap-3 text-sm">
                <div className="flex items-center justify-between border-b border-border/70 pb-2">
                  <span className="text-muted-foreground">Plan tier</span>
                  <Badge tone={summary.data.plan === 'PRO' ? 'success' : 'neutral'}>
                    {summary.data.plan}
                  </Badge>
                </div>
                <div className="flex items-center justify-between border-b border-border/70 pb-2">
                  <span className="text-muted-foreground">Monitor allowance</span>
                  <span className="font-semibold">{summary.data.monitorLimit} monitors</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Subscription status</span>
                  <span className="font-medium">{summary.data.subscriptionStatus}</span>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <CardTitle>{BILLING_PLAN_CATALOG.PRO.name}</CardTitle>
                    <CardDescription>{BILLING_PLAN_CATALOG.PRO.description}</CardDescription>
                  </div>
                  <IconBadge>
                    <Sparkles aria-hidden />
                  </IconBadge>
                </div>
              </CardHeader>
              <CardContent className="grid gap-4">
                <p className="text-2xl font-bold">
                  ${(BILLING_PLAN_CATALOG.PRO.priceCents / 100).toFixed(2)}{' '}
                  <span className="text-sm font-normal text-muted-foreground">/ month (test)</span>
                </p>
                {summary.data.plan === 'PRO' ? (
                  <p className="flex items-center gap-2 text-sm font-medium text-status-healthy-fg">
                    <CheckCircle2 className="size-4" aria-hidden />
                    PRO workspace entitlement active
                  </p>
                ) : (
                  <Button onClick={() => void startProCheckout()} disabled={checkout.isPending}>
                    {checkout.isPending ? <Spinner label="Creating checkout" /> : null}
                    Upgrade to Pro (Sandbox)
                  </Button>
                )}
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle>Payment orders</CardTitle>
              <CardDescription>
                Server-recorded checkout attempts and webhook states.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {summary.data.orders.length === 0 ? (
                <p className="text-sm text-muted-foreground">No sandbox orders recorded yet.</p>
              ) : (
                <ul className="divide-y divide-border" aria-label="Payment orders">
                  {summary.data.orders.map((order) => {
                    const badge = STATUS_BADGE[order.status];
                    return (
                      <li
                        key={order.id}
                        className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
                      >
                        <div className="grid gap-0.5">
                          <span className="font-medium">
                            {order.planTier} · ${(order.amountCents / 100).toFixed(2)}{' '}
                            {order.currency.toUpperCase()}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            Session {order.providerSessionId} ·{' '}
                            {dateFmt.format(new Date(order.createdAt))}
                          </span>
                        </div>
                        <Badge tone={badge.tone}>{badge.label}</Badge>
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>
        </>
      )}

      <Dialog
        open={activeSession !== null}
        onOpenChange={(open) => !open && setActiveSession(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Sandbox Checkout Confirmation</DialogTitle>
            <DialogDescription>
              Order created on the server ($19.00 USD). Choose a test outcome to verify server-side
              completion without handling real payment credentials.
            </DialogDescription>
          </DialogHeader>
          {activeSession && (
            <p className="rounded-lg bg-muted p-3 font-mono text-xs break-all">
              Session: {activeSession.order.providerSessionId}
            </p>
          )}
          <DialogFooter className="flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={verify.isPending}
              onClick={() => void completeSandboxPayment('CANCELED')}
            >
              Cancel payment
            </Button>
            <Button
              variant="destructive"
              disabled={verify.isPending}
              onClick={() => void completeSandboxPayment('FAILED')}
            >
              <XCircle className="size-4" aria-hidden />
              Simulate failure
            </Button>
            <Button
              disabled={verify.isPending}
              onClick={() => void completeSandboxPayment('SUCCEEDED')}
            >
              {verify.isPending ? (
                <Spinner label="Verifying" />
              ) : (
                <CheckCircle2 className="size-4" aria-hidden />
              )}
              Complete test payment
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
