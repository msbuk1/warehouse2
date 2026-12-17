import {
  apiMutation,
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  type ApiResult,
} from "@/lib/api/client";

/**
 * Hand-written client for feature 12 (supplier payments, party credits).
 * Types mirror `backend/app/domains/finance/payments/schemas.py`: money
 * crosses the API boundary as decimal strings; writes use
 * `apiMutationWithMeta` (auto Idempotency-Key). A posted payment is
 * immutable; corrections go through reverse with an optional reason.
 */

export interface PaymentAllocationRequest {
  purchase_invoice_id?: string | null;
  sales_invoice_id?: string | null;
  amount: string;
  party_credit_id?: string | null;
}

export interface PaymentCreateInput {
  payment_type?: string;
  supplier_id?: string | null;
  customer_id?: string | null;
  /** Feature 13: company bank account; omitted = party default, then BANK determination. */
  bank_account_id?: string | null;
  payment_method_id: string;
  amount: string;
  document_date?: string | null;
  reference?: string | null;
  is_prepayment?: boolean;
  allocations?: PaymentAllocationRequest[];
}

export interface PaymentReverseInput {
  reason?: string | null;
}

export interface PartyCreditApplyInput {
  purchase_invoice_id?: string | null;
  sales_invoice_id?: string | null;
  amount: string;
}

export interface PartyCreditApplyOldestFirstInput {
  amount: string;
}

export interface PartyCreditOldestFirstApplicationOut {
  allocation_id: string;
  sales_invoice_id: string;
  document_number: string;
  invoice_status: string;
  invoice_open_balance: string;
  amount: string;
}

export interface PartyCreditApplyOldestFirstOut {
  id: string;
  status: "OPEN" | "APPLIED";
  amount: string;
  applied_amount: string;
  remaining_amount: string;
  amount_requested: string;
  amount_applied: string;
  applications: PartyCreditOldestFirstApplicationOut[];
}

export interface PaymentAllocationOut {
  id: string;
  payment_id: string | null;
  party_credit_id: string | null;
  purchase_invoice_id: string | null;
  sales_invoice_id?: string | null;
  source_type: string;
  amount: string;
  status: string;
  reversed_by: string | null;
  reversed_at: string | null;
}

export interface PaymentOut {
  id: string;
  document_type: string;
  document_number: string;
  status: string;
  status_label: string;
  version: number;
  currency_code: string;
  payment_type: string;
  party_type: string;
  source_type: string;
  supplier_id: string | null;
  customer_id: string | null;
  payment_method_id: string;
  ap_gl_account_id: string | null;
  ar_gl_account_id?: string | null;
  bank_gl_account_id: string | null;
  /** Feature 13: resolved company bank account id (null = determination fallback). */
  bank_account_id?: string | null;
  amount: string;
  allocated_amount: string;
  unallocated_amount: string;
  is_prepayment: boolean;
  reference: string | null;
  document_date: string;
  accounting_date: string;
  is_late: boolean;
  journal_entry_id: string | null;
  reversal_journal_entry_id: string | null;
  party_credit_id: string | null;
  reversed_by: string | null;
  reversed_at: string | null;
  reversal_reason: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  allocations: PaymentAllocationOut[];
}

export interface PaymentListOut {
  id: string;
  document_number: string;
  status: string;
  status_label: string;
  version: number;
  payment_type: string;
  party_type: string;
  source_type: string;
  supplier_id: string | null;
  customer_id?: string | null;
  payment_method_id: string;
  amount: string;
  allocated_amount: string;
  unallocated_amount: string;
  is_prepayment: boolean;
  document_date: string;
  accounting_date: string;
  is_late: boolean;
  journal_entry_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface PaymentPageOut {
  data: PaymentListOut[];
  pagination: {
    page: number;
    page_size: number;
    total: number;
    pages: number;
  };
}

export interface PartyCreditOut {
  id: string;
  party_type: string;
  supplier_id: string | null;
  customer_id: string | null;
  status: string;
  version: number;
  amount: string;
  applied_amount: string;
  remaining_amount: string;
  source_payment_id: string | null;
  reference: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface PartyCreditPageOut {
  data: PartyCreditOut[];
  pagination: {
    page: number;
    page_size: number;
    total: number;
    pages: number;
  };
}

export interface PartyCreditApplyOut {
  id: string;
  status: string;
  amount: string;
  applied_amount: string;
  remaining_amount: string;
  allocation_id: string;
  purchase_invoice_id: string | null;
  sales_invoice_id?: string | null;
  invoice_status: string;
  invoice_open_balance: string;
}

export interface PaymentListParams {
  page?: number;
  pageSize?: number;
  supplierId?: string;
  customerId?: string;
  status?: string;
  paymentType?: string;
  partyType?: string;
  isPrepayment?: boolean;
  search?: string;
  dateFrom?: string;
  dateTo?: string;
}

export interface PartyCreditListParams {
  page?: number;
  pageSize?: number;
  supplierId?: string;
  customerId?: string;
  status?: string;
  partyType?: string;
}

const BASE = "/api/v1";

function queryString(
  params: Record<string, string | number | boolean | undefined | null>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      search.set(key, String(value));
    }
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

export function listPayments(
  params: PaymentListParams = {},
  signal?: AbortSignal,
): Promise<PaymentPageOut> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    supplier_id: params.supplierId,
    customer_id: params.customerId,
    status: params.status,
    payment_type: params.paymentType,
    party_type: params.partyType,
    is_prepayment: params.isPrepayment,
    search: params.search,
    date_from: params.dateFrom,
    date_to: params.dateTo,
  });
  return apiRequest<PaymentPageOut>(`${BASE}/payments${query}`, { signal });
}

export function getPayment(
  paymentId: string,
  signal?: AbortSignal,
): Promise<ApiResult<PaymentOut>> {
  return apiRequestWithMeta<PaymentOut>(`${BASE}/payments/${paymentId}`, {
    signal,
  });
}

export function createPayment(
  input: PaymentCreateInput,
): Promise<ApiResult<PaymentOut>> {
  return apiMutationWithMeta<PaymentOut>(`${BASE}/payments`, {
    method: "POST",
    body: input,
  });
}

export function reversePayment(
  paymentId: string,
  input: PaymentReverseInput = {},
): Promise<ApiResult<PaymentOut>> {
  return apiMutationWithMeta<PaymentOut>(`${BASE}/payments/${paymentId}/reverse`, {
    method: "POST",
    body: input,
  });
}

export function listPartyCredits(
  params: PartyCreditListParams = {},
  signal?: AbortSignal,
): Promise<PartyCreditPageOut> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    supplier_id: params.supplierId,
    customer_id: params.customerId,
    status: params.status,
    party_type: params.partyType,
  });
  return apiRequest<PartyCreditPageOut>(`${BASE}/party-credits${query}`, {
    signal,
  });
}

export function applyPartyCredit(
  partyCreditId: string,
  input: PartyCreditApplyInput,
): Promise<ApiResult<PartyCreditApplyOut>> {
  return apiMutationWithMeta<PartyCreditApplyOut>(
    `${BASE}/party-credits/${partyCreditId}/apply`,
    { method: "POST", body: input },
  );
}

export function applyPartyCreditOldestFirst(
  partyCreditId: string,
  input: PartyCreditApplyOldestFirstInput,
): Promise<PartyCreditApplyOldestFirstOut> {
  return apiMutation<PartyCreditApplyOldestFirstOut>(
    `${BASE}/party-credits/${partyCreditId}/apply-oldest-first`,
    { method: "POST", body: { amount: input.amount } },
  );
}
