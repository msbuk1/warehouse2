import {
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  ApiError,
  type ApiResult,
} from "@/lib/api/client";
import { t } from "@/lib/labels";

/**
 * Hand-written client for feature 24 (payment runs). Types mirror
 * `backend/app/domains/finance/paymentruns/schemas.py`: money crosses the
 * API boundary as decimal strings; writes use `apiMutationWithMeta`
 * (auto Idempotency-Key). The BACS file and remittance downloads are
 * blobs, so they use direct fetch like the reporting export download.
 * Supplier and bank-account names are not in the run payload — screens
 * resolve them from the partners/banking lists (payment-list precedent).
 */

export interface PaymentRunProposeInput {
  bank_account_id: string;
  run_date: string;
  supplier_id?: string | null;
}

export interface PaymentRunLineAdjustInput {
  included?: boolean | null;
  adjusted_amount?: string | null;
  reason: string;
}

export interface PaymentRunSupplierAdjustInput {
  included: boolean;
  reason: string;
}

export interface PaymentRunReasonInput {
  reason: string;
}

export interface PaymentRunLineAllocationOut {
  id: string;
  run_line_id: string;
  allocation_id: string;
  source_type: string;
}

export interface PaymentRunLineOut {
  id: string;
  supplier_row_id: string;
  purchase_invoice_id: string;
  invoice_number: string;
  due_date: string | null;
  document_date: string;
  open_balance_at_proposal: string;
  adjusted_amount: string;
  included: boolean;
  exclusion_reason: string | null;
  dn_amount: string;
  credit_amount: string;
  cash_amount: string;
  version: number;
  allocations: PaymentRunLineAllocationOut[];
}

export interface PaymentRunSupplierOut {
  id: string;
  run_id: string;
  supplier_id: string;
  total_invoice_amount: string;
  total_debit_note_amount: string;
  total_credit_amount: string;
  total_cash_amount: string;
  resulting_payment_id: string | null;
  remittance_sha256: string | null;
  remittance_byte_size: number | null;
  remittance_file_name: string | null;
  version: number;
  lines: PaymentRunLineOut[];
}

export interface PaymentRunExceptionOut {
  id: string;
  run_id: string;
  exception_type: string;
  supplier_id: string | null;
  purchase_invoice_id: string | null;
  debit_note_id: string | null;
  party_credit_id: string | null;
  amount: string | null;
  message: string;
}

export interface PaymentRunOut {
  id: string;
  document_type: string;
  document_number: string;
  status: string;
  status_label: string;
  version: number;
  currency_code: string;
  bank_account_id: string;
  supplier_filter_id: string | null;
  run_date: string;
  total_invoice_amount: string;
  total_debit_note_amount: string;
  total_credit_amount: string;
  total_cash_amount: string;
  payment_count: number;
  file_name: string | null;
  file_sha256: string | null;
  file_byte_size: number | null;
  confirmed_at: string | null;
  confirmed_by: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  cancelled_reason: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  suppliers: PaymentRunSupplierOut[];
  exceptions: PaymentRunExceptionOut[];
}

export interface PaymentRunListOut {
  id: string;
  document_number: string;
  status: string;
  status_label: string;
  version: number;
  bank_account_id: string;
  supplier_filter_id: string | null;
  run_date: string;
  total_invoice_amount: string;
  total_debit_note_amount: string;
  total_credit_amount: string;
  total_cash_amount: string;
  payment_count: number;
  created_at: string;
  updated_at: string;
}

export interface PaymentRunPageOut {
  data: PaymentRunListOut[];
  pagination: {
    page: number;
    page_size: number;
    total: number;
    pages: number;
  };
}

export interface PaymentRunListParams {
  page?: number;
  pageSize?: number;
  status?: string;
  bankAccountId?: string;
  supplierId?: string;
}

const BASE = "/api/v1";
const API_BASE_URL =
  (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? "";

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

export function listPaymentRuns(
  params: PaymentRunListParams = {},
  signal?: AbortSignal,
): Promise<PaymentRunPageOut> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    status: params.status,
    bank_account_id: params.bankAccountId,
    supplier_id: params.supplierId,
  });
  return apiRequest<PaymentRunPageOut>(`${BASE}/payment-runs${query}`, { signal });
}

