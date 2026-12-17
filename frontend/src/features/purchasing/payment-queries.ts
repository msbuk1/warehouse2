import { queryOptions, type QueryClient } from "@tanstack/react-query";

import type { ApiResult } from "@/lib/api/client";
import {
  applyPartyCredit,
  applyPartyCreditOldestFirst,
  createPayment,
  getPayment,
  listPartyCredits,
  listPayments,
  reversePayment,
  type PartyCreditApplyInput,
  type PartyCreditApplyOldestFirstInput,
  type PartyCreditApplyOldestFirstOut,
  type PartyCreditApplyOut,
  type PartyCreditListParams,
  type PaymentCreateInput,
  type PaymentListParams,
  type PaymentOut,
  type PaymentReverseInput,
} from "./payment-api";

export const paymentKeys = {
  payments: (params: PaymentListParams) =>
    ["purchasing", "payments", params] as const,
  payment: (paymentId: string) => ["purchasing", "payment", paymentId] as const,
  credits: (params: PartyCreditListParams) =>
    ["purchasing", "party-credits", params] as const,
};

export function paymentsQueryOptions(params: PaymentListParams = {}) {
  return queryOptions({
    queryKey: paymentKeys.payments(params),
    queryFn: ({ signal }) => listPayments(params, signal),
  });
}

export function paymentQueryOptions(paymentId: string) {
  return queryOptions({
    queryKey: paymentKeys.payment(paymentId),
    queryFn: ({ signal }) => getPayment(paymentId, signal),
    enabled: Boolean(paymentId),
  });
}

export function partyCreditsQueryOptions(params: PartyCreditListParams = {}) {
  return queryOptions({
    queryKey: paymentKeys.credits(params),
    queryFn: ({ signal }) => listPartyCredits(params, signal),
  });
}

function invalidatePayments(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: ["purchasing", "payments"] });
  void queryClient.invalidateQueries({ queryKey: ["purchasing", "payment"] });
  void queryClient.invalidateQueries({ queryKey: ["purchasing", "party-credits"] });
  // Invoice statuses/balances are allocation-derived (feature 12).
  void queryClient.invalidateQueries({
    queryKey: ["purchasing", "purchase-invoice"],
  });
  void queryClient.invalidateQueries({
    queryKey: ["purchasing", "purchase-invoices"],
  });
  // RECEIPT allocations derive sales-invoice status/balance (feature 17).
  void queryClient.invalidateQueries({ queryKey: ["sales-invoicing"] });
  void queryClient.invalidateQueries({ queryKey: ["sales", "sales-order"] });
}

export async function createPaymentAndInvalidate(
  queryClient: QueryClient,
  input: PaymentCreateInput,
): Promise<ApiResult<PaymentOut>> {
  const created = await createPayment(input);
  queryClient.setQueryData(paymentKeys.payment(created.data.id), created);
  invalidatePayments(queryClient);
  return created;
}

export async function reversePaymentAndInvalidate(
  queryClient: QueryClient,
  paymentId: string,
  input: PaymentReverseInput = {},
): Promise<ApiResult<PaymentOut>> {
  const reversed = await reversePayment(paymentId, input);
  queryClient.setQueryData(paymentKeys.payment(paymentId), reversed);
  invalidatePayments(queryClient);
  return reversed;
}

export async function applyPartyCreditAndInvalidate(
  queryClient: QueryClient,
  partyCreditId: string,
  input: PartyCreditApplyInput,
): Promise<ApiResult<PartyCreditApplyOut>> {
  const applied = await applyPartyCredit(partyCreditId, input);
  invalidatePayments(queryClient);
  return applied;
}

export async function applyPartyCreditOldestFirstAndInvalidate(
  queryClient: QueryClient,
  partyCreditId: string,
  input: PartyCreditApplyOldestFirstInput,
): Promise<PartyCreditApplyOldestFirstOut> {
  const applied = await applyPartyCreditOldestFirst(partyCreditId, input);
  invalidatePayments(queryClient);
  return applied;
}
