import { ApiError } from "@/lib/api/client";
import {
  apiMutation,
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  type ApiResult,
} from "@/lib/api/client";

/**
 * Hand-written client for feature 06 (ledger core). The generated schema is
 * stale for these endpoints until the coordinator regenerates it, so the
 * fixed contract for this feature is modelled here instead of imported from
 * schema.d.ts, mirroring the approach used by feature 27. All amounts are
 * decimal strings end to end.
 */

export type AccountType =
  | "ASSET"
  | "LIABILITY"
  | "EQUITY"
  | "REVENUE"
  | "EXPENSE";

export interface AccountOut {
  id: string;
  code: string;
  name: string;
  account_type: AccountType;
  parent_id: string | null;
  is_header: boolean;
  is_control: boolean;
  is_system: boolean;
  is_active: boolean;
  /** Amendment: optional free-text description. */
  description: string | null;
}

export interface AccountCreateInput {
  code: string;
  name: string;
  account_type: AccountType;
  parent_id?: string | null;
  is_header?: boolean;
  is_control?: boolean;
  is_active?: boolean;
  description?: string | null;
}

export interface AccountUpdateInput {
  name?: string;
  account_type?: AccountType;
  parent_id?: string | null;
  is_header?: boolean;
  is_control?: boolean;
  is_active?: boolean;
  description?: string | null;
}

export type JournalStatus = "POSTED" | "REVERSED";

export interface JournalLineOut {
  id: string;
  line_number: number;
  account_id: string;
  account_code: string;
  account_name: string;
  debit: string;
  credit: string;
  description: string | null;
}

export interface JournalOut {
  id: string;
  journal_number: string | null;
  document_date: string;
  accounting_date: string;
  description: string | null;
  status: JournalStatus;
  is_closing: boolean;
  closing_fiscal_year_id: string | null;
  reverses_id: string | null;
  reversed_by_id: string | null;
  total_debit: string;
  total_credit: string;
  source_type: string | null;
  source_id: string | null;
  created_at: string;
  lines: JournalLineOut[];
}

export interface JournalLineInput {
  account_id: string;
  debit: string;
  credit: string;
  description?: string | null;
}

export interface JournalCreateInput {
  document_date: string;
  accounting_date?: string;
  description?: string | null;
  lines: JournalLineInput[];
}

export interface JournalReverseInput {
  accounting_date?: string;
  description?: string;
}

export type PeriodStatus = "OPEN" | "CLOSED";
export type FiscalYearStatus = "OPEN" | "CLOSED";

export interface PeriodOut {
  id: string;
  fiscal_year_id: string;
  period_number: number;
  start_date: string;
  end_date: string;
  status: PeriodStatus;
  ar_cutoff_date: string | null;
  ap_cutoff_date: string | null;
}

export interface FiscalYearOut {
  id: string;
  name: string | null;
  start_month: number;
  start_date: string;
  end_date: string;
  status: FiscalYearStatus;
  periods: PeriodOut[];
}

export interface AccountingSettingsOut {
  fiscal_year_start_month: number;
  ap_cutoff_days: number;
}

export interface VatRateOut {
  id: string;
  rate_pct: string;
  valid_from: string | null;
  valid_to: string | null;
}

/** Amendment: which document directions a VAT code may be used on. */
export type VatAppliesTo = "SALES" | "PURCHASE" | "BOTH";

export interface VatCodeOut {
  id: string;
  code: string;
  name: string;
  category: string;
  output_account_id: string | null;
  input_account_id: string | null;
  is_active: boolean;
  applies_to: VatAppliesTo;
  rates: VatRateOut[];
}

export interface VatCodeCreateInput {
  code: string;
  name: string;
  category: string;
  output_account_id?: string | null;
  input_account_id?: string | null;
  is_active?: boolean;
  applies_to?: VatAppliesTo;
}

export interface VatCodeUpdateInput {
  name?: string;
  category?: string;
  output_account_id?: string | null;
  input_account_id?: string | null;
  is_active?: boolean;
  applies_to?: VatAppliesTo;
}

export interface VatRateCreateInput {
  rate_pct: string;
  valid_from?: string | null;
  valid_to?: string | null;
}