export function getPaymentRun(
  paymentRunId: string,
  signal?: AbortSignal,
): Promise<ApiResult<PaymentRunOut>> {
  return apiRequestWithMeta<PaymentRunOut>(`${BASE}/payment-runs/${paymentRunId}`, {
    signal,
  });
}

export function createPaymentRun(
  input: PaymentRunProposeInput,
): Promise<ApiResult<PaymentRunOut>> {
  return apiMutationWithMeta<PaymentRunOut>(`${BASE}/payment-runs`, {
    method: "POST",
    body: input,
  });
}

export function adjustPaymentRunLine(
  paymentRunId: string,
  lineId: string,
  input: PaymentRunLineAdjustInput,
): Promise<ApiResult<PaymentRunOut>> {
  return apiMutationWithMeta<PaymentRunOut>(
    `${BASE}/payment-runs/${paymentRunId}/lines/${lineId}`,
    { method: "PATCH", body: input },
  );
}

export function adjustPaymentRunSupplier(
  paymentRunId: string,
  supplierId: string,
  input: PaymentRunSupplierAdjustInput,
): Promise<ApiResult<PaymentRunOut>> {
  return apiMutationWithMeta<PaymentRunOut>(
    `${BASE}/payment-runs/${paymentRunId}/suppliers/${supplierId}`,
    { method: "PATCH", body: input },
  );
}

export function confirmPaymentRun(
  paymentRunId: string,
): Promise<ApiResult<PaymentRunOut>> {
  return apiMutationWithMeta<PaymentRunOut>(
    `${BASE}/payment-runs/${paymentRunId}/confirm`,
    { method: "POST", body: {} },
  );
}

export function cancelPaymentRun(
  paymentRunId: string,
  input: PaymentRunReasonInput,
): Promise<ApiResult<PaymentRunOut>> {
  return apiMutationWithMeta<PaymentRunOut>(
    `${BASE}/payment-runs/${paymentRunId}/cancel`,
    { method: "POST", body: input },
  );
}

export function reverseStandaloneAllocation(
  paymentRunId: string,
  lineId: string,
  allocationId: string,
  input: PaymentRunReasonInput,
): Promise<ApiResult<PaymentRunOut>> {
  return apiMutationWithMeta<PaymentRunOut>(
    `${BASE}/payment-runs/${paymentRunId}/lines/${lineId}/allocations/${allocationId}/reverse`,
    { method: "POST", body: input },
  );
}

export interface PaymentRunDownload {
  blob: Blob;
  filename: string;
}

function filenameFromDisposition(
  header: string | null,
  fallback: string,
): string {
  if (!header) {
    return fallback;
  }
  const quoted = /filename="([^"]+)"/.exec(header);
  if (quoted) {
    return quoted[1];
  }
  const plain = /filename=([^;]+)/.exec(header);
  return plain?.[1]?.trim() || fallback;
}

/**
 * Authenticated blob download (reporting-export precedent: the shared
 * client parses JSON only). The server audits downloads after verifying
 * the stored file; a 409 carries code `conflict` with the reason text.
 */
async function downloadBlob(
  path: string,
  accept: string,
  fallbackFilename: string,
): Promise<PaymentRunDownload> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    credentials: "include",
    headers: { Accept: accept },
  });
  if (!response.ok) {
    let message = response.statusText || t("payment-runs.the-download-failed", "The download failed.");
    let code = `http_${response.status}`;
    try {
      const payload = (await response.json()) as {
        error?: { code?: string; message?: string };
      };
      if (payload.error?.message) {
        message = payload.error.message;
        code = payload.error.code ?? code;
      }
    } catch {
      // Non-JSON error body: keep the status text.
    }
    throw new ApiError(response.status, code, message);
  }
  return {
    blob: await response.blob(),
    filename: filenameFromDisposition(
      response.headers.get("Content-Disposition"),
      fallbackFilename,
    ),
  };
}

export function downloadPaymentRunFile(
  paymentRunId: string,
  fallbackFilename: string,
): Promise<PaymentRunDownload> {
  return downloadBlob(
    `${BASE}/payment-runs/${paymentRunId}/file`,
    "text/plain",
    fallbackFilename,
  );
}

export function downloadPaymentRunRemittance(
  paymentRunId: string,
  supplierId: string,
  fallbackFilename: string,
): Promise<PaymentRunDownload> {
  return downloadBlob(
    `${BASE}/payment-runs/${paymentRunId}/remittances/${supplierId}`,
    "application/pdf",
    fallbackFilename,
  );
}
