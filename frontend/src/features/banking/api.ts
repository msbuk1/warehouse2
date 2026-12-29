import { ApiError } from "@/lib/api/client";
import {
  apiMutation,
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  type ApiResult,
} from "@/lib/api/client";
import { t } from "@/lib/labels";

/**
 * Hand-written client for feature 13 (company bank accounts, statement
 * import, reconciliation). Types mirror
 * `backend/app/domains/finance/banking/schemas.py`: money crosses the API
 * boundary as decimal strings end to end; writes use the shared client
 * (auto Idempotency-Key); session writes send If-Match with the session
 * ETag. Statement import is multipart, so it uses the direct-fetch pattern
 * from the ledger journal CSV import.
 */

export interface PageEnvelope<T> {
  data: T[];
  pagination: {
    page: number;
    page_size: number;
    total: number;
    pages: number;
  };
}

export interface BankAccountOut {
  id: string;
  name: string;
  gl_account_id: string;
  gl_account_code: string | null;
  gl_account_name: string | null;
  account_number: string | null;
  sort_code: string | null;
  currency_code: string;
  opening_balance: string;
  opening_balance_date: string | null;
  is_active: boolean;
  has_full_details: boolean;
  version: number;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

export interface BankAccountCreateInput {
  name: string;
  gl_account_id: string;
  account_number?: string | null;
  sort_code?: string | null;
  currency_code?: string;
  opening_balance?: string;
  opening_balance_date?: string | null;
  is_active?: boolean;
}

/**
 * Omitted fields are unchanged server-side. `account_number`, `sort_code`
 * and `opening_balance_date` supplied as explicit null clear the stored
 * value, so callers that mean "keep" must omit the key entirely.
 */
export interface BankAccountUpdateInput {
  name?: string;
  gl_account_id?: string | null;
  account_number?: string | null;
  sort_code?: string | null;
  currency_code?: string | null;
  opening_balance?: string | null;
  opening_balance_date?: string | null;
  is_active?: boolean | null;
}

export interface BankAccountListParams {
  page?: number;
  pageSize?: number;
  search?: string;
  isActive?: boolean;
}

export interface StatementImportErrorOut {
  row: number;
  column: string;
  message: string;
  value?: string | null;
}

export interface StatementImportOut {
  imported: number;
  duplicates: number;
  rejected: number;
  errors: StatementImportErrorOut[];
}

export type BankTransactionState = "UNMATCHED" | "MATCHED" | "CHARGE" | "EXCLUDED";

export interface BankTransactionLineOut {
  id: string;
  bank_account_id: string;
  transaction_date: string;
  amount: string;
  reference: string | null;
  external_id: string | null;
  statement_balance: string | null;
  description: string | null;
  import_file_name: string | null;
  imported_by: string | null;
  imported_at: string | null;
  state: string;
  matched_finalised: boolean;
  matched_session_id: string | null;
  match_id: string | null;
  match_type: string | null;
  journal_line_id: string | null;
  journal_entry_id: string | null;
  journal_number: string | null;
  amount_diff: string | null;
  date_diff: number | null;
  reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface ReconciliationOut {
  id: string;
  bank_account_id: string;
  as_at_date: string;
  status: string;
  version: number;
  opening_balance: string;
  closing_balance: string | null;
  statement_closing_balance: string | null;
  difference: string | null;
  closing_current: string;
  difference_current: string | null;
  finalised_at: string | null;
  finalised_by: string | null;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

export interface ReconciliationDetailOut extends ReconciliationOut {
  lines: BankTransactionLineOut[];
}

export interface CandidateOut {
  journal_line_id: string;
  journal_id: string;
  journal_number: string | null;
  accounting_date: string;
  document_date: string;
  debit: string;
  credit: string;
  signed_amount: string;
  description: string | null;
  source_type: string | null;
  source_id: string | null;
  amount_diff: string | null;
  date_diff_days: number | null;
}

export interface SuggestionsOut {
  exact: CandidateOut[];
  fuzzy: CandidateOut[];
}

export interface MatchOut {
  id: string;
  reconciliation_id: string;
  bank_transaction_id: string;
  journal_line_id: string | null;
  match_type: string;
  state: string;
  amount_diff: string | null;
  date_diff: number | null;
  reason: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface UnmatchOut {
  bank_transaction_id: string;
  deleted_match_id: string;
  state: string;
}

export type BankChargeKind = "CHARGE" | "INTEREST_PAID" | "INTEREST_RECEIVED";

export interface PostChargeOut {
  journal_entry_id: string;
  journal_number: string | null;
  kind: string;
  account_id: string;
  account_code: string | null;
  account_name: string | null;
  bank_gl_account_id: string;
  match: MatchOut;
}

export interface ReconciliationListParams {
  page?: number;
  pageSize?: number;
  bankAccountId?: string;
  status?: string;
}

export interface BankTransactionListParams {
  page?: number;
  pageSize?: number;
  bankAccountId?: string;
  state?: string;
  dateFrom?: string;
  dateTo?: string;
}

export interface CandidateListParams {
  page?: number;
  pageSize?: number;
  bankTransactionId?: string;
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

/** Tolerates either the paginated envelope or a plain array payload. */
function normalizePage<T>(payload: PageEnvelope<T> | T[]): PageEnvelope<T> {
  if (Array.isArray(payload)) {
    return {
      data: payload,
      pagination: {
        page: 1,
        page_size: payload.length > 0 ? payload.length : 20,
        total: payload.length,
        pages: 1,
      },
    };
  }
  return payload;
}

// ---------------------------------------------------------------------------
// Company bank accounts
// ---------------------------------------------------------------------------

export function listBankAccounts(
  params: BankAccountListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<BankAccountOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    search: params.search,
    is_active: params.isActive,
  });
  return apiRequest<PageEnvelope<BankAccountOut> | BankAccountOut[]>(
    `${BASE}/bank-accounts${query}`,
    { signal },
  ).then(normalizePage);
}

export function getBankAccount(
  bankAccountId: string,
  signal?: AbortSignal,
): Promise<ApiResult<BankAccountOut>> {
  return apiRequestWithMeta<BankAccountOut>(
    `${BASE}/bank-accounts/${bankAccountId}`,
    { signal },
  );
}

export function createBankAccount(
  input: BankAccountCreateInput,
): Promise<BankAccountOut> {
  return apiMutation<BankAccountOut>(`${BASE}/bank-accounts`, { body: input });
}

export async function updateBankAccount(
  bankAccountId: string,
  input: BankAccountUpdateInput,
  etag: string | null,
): Promise<BankAccountOut> {
  if (etag) {
    const result = await apiMutationWithMeta<BankAccountOut>(
      `${BASE}/bank-accounts/${bankAccountId}`,
      { method: "PATCH", body: input, headers: { "If-Match": etag } },
    );
    return result.data;
  }
  return apiMutation<BankAccountOut>(`${BASE}/bank-accounts/${bankAccountId}`, {
    method: "PATCH",
    body: input,
  });
}

/**
 * Audited reveal of the full sort code / account number
 * (accounting:bank:reveal). Returns the full BankAccountOut.
 */
export function revealBankAccount(
  bankAccountId: string,
): Promise<BankAccountOut> {
  return apiMutation<BankAccountOut>(
    `${BASE}/bank-accounts/${bankAccountId}/reveal`,
  );
}

// ---------------------------------------------------------------------------
// Statement import (multipart — direct fetch, ledger CSV-import pattern)
// ---------------------------------------------------------------------------

interface ErrorPayload {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown> | null;
    request_id?: string | null;
  };
}

async function toApiError(response: Response): Promise<ApiError> {
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (
    typeof payload === "object" &&
    payload !== null &&
    "error" in payload &&
    typeof (payload as ErrorPayload).error === "object"
  ) {
    const error = (payload as ErrorPayload).error;
    return new ApiError(
      response.status,
      error.code,
      error.message,
      error.details ?? null,
      error.request_id ?? null,
    );
  }
  return new ApiError(
    response.status,
    `http_${response.status}`,
    response.statusText || t("common.the-request-failed", "The request failed."),
  );
}

/** Import posts multipart, so it cannot use the JSON shared client. */
export async function importBankStatement(
  bankAccountId: string,
  file: File,
): Promise<StatementImportOut> {
  const form = new FormData();
  form.append("bank_account_id", bankAccountId);
  form.append("file", file);
  const response = await fetch(`${API_BASE_URL}${BASE}/bank-statements/import`, {
    method: "POST",
    credentials: "include",
    headers: {
      Accept: "application/json",
      "Idempotency-Key": crypto.randomUUID(),
    },
    body: form,
  });
  if (!response.ok) {
    const error = await toApiError(response);
    if (error.code === "mfa_required" && typeof window !== "undefined") {
      window.location.assign("/mfa");
    }
    throw error;
  }
  return (await response.json()) as StatementImportOut;
}

// ---------------------------------------------------------------------------
// Reconciliations
// ---------------------------------------------------------------------------

export function createReconciliation(input: {
  bank_account_id: string;
  as_at_date: string;
}): Promise<ApiResult<ReconciliationOut>> {
  return apiMutationWithMeta<ReconciliationOut>(`${BASE}/reconciliations`, {
    body: input,
  });
}

export function listReconciliations(
  params: ReconciliationListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<ReconciliationOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    bank_account_id: params.bankAccountId,
    status: params.status || undefined,
  });
  return apiRequest<PageEnvelope<ReconciliationOut> | ReconciliationOut[]>(
    `${BASE}/reconciliations${query}`,
    { signal },
  ).then(normalizePage);
}

