import { queryOptions, type QueryClient } from "@tanstack/react-query";

import type { ApiResult } from "@/lib/api/client";
import {
  adjustPaymentRunLine,
  adjustPaymentRunSupplier,
  cancelPaymentRun,
  confirmPaymentRun,
  createPaymentRun,
  getPaymentRun,
  listPaymentRuns,
  reverseStandaloneAllocation,
  type PaymentRunLineAdjustInput,
  type PaymentRunListParams,
  type PaymentRunOut,
  type PaymentRunProposeInput,
  type PaymentRunReasonInput,
  type PaymentRunSupplierAdjustInput,
} from "./api";

export const paymentRunKeys = {
  runs: (params: PaymentRunListParams) =>
    ["purchasing", "payment-runs", params] as const,
  run: (paymentRunId: string) => ["purchasing", "payment-run", paymentRunId] as const,
};

export function paymentRunsQueryOptions(params: PaymentRunListParams = {}) {
  return queryOptions({
    queryKey: paymentRunKeys.runs(params),
    queryFn: ({ signal }) => listPaymentRuns(params, signal),
  });
}

export function paymentRunQueryOptions(paymentRunId: string) {
  return queryOptions({
    queryKey: paymentRunKeys.run(paymentRunId),
    queryFn: ({ signal }) => getPaymentRun(paymentRunId, signal),
    enabled: Boolean(paymentRunId),
  });
}

function invalidatePaymentRuns(
  queryClient: QueryClient,
  paymentRunId?: string,
): void {
  void queryClient.invalidateQueries({ queryKey: ["purchasing", "payment-runs"] });
  if (paymentRunId) {
    void queryClient.invalidateQueries({
      queryKey: ["purchasing", "payment-run", paymentRunId],
    });
  }
  // Confirmation posts feature-12 payments: invoice balances/statuses,
  // supplier credits and the payment worklist all move.
  void queryClient.invalidateQueries({ queryKey: ["purchasing", "payments"] });
  void queryClient.invalidateQueries({ queryKey: ["purchasing", "payment"] });
  void queryClient.invalidateQueries({ queryKey: ["purchasing", "party-credits"] });
  void queryClient.invalidateQueries({
    queryKey: ["purchasing", "purchase-invoice"],
  });
  void queryClient.invalidateQueries({
    queryKey: ["purchasing", "purchase-invoices"],
  });
}

export async function createPaymentRunAndInvalidate(
  queryClient: QueryClient,
  input: PaymentRunProposeInput,
): Promise<ApiResult<PaymentRunOut>> {
  const created = await createPaymentRun(input);
  queryClient.setQueryData(paymentRunKeys.run(created.data.id), created);
  invalidatePaymentRuns(queryClient, created.data.id);
  return created;
}

export async function adjustPaymentRunLineAndInvalidate(
  queryClient: QueryClient,
  paymentRunId: string,
  lineId: string,
  input: PaymentRunLineAdjustInput,
): Promise<ApiResult<PaymentRunOut>> {
  const adjusted = await adjustPaymentRunLine(paymentRunId, lineId, input);
  queryClient.setQueryData(paymentRunKeys.run(paymentRunId), adjusted);
  invalidatePaymentRuns(queryClient, paymentRunId);
  return adjusted;
}

export async function adjustPaymentRunSupplierAndInvalidate(
  queryClient: QueryClient,
  paymentRunId: string,
  supplierId: string,
  input: PaymentRunSupplierAdjustInput,
): Promise<ApiResult<PaymentRunOut>> {
  const adjusted = await adjustPaymentRunSupplier(paymentRunId, supplierId, input);
  queryClient.setQueryData(paymentRunKeys.run(paymentRunId), adjusted);
  invalidatePaymentRuns(queryClient, paymentRunId);
  return adjusted;
}

export async function confirmPaymentRunAndInvalidate(
  queryClient: QueryClient,
  paymentRunId: string,
): Promise<ApiResult<PaymentRunOut>> {
  const confirmed = await confirmPaymentRun(paymentRunId);
  queryClient.setQueryData(paymentRunKeys.run(paymentRunId), confirmed);
  invalidatePaymentRuns(queryClient, paymentRunId);
  return confirmed;
}

export async function cancelPaymentRunAndInvalidate(
  queryClient: QueryClient,
  paymentRunId: string,
  input: PaymentRunReasonInput,
): Promise<ApiResult<PaymentRunOut>> {
  const cancelled = await cancelPaymentRun(paymentRunId, input);
  queryClient.setQueryData(paymentRunKeys.run(paymentRunId), cancelled);
  invalidatePaymentRuns(queryClient, paymentRunId);
  return cancelled;
}

export async function reverseStandaloneAllocationAndInvalidate(
  queryClient: QueryClient,
  paymentRunId: string,
  lineId: string,
  allocationId: string,
  input: PaymentRunReasonInput,
): Promise<ApiResult<PaymentRunOut>> {
  const reversed = await reverseStandaloneAllocation(
    paymentRunId,
    lineId,
    allocationId,
    input,
  );
  queryClient.setQueryData(paymentRunKeys.run(paymentRunId), reversed);
  invalidatePaymentRuns(queryClient, paymentRunId);
  return reversed;
}