export interface PageEnvelope<T> {
  data: T[];
  pagination: {
    page: number;
    page_size: number;
    total: number;
    pages: number;
  };
}

export interface AccountListParams {
  page?: number;
  pageSize?: number;
  search?: string;
  accountType?: AccountType | "";
  isActive?: boolean;
}

export interface JournalListParams {
  page?: number;
  pageSize?: number;
  search?: string;
  status?: JournalStatus | "";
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

function normalizeList<T>(payload: PageEnvelope<T> | T[]): T[] {
  return Array.isArray(payload) ? payload : payload.data;
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

export function listAccounts(
  params: AccountListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<AccountOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    search: params.search,
    account_type: params.accountType || undefined,
    active: params.isActive,
    is_active: params.isActive,
  });
  return apiRequest<PageEnvelope<AccountOut> | AccountOut[]>(
    `${BASE}/accounts${query}`,
    { signal },
  ).then(normalizePage);
}

/**
 * Every account matching the filters, collected by paging the list endpoint
 * at the server maximum page size until `pagination.total` is satisfied.
 * The chart of accounts needs the full filtered set to render its hierarchy,
 * so callers must not assume a single page.
 */
export async function listAllAccounts(
  params: AccountListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<AccountOut>> {
  const pageSize = 100;
  const collected: AccountOut[] = [];
  let total = Number.POSITIVE_INFINITY;
  let page = 1;
  let lastPageSize = pageSize;
  while (collected.length < total) {
    const result = await listAccounts({ ...params, page, pageSize }, signal);
    total = result.pagination.total;
    lastPageSize = result.pagination.page_size;
    collected.push(...result.data);
    if (result.data.length === 0) {
      break;
    }
    page += 1;
  }
  return {
    data: collected,
    pagination: { page: 1, page_size: lastPageSize, total, pages: 1 },
  };
}

export function getAccount(
  accountId: string,
  signal?: AbortSignal,
): Promise<ApiResult<AccountOut>> {
  return apiRequestWithMeta<AccountOut>(`${BASE}/accounts/${accountId}`, {
    signal,
  });
}

export function createAccount(
  input: AccountCreateInput,
): Promise<AccountOut> {
  return apiMutation<AccountOut>(`${BASE}/accounts`, { body: input });
}

/**
 * Amendment: permanent delete. Backend guards (system account, journal
 * lines, children, references) answer 409 with the standard envelope.
 */
export function deleteAccount(accountId: string): Promise<void> {
  return apiMutation<void>(`${BASE}/accounts/${accountId}`, {
    method: "DELETE",
  });
}

export async function updateAccount(
  accountId: string,
  input: AccountUpdateInput,
  etag: string | null,
): Promise<AccountOut> {
  if (etag) {
    const result = await apiMutationWithMeta<AccountOut>(
      `${BASE}/accounts/${accountId}`,
      { method: "PATCH", body: input, headers: { "If-Match": etag } },
    );
    return result.data;
  }
  return apiMutation<AccountOut>(`${BASE}/accounts/${accountId}`, {
    method: "PATCH",
    body: input,
  });
}

// ---------------------------------------------------------------------------
// Journals
// ---------------------------------------------------------------------------

export function listJournals(
  params: JournalListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<JournalOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    search: params.search,
    status: params.status || undefined,
  });
  return apiRequest<PageEnvelope<JournalOut> | JournalOut[]>(
    `${BASE}/journals${query}`,
    { signal },
  ).then(normalizePage);
}

export function getJournal(
  journalId: string,
  signal?: AbortSignal,
): Promise<JournalOut> {
  return apiRequest<JournalOut>(`${BASE}/journals/${journalId}`, { signal });
}

export function createJournal(input: JournalCreateInput): Promise<JournalOut> {
  return apiMutation<JournalOut>(`${BASE}/journals`, { body: input });
}

export function reverseJournal(
  journalId: string,
  input: JournalReverseInput = {},
): Promise<JournalOut> {
  return apiMutation<JournalOut>(`${BASE}/journals/${journalId}/reverse`, {
    body: input,
  });
}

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
    response.statusText || "The request failed.",
  );
}