export function getReconciliation(
  reconciliationId: string,
  signal?: AbortSignal,
): Promise<ApiResult<ReconciliationDetailOut>> {
  return apiRequestWithMeta<ReconciliationDetailOut>(
    `${BASE}/reconciliations/${reconciliationId}`,
    { signal },
  );
}

export function getSuggestions(
  reconciliationId: string,
  bankTransactionId: string,
  signal?: AbortSignal,
): Promise<SuggestionsOut> {
  const query = queryString({ bank_transaction_id: bankTransactionId });
  return apiRequest<SuggestionsOut>(
    `${BASE}/reconciliations/${reconciliationId}/suggestions${query}`,
    { signal },
  );
}

export function listCandidates(
  reconciliationId: string,
  params: CandidateListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<CandidateOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    bank_transaction_id: params.bankTransactionId,
  });
  return apiRequest<PageEnvelope<CandidateOut> | CandidateOut[]>(
    `${BASE}/reconciliations/${reconciliationId}/candidates${query}`,
    { signal },
  ).then(normalizePage);
}

export function listBankTransactions(
  params: BankTransactionListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<BankTransactionLineOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    bank_account_id: params.bankAccountId,
    state: params.state || undefined,
    date_from: params.dateFrom,
    date_to: params.dateTo,
  });
  return apiRequest<PageEnvelope<BankTransactionLineOut> | BankTransactionLineOut[]>(
    `${BASE}/bank-transactions${query}`,
    { signal },
  ).then(normalizePage);
}

