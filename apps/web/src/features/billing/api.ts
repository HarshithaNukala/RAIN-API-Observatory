import {
  BillingSummarySchema,
  CheckoutSessionSchema,
  VerifyCheckoutResultSchema,
  type CreateCheckoutInput,
  type VerifyCheckoutInput,
} from '@rain/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/auth/auth-context';
import { monitorKeys } from '@/features/monitors/api';

export const billingKeys = {
  all: ['billing'] as const,
  summary: () => [...billingKeys.all, 'summary'] as const,
};

export function useBillingSummary() {
  const { api } = useAuth();
  return useQuery({
    queryKey: billingKeys.summary(),
    queryFn: () => api.get('/api/v1/billing/summary', BillingSummarySchema),
  });
}

export function useCreateCheckout() {
  const { api } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateCheckoutInput) =>
      api.post('/api/v1/billing/checkout', CheckoutSessionSchema, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: billingKeys.summary() });
    },
  });
}

export function useVerifyCheckout() {
  const { api } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: VerifyCheckoutInput) =>
      api.post('/api/v1/billing/verify', VerifyCheckoutResultSchema, input),
    onSuccess: (result) => {
      queryClient.setQueryData(billingKeys.summary(), result.summary);
      void queryClient.invalidateQueries({ queryKey: monitorKeys.lists() });
    },
  });
}