/** CSV import posts multipart, so it cannot use the JSON shared client. */
export async function importJournalsCsv(file: File): Promise<JournalOut> {
  const form = new FormData();
  form.append("file", file);
  const response = await fetch(`${API_BASE_URL}${BASE}/journals/import`, {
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
  return (await response.json()) as JournalOut;
}

// ---------------------------------------------------------------------------
// Fiscal calendar and settings
// ---------------------------------------------------------------------------

export function listFiscalYears(
  signal?: AbortSignal,
): Promise<FiscalYearOut[]> {
  return apiRequest<PageEnvelope<FiscalYearOut> | FiscalYearOut[]>(
    `${BASE}/fiscal-years`,
    { signal },
  ).then(normalizeList);
}

export function createFiscalYear(startMonth: number): Promise<FiscalYearOut> {
  return apiMutation<FiscalYearOut>(`${BASE}/fiscal-years`, {
    body: { start_month: startMonth },
  });
}

export function closeFiscalYear(fiscalYearId: string): Promise<FiscalYearOut> {
  return apiMutation<FiscalYearOut>(
    `${BASE}/fiscal-years/${fiscalYearId}/close`,
    { body: {} },
  );
}

export function listPeriods(signal?: AbortSignal): Promise<PeriodOut[]> {
  return apiRequest<PageEnvelope<PeriodOut> | PeriodOut[]>(
    `${BASE}/periods`,
    { signal },
  ).then(normalizeList);
}

export function closePeriod(periodId: string): Promise<PeriodOut> {
  return apiMutation<PeriodOut>(`${BASE}/periods/${periodId}/close`, {
    body: {},
  });
}

export function reopenPeriod(
  periodId: string,
  reason: string,
): Promise<PeriodOut> {
  return apiMutation<PeriodOut>(`${BASE}/periods/${periodId}/reopen`, {
    body: { reason },
  });
}

export function getAccountingSettings(
  signal?: AbortSignal,
): Promise<AccountingSettingsOut> {
  return apiRequest<AccountingSettingsOut>(`${BASE}/accounting-settings`, {
    signal,
  });
}

export function updateAccountingSettings(
  input: AccountingSettingsOut,
): Promise<AccountingSettingsOut> {
  return apiMutation<AccountingSettingsOut>(`${BASE}/accounting-settings`, {
    method: "PATCH",
    body: input,
  });
}

// ---------------------------------------------------------------------------
// VAT codes and rates
// ---------------------------------------------------------------------------

export function listVatCodes(
  signal?: AbortSignal,
): Promise<PageEnvelope<VatCodeOut>> {
  return apiRequest<PageEnvelope<VatCodeOut> | VatCodeOut[]>(
    `${BASE}/vat-codes`,
    { signal },
  ).then(normalizePage);
}

export function getVatCode(
  vatCodeId: string,
  signal?: AbortSignal,
): Promise<ApiResult<VatCodeOut>> {
  return apiRequestWithMeta<VatCodeOut>(`${BASE}/vat-codes/${vatCodeId}`, {
    signal,
  });
}

export function createVatCode(input: VatCodeCreateInput): Promise<VatCodeOut> {
  return apiMutation<VatCodeOut>(`${BASE}/vat-codes`, { body: input });
}

export async function updateVatCode(
  vatCodeId: string,
  input: VatCodeUpdateInput,
  etag: string | null,
): Promise<VatCodeOut> {
  if (etag) {
    const result = await apiMutationWithMeta<VatCodeOut>(
      `${BASE}/vat-codes/${vatCodeId}`,
      { method: "PATCH", body: input, headers: { "If-Match": etag } },
    );
    return result.data;
  }
  return apiMutation<VatCodeOut>(`${BASE}/vat-codes/${vatCodeId}`, {
    method: "PATCH",
    body: input,
  });
}

/** Amendment: permanent delete; backend 409s when rates/references exist. */
export function deleteVatCode(vatCodeId: string): Promise<void> {
  return apiMutation<void>(`${BASE}/vat-codes/${vatCodeId}`, {
    method: "DELETE",
  });
}

export function createVatRate(
  vatCodeId: string,
  input: VatRateCreateInput,
): Promise<VatRateOut> {
  return apiMutation<VatRateOut>(`${BASE}/vat-codes/${vatCodeId}/rates`, {
    body: input,
  });
}