function sessionMutation<T>(
  reconciliationId: string,
  action: string,
  body: unknown,
  etag: string | null,
): Promise<ApiResult<T>> {
  return apiMutationWithMeta<T>(`${BASE}/reconciliations/${reconciliationId}/${action}`, {
    method: "POST",
    body,
    headers: etag ? { "If-Match": etag } : undefined,
  });
}

export function matchBankTransaction(
  reconciliationId: string,
  input: { bank_transaction_id: string; journal_line_id: string },
  etag: string | null,
): Promise<ApiResult<MatchOut>> {
  return sessionMutation<MatchOut>(reconciliationId, "match", input, etag);
}

export function unmatchBankTransaction(
  reconciliationId: string,
  bankTransactionId: string,
  etag: string | null,
): Promise<ApiResult<UnmatchOut>> {
  return sessionMutation<UnmatchOut>(
    reconciliationId,
    "unmatch",
    { bank_transaction_id: bankTransactionId },
    etag,
  );
}

export function excludeBankTransaction(
  reconciliationId: string,
  input: { bank_transaction_id: string; reason: string },
  etag: string | null,
): Promise<ApiResult<MatchOut>> {
  return sessionMutation<MatchOut>(reconciliationId, "exclude", input, etag);
}

export function unexcludeBankTransaction(
  reconciliationId: string,
  bankTransactionId: string,
  etag: string | null,
): Promise<ApiResult<UnmatchOut>> {
  return sessionMutation<UnmatchOut>(
    reconciliationId,
    "unexclude",
    { bank_transaction_id: bankTransactionId },
    etag,
  );
}

export function postBankCharge(
  reconciliationId: string,
  bankTransactionId: string,
  input: { kind: BankChargeKind; account_id?: string | null; description?: string | null },
  etag: string | null,
): Promise<ApiResult<PostChargeOut>> {
  return sessionMutation<PostChargeOut>(
    reconciliationId,
    `bank-transactions/${bankTransactionId}/post-charge`,
    input,
    etag,
  );
}

export function finaliseReconciliation(
  reconciliationId: string,
  etag: string | null,
): Promise<ApiResult<ReconciliationDetailOut>> {
  return sessionMutation<ReconciliationDetailOut>(
    reconciliationId,
    "finalise",
    {},
    etag,
  );
}
