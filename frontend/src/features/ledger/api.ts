import { ApiError } from "@/lib/api/client";
import {
  apiMutation,
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  type ApiResult,
} from "@/lib/api/client";
import { t } from "@/lib/labels";
import type {
  AccountRole,
  DeterminationTransactionType,
} from "./constants";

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
  /** Issue 112: report presentation category, or null when unset. */
  report_category?: string | null;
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
  report_category?: string | null;
}

export interface AccountUpdateInput {
  name?: string;
  account_type?: AccountType;
  parent_id?: string | null;
  is_header?: boolean;
  is_control?: boolean;
  is_active?: boolean;
  description?: string | null;
  report_category?: string | null;
}

export type JournalStatus = "POSTED" | "REVERSED";

/** Feature 06D: one captured dimension value on a posted journal line. */
export interface JournalLineDimensionOut {
  dimension_id: string;
  dimension_code: string;
  value_id: string;
  value_code: string;
  source: string;
}

export interface JournalLineOut {
  id: string;
  line_number: number;
  account_id: string;
  account_code: string;
  account_name: string;
  debit: string;
  credit: string;
  description: string | null;
  /** Feature 06D: captured dimensions (absent on pre-06D payloads). */
  dimensions?: JournalLineDimensionOut[];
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

/** Feature 06D: explicit dimension value chosen for one journal line. */
export interface JournalLineDimensionInput {
  dimension_id: string;
  value_id: string;
}

export interface JournalLineInput {
  account_id: string;
  debit: string;
  credit: string;
  description?: string | null;
  /** Feature 06D: explicit line dimensions (source LINE server-side). */
  dimensions?: JournalLineDimensionInput[];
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
  /** Feature 06A: company-level determination accounts (nullable). */
  grni_account_id: string | null;
  vat_clearing_account_id: string | null;
  year_end_clearing_account_id: string | null;
  /** Feature 06A (X-35): payment-run origin details (nullable). */
  payment_run_sun: string | null;
  originating_sort_code: string | null;
  originating_account_number: string | null;
  /** Feature 10: over-receipt tolerance (P2P-11), decimal strings. */
  over_receipt_tolerance_percent?: string;
  over_receipt_tolerance_quantity?: string;
  /** Feature 11: invoice price tolerance percent (P2P-19), decimal string. */
  invoice_price_tolerance_percent?: string;
  /** Feature 15: default sales-order required date = today + this (O2C-04). */
  sales_leadtime_days?: number;
}

export interface AccountingSettingsUpdateInput {
  fiscal_year_start_month?: number;
  ap_cutoff_days?: number;
  grni_account_id?: string | null;
  vat_clearing_account_id?: string | null;
  year_end_clearing_account_id?: string | null;
  payment_run_sun?: string | null;
  originating_sort_code?: string | null;
  originating_account_number?: string | null;
  over_receipt_tolerance_percent?: string | null;
  over_receipt_tolerance_quantity?: string | null;
  invoice_price_tolerance_percent?: string | null;
  sales_leadtime_days?: number | null;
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
// Account balance and movement history (read-only reporting slice)
// Hand-written against schemas.py AccountBalanceOut / AccountMovementsOut;
// the generated schema predates these paths, so they are not imported from
// schema.d.ts (same approach as the rest of this file) and openapi.json /
// schema.d.ts are deliberately not regenerated for this slice. All amounts
// are decimal strings end to end; balance/opening/closing/running figures
// are on the account's normal side (negative = opposite-side balance).
// ---------------------------------------------------------------------------

export type AccountNormalSide = "DEBIT" | "CREDIT";

export interface AccountBalanceOut {
  account_id: string;
  account_code: string;
  account_name: string;
  account_type: AccountType;
  is_header: boolean;
  normal_side: AccountNormalSide;
  as_at: string;
  balance: string;
  total_debit: string;
  total_credit: string;
}

export interface AccountMovementOut {
  journal_line_id: string;
  line_number: number;
  account_id: string;
  account_code: string;
  account_name: string;
  accounting_date: string;
  document_date: string;
  journal_id: string;
  journal_number: string | null;
  journal_description: string | null;
  journal_status: string;
  is_closing: boolean;
  source_type: string | null;
  source_id: string | null;
  reverses_id: string | null;
  reversed_by_id: string | null;
  description: string | null;
  debit: string;
  credit: string;
  running_balance: string;
  dimensions: JournalLineDimensionOut[];
}

export interface AccountMovementsOut {
  account_id: string;
  account_code: string;
  account_name: string;
  account_type: AccountType;
  is_header: boolean;
  normal_side: AccountNormalSide;
  from_date: string | null;
  to_date: string | null;
  opening_balance: string;
  closing_balance: string;
  total_debit: string;
  total_credit: string;
  data: AccountMovementOut[];
  pagination: {
    page: number;
    page_size: number;
    total: number;
    pages?: number;
  };
}

export interface AccountMovementsParams {
  page?: number;
  pageSize?: number;
  fromDate?: string;
  toDate?: string;
}

export function getAccountBalance(
  accountId: string,
  asAt?: string | null,
  signal?: AbortSignal,
): Promise<AccountBalanceOut> {
  const query = queryString({ as_at: asAt || undefined });
  return apiRequest<AccountBalanceOut>(
    `${BASE}/accounts/${accountId}/balance${query}`,
    { signal },
  );
}

export function listAccountMovements(
  accountId: string,
  params: AccountMovementsParams = {},
  signal?: AbortSignal,
): Promise<AccountMovementsOut> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    from_date: params.fromDate || undefined,
    to_date: params.toDate || undefined,
  });
  return apiRequest<AccountMovementsOut>(
    `${BASE}/accounts/${accountId}/movements${query}`,
    { signal },
  );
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
    response.statusText || t("common.the-request-failed", "The request failed."),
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
  input: AccountingSettingsUpdateInput,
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

// ---------------------------------------------------------------------------
// Journal templates, recurring journals, runs and scheduled reversals (06B)
// Hand-written against the fixed contract; backend lands after the frontend.
// All amounts are decimal strings, lists use the Page envelope above.
// apiMutation sends an Idempotency-Key on every POST/PATCH by default, the
// same pattern journal creation uses.
// ---------------------------------------------------------------------------

/** One dimension value carried on a template / recurring / run line. */
export interface TemplateLineDimensionOut {
  dimension_id: string;
  dimension_code: string;
  value_id: string;
  value_code: string;
}

export interface TemplateLineOut {
  id?: string;
  line_number: number;
  account_id: string;
  account_code: string;
  account_name: string;
  description: string | null;
  debit: string;
  credit: string;
  /** Dimension values saved on the line (absent on pre-change payloads). */
  dimensions?: TemplateLineDimensionOut[];
}

/**
 * Template / recurring / run line input. `dimensions` entries are
 * `{ dimension_id, value_id }` (see JournalLineDimensionInput); callers omit
 * the field entirely when a line has no selections, mirroring journal entry.
 */
export type TemplateLineInput = JournalLineInput;

export interface JournalTemplateOut {
  id: string;
  name: string;
  description: string | null;
  is_active: boolean;
  lines: TemplateLineOut[];
}

export interface JournalTemplateCreateInput {
  name: string;
  description?: string | null;
  lines: TemplateLineInput[];
}

export interface JournalTemplateUpdateInput {
  name?: string;
  description?: string | null;
  is_active?: boolean;
  lines?: TemplateLineInput[];
}

export type RecurringFrequency = "MONTHLY" | "QUARTERLY" | "ANNUAL";

export interface RecurringJournalOut {
  id: string;
  name: string;
  template_id: string | null;
  frequency: RecurringFrequency;
  posting_day: number;
  start_date: string;
  end_date: string | null;
  next_run_date: string | null;
  reversal_day: number;
  is_active: boolean;
  lines: TemplateLineOut[];
}

export interface RecurringJournalCreateInput {
  name: string;
  template_id?: string | null;
  frequency: RecurringFrequency;
  posting_day: number;
  start_date: string;
  end_date?: string | null;
  reversal_day: number;
  lines?: TemplateLineInput[];
}

export interface RecurringJournalUpdateInput {
  name?: string;
  template_id?: string | null;
  frequency?: RecurringFrequency;
  posting_day?: number;
  start_date?: string;
  end_date?: string | null;
  reversal_day?: number;
  is_active?: boolean;
  lines?: TemplateLineInput[];
}

export type RecurringRunStatus = "SUGGESTED" | "POSTED" | "SKIPPED";

export interface RecurringJournalRunOut {
  id: string;
  recurring_journal_id: string;
  recurring_name?: string | null;
  due_date: string;
  status: RecurringRunStatus;
  journal_entry_id: string | null;
  journal_number: string | null;
  is_overdue: boolean;
  skip_reason: string | null;
  lines: TemplateLineOut[];
}

export type ScheduledReversalStatus =
  | "SCHEDULED"
  | "POSTED"
  | "EXCEPTION"
  | "CANCELLED";

export interface ScheduledReversalOut {
  id: string;
  original_journal_id: string;
  original_journal_number: string | null;
  run_id: string | null;
  due_date: string;
  status: ScheduledReversalStatus;
  posted_journal_id: string | null;
}

export interface TemplateListParams {
  page?: number;
  pageSize?: number;
  search?: string;
}

export interface RecurringListParams {
  page?: number;
  pageSize?: number;
  search?: string;
}

export interface RecurringRunListParams {
  page?: number;
  pageSize?: number;
  status?: RecurringRunStatus | "";
}

export interface ScheduledReversalListParams {
  page?: number;
  pageSize?: number;
  status?: ScheduledReversalStatus | "";
}

export function listJournalTemplates(
  params: TemplateListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<JournalTemplateOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    search: params.search,
  });
  return apiRequest<PageEnvelope<JournalTemplateOut> | JournalTemplateOut[]>(
    `${BASE}/journal-templates${query}`,
    { signal },
  ).then(normalizePage);
}

export function getJournalTemplate(
  templateId: string,
  signal?: AbortSignal,
): Promise<JournalTemplateOut> {
  return apiRequest<JournalTemplateOut>(
    `${BASE}/journal-templates/${templateId}`,
    { signal },
  );
}

export function createJournalTemplate(
  input: JournalTemplateCreateInput,
): Promise<JournalTemplateOut> {
  return apiMutation<JournalTemplateOut>(`${BASE}/journal-templates`, {
    body: input,
  });
}

export function updateJournalTemplate(
  templateId: string,
  input: JournalTemplateUpdateInput,
): Promise<JournalTemplateOut> {
  return apiMutation<JournalTemplateOut>(
    `${BASE}/journal-templates/${templateId}`,
    { method: "PATCH", body: input },
  );
}

export function deactivateJournalTemplate(
  templateId: string,
): Promise<JournalTemplateOut> {
  return apiMutation<JournalTemplateOut>(
    `${BASE}/journal-templates/${templateId}/deactivate`,
    { body: {} },
  );
}

export function listRecurringJournals(
  params: RecurringListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<RecurringJournalOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    search: params.search,
  });
  return apiRequest<
    PageEnvelope<RecurringJournalOut> | RecurringJournalOut[]
  >(`${BASE}/recurring-journals${query}`, { signal }).then(normalizePage);
}

export function getRecurringJournal(
  recurringId: string,
  signal?: AbortSignal,
): Promise<RecurringJournalOut> {
  return apiRequest<RecurringJournalOut>(
    `${BASE}/recurring-journals/${recurringId}`,
    { signal },
  );
}

export function createRecurringJournal(
  input: RecurringJournalCreateInput,
): Promise<RecurringJournalOut> {
  return apiMutation<RecurringJournalOut>(`${BASE}/recurring-journals`, {
    body: input,
  });
}

export function updateRecurringJournal(
  recurringId: string,
  input: RecurringJournalUpdateInput,
): Promise<RecurringJournalOut> {
  return apiMutation<RecurringJournalOut>(
    `${BASE}/recurring-journals/${recurringId}`,
    { method: "PATCH", body: input },
  );
}

export function deactivateRecurringJournal(
  recurringId: string,
): Promise<RecurringJournalOut> {
  return apiMutation<RecurringJournalOut>(
    `${BASE}/recurring-journals/${recurringId}/deactivate`,
    { body: {} },
  );
}

export function listRecurringJournalRuns(
  params: RecurringRunListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<RecurringJournalRunOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    status: params.status || undefined,
  });
  return apiRequest<
    PageEnvelope<RecurringJournalRunOut> | RecurringJournalRunOut[]
  >(`${BASE}/recurring-journal-runs${query}`, { signal }).then(normalizePage);
}

export function updateRecurringJournalRunLines(
  runId: string,
  lines: TemplateLineInput[],
): Promise<RecurringJournalRunOut> {
  return apiMutation<RecurringJournalRunOut>(
    `${BASE}/recurring-journal-runs/${runId}`,
    { method: "PATCH", body: { lines } },
  );
}

export function postRecurringJournalRun(runId: string): Promise<JournalOut> {
  return apiMutation<JournalOut>(
    `${BASE}/recurring-journal-runs/${runId}/post`,
    { body: {} },
  );
}

export function skipRecurringJournalRun(
  runId: string,
  reason: string,
): Promise<RecurringJournalRunOut> {
  return apiMutation<RecurringJournalRunOut>(
    `${BASE}/recurring-journal-runs/${runId}/skip`,
    { body: { reason } },
  );
}

export function listScheduledReversals(
  params: ScheduledReversalListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<ScheduledReversalOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    status: params.status || undefined,
  });
  return apiRequest<
    PageEnvelope<ScheduledReversalOut> | ScheduledReversalOut[]
  >(`${BASE}/scheduled-reversals${query}`, { signal }).then(normalizePage);
}

/**
 * The scheduled reversal linked to one journal, or null when there is none.
 * A 404 means "no scheduled reversal", not an error the user must see.
 */
export async function getJournalScheduledReversal(
  journalId: string,
  signal?: AbortSignal,
): Promise<ScheduledReversalOut | null> {
  try {
    const payload = await apiRequest<ScheduledReversalOut | null>(
      `${BASE}/journals/${journalId}/scheduled-reversal`,
      { signal },
    );
    return payload ?? null;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return null;
    }
    throw error;
  }
}

export function cancelScheduledReversal(
  reversalId: string,
  reason: string,
): Promise<ScheduledReversalOut> {
  return apiMutation<ScheduledReversalOut>(
    `${BASE}/scheduled-reversals/${reversalId}/cancel`,
    { body: { reason } },
  );
}

// ---------------------------------------------------------------------------
// GL account determination (feature 06A, GLD-01..GLD-12, ADR-0010)
// Hand-written against determination_routes.py / determination_schemas.py;
// schema.d.ts predates the paths (coordinator regenerates at integration).
// apiMutation sends an Idempotency-Key by default, as the routes require.
// ---------------------------------------------------------------------------

export type { AccountRole, DeterminationTransactionType };

export interface DeterminationTraceEntry {
  rule_id: string | null;
  outcome: string;
  source?: string | null;
  account_id?: string | null;
  specificity?: number | null;
  priority?: number | null;
  transaction_type?: string | null;
  vat_code_id?: string | null;
  [key: string]: unknown;
}

export interface EffectiveAccountOut {
  account_id: string | null;
  code: string | null;
  name: string | null;
  source: string;
  rule_id: string | null;
  role: string;
  transaction_type: string;
  trace: DeterminationTraceEntry[];
}

export interface DeterminationRuleOut {
  id: string;
  transaction_type: string;
  role: string;
  warehouse_id: string | null;
  product_category_code: string | null;
  product_id: string | null;
  supplier_id: string | null;
  customer_id: string | null;
  customer_group_id: string | null;
  country: string | null;
  /** Feature 06C: charge-definition dimension on charge rules. */
  charge_definition_id: string | null;
  account_id: string;
  account_code: string;
  account_name: string;
  priority: number;
  valid_from: string | null;
  valid_to: string | null;
  notes: string | null;
  is_active: boolean;
  version: number;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

export interface DeterminationRuleCreateInput {
  transaction_type: DeterminationTransactionType;
  role: AccountRole;
  account_id: string;
  warehouse_id?: string | null;
  product_category_code?: string | null;
  product_id?: string | null;
  supplier_id?: string | null;
  customer_id?: string | null;
  customer_group_id?: string | null;
  country?: string | null;
  /** Feature 06C: charge roles scope a rule to one charge definition. */
  charge_definition_id?: string | null;
  priority?: number;
  valid_from?: string | null;
  valid_to?: string | null;
  notes?: string | null;
  is_active?: boolean;
}

export interface DeterminationRuleUpdateInput {
  transaction_type?: DeterminationTransactionType;
  role?: AccountRole;
  account_id?: string;
  warehouse_id?: string | null;
  product_category_code?: string | null;
  product_id?: string | null;
  supplier_id?: string | null;
  customer_id?: string | null;
  customer_group_id?: string | null;
  country?: string | null;
  /** Feature 06C: charge roles scope a rule to one charge definition. */
  charge_definition_id?: string | null;
  priority?: number;
  valid_from?: string | null;
  valid_to?: string | null;
  notes?: string | null;
  is_active?: boolean;
}

export interface DeterminationListParams {
  page?: number;
  pageSize?: number;
  role?: string;
  transactionType?: string;
  isActive?: boolean;
}

export interface EffectiveAccountParams {
  role: AccountRole | string;
  transactionType: DeterminationTransactionType | string;
  warehouseId?: string | null;
  productCategoryCode?: string | null;
  productId?: string | null;
  supplierId?: string | null;
  customerId?: string | null;
  customerGroupId?: string | null;
  country?: string | null;
  vatCodeId?: string | null;
  onDate?: string | null;
}

export interface SimulateDeterminationInput {
  transaction_type: DeterminationTransactionType;
  role: AccountRole;
  warehouse_id?: string | null;
  product_category_code?: string | null;
  product_id?: string | null;
  supplier_id?: string | null;
  customer_id?: string | null;
  customer_group_id?: string | null;
  country?: string | null;
  vat_code_id?: string | null;
  on_date?: string | null;
}

export function listDeterminationRules(
  params: DeterminationListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<DeterminationRuleOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    role: params.role || undefined,
    transaction_type: params.transactionType || undefined,
    is_active: params.isActive,
  });
  return apiRequest<PageEnvelope<DeterminationRuleOut> | DeterminationRuleOut[]>(
    `${BASE}/account-determination/rules${query}`,
    { signal },
  ).then(normalizePage);
}

export function getDeterminationRule(
  ruleId: string,
  signal?: AbortSignal,
): Promise<ApiResult<DeterminationRuleOut>> {
  return apiRequestWithMeta<DeterminationRuleOut>(
    `${BASE}/account-determination/rules/${ruleId}`,
    { signal },
  );
}

export function createDeterminationRule(
  input: DeterminationRuleCreateInput,
): Promise<DeterminationRuleOut> {
  return apiMutation<DeterminationRuleOut>(
    `${BASE}/account-determination/rules`,
    { body: input },
  );
}

export async function updateDeterminationRule(
  ruleId: string,
  input: DeterminationRuleUpdateInput,
  etag: string | null,
): Promise<DeterminationRuleOut> {
  if (etag) {
    const result = await apiMutationWithMeta<DeterminationRuleOut>(
      `${BASE}/account-determination/rules/${ruleId}`,
      { method: "PATCH", body: input, headers: { "If-Match": etag } },
    );
    return result.data;
  }
  return apiMutation<DeterminationRuleOut>(
    `${BASE}/account-determination/rules/${ruleId}`,
    { method: "PATCH", body: input },
  );
}

export function deactivateDeterminationRule(
  ruleId: string,
): Promise<DeterminationRuleOut> {
  return apiMutation<DeterminationRuleOut>(
    `${BASE}/account-determination/rules/${ruleId}/deactivate`,
    { body: {} },
  );
}

export function getEffectiveAccount(
  params: EffectiveAccountParams,
  signal?: AbortSignal,
): Promise<EffectiveAccountOut> {
  const query = queryString({
    role: params.role,
    transaction_type: params.transactionType,
    warehouse_id: params.warehouseId || undefined,
    product_category_code: params.productCategoryCode || undefined,
    product_id: params.productId || undefined,
    supplier_id: params.supplierId || undefined,
    customer_id: params.customerId || undefined,
    customer_group_id: params.customerGroupId || undefined,
    country: params.country || undefined,
    vat_code_id: params.vatCodeId || undefined,
    on_date: params.onDate || undefined,
  });
  return apiRequest<EffectiveAccountOut>(
    `${BASE}/account-determination/effective${query}`,
    { signal },
  );
}

export function simulateDetermination(
  input: SimulateDeterminationInput,
): Promise<EffectiveAccountOut> {
  return apiMutation<EffectiveAccountOut>(
    `${BASE}/account-determination/simulate`,
    { body: input },
  );
}

// ---------------------------------------------------------------------------
// Accounting dimensions (feature 06D, DIM-01..08, ADR-0019)
// Hand-written against the fixed 06D contract; schema.d.ts predates these
// paths, so dimension paths must not be imported from it. apiMutation sends
// an Idempotency-Key on every POST/PATCH/PUT by default.
// ---------------------------------------------------------------------------

export type DimensionRequiredFor = "NONE" | "PL_ONLY" | "ALL";

export interface DimensionOut {
  id: string;
  code: string;
  name: string;
  required_for: DimensionRequiredFor;
  default_value_id: string | null;
  is_active: boolean;
}

export interface DimensionCreateInput {
  code: string;
  name: string;
  required_for: DimensionRequiredFor;
  default_value_id?: string | null;
  is_active?: boolean;
}

export interface DimensionUpdateInput {
  name?: string;
  required_for?: DimensionRequiredFor;
  default_value_id?: string | null;
  is_active?: boolean;
}

export interface DimensionValueOut {
  id: string;
  dimension_id: string;
  code: string;
  name: string;
  is_active: boolean;
}

export interface DimensionValueCreateInput {
  code: string;
  name: string;
  is_active?: boolean;
}

export interface DimensionValueUpdateInput {
  name?: string;
  is_active?: boolean;
}

export type DimensionOwnerType =
  | "customer"
  | "supplier"
  | "product"
  | "warehouse"
  | "product_category"
  | "customer_group";

export interface DimensionDefaultEntry {
  dimension_id: string;
  value_id: string | null;
}

export interface DimensionDefaultsOut {
  owner_type: string;
  owner_id: string;
  defaults: DimensionDefaultEntry[];
}

export interface DimensionDefaultsPutInput {
  owner_type: DimensionOwnerType;
  owner_id: string;
  defaults: DimensionDefaultEntry[];
}

export type DimensionResolutionSource =
  | "LINE"
  | "SOURCE_LINE"
  | "SOURCE_HEADER"
  | "MASTER"
  | "DEFAULT"
  | "NONE";

export interface DimensionResolveInput {
  dimension_id: string;
  explicit_value_id?: string | null;
  source_line_value_id?: string | null;
  source_header_value_id?: string | null;
  master_value_id?: string | null;
}

export interface DimensionResolveOut {
  value_id: string | null;
  value_code: string | null;
  source: DimensionResolutionSource;
}

export interface DimensionListParams {
  page?: number;
  pageSize?: number;
}

export function listDimensions(
  params: DimensionListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<DimensionOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize ?? 100,
  });
  return apiRequest<PageEnvelope<DimensionOut> | DimensionOut[]>(
    `${BASE}/dimensions${query}`,
    { signal },
  ).then(normalizePage);
}

export function getDimension(
  dimensionId: string,
  signal?: AbortSignal,
): Promise<ApiResult<DimensionOut>> {
  return apiRequestWithMeta<DimensionOut>(`${BASE}/dimensions/${dimensionId}`, {
    signal,
  });
}

export function createDimension(input: DimensionCreateInput): Promise<DimensionOut> {
  return apiMutation<DimensionOut>(`${BASE}/dimensions`, { body: input });
}

export async function updateDimension(
  dimensionId: string,
  input: DimensionUpdateInput,
  etag: string | null,
): Promise<DimensionOut> {
  if (etag) {
    const result = await apiMutationWithMeta<DimensionOut>(
      `${BASE}/dimensions/${dimensionId}`,
      { method: "PATCH", body: input, headers: { "If-Match": etag } },
    );
    return result.data;
  }
  return apiMutation<DimensionOut>(`${BASE}/dimensions/${dimensionId}`, {
    method: "PATCH",
    body: input,
  });
}

export function deactivateDimension(dimensionId: string): Promise<DimensionOut> {
  return apiMutation<DimensionOut>(`${BASE}/dimensions/${dimensionId}/deactivate`, {
    body: {},
  });
}

export function listDimensionValues(
  dimensionId: string,
  signal?: AbortSignal,
): Promise<PageEnvelope<DimensionValueOut>> {
  return apiRequest<PageEnvelope<DimensionValueOut> | DimensionValueOut[]>(
    `${BASE}/dimensions/${dimensionId}/values?page_size=100`,
    { signal },
  ).then(normalizePage);
}

export function createDimensionValue(
  dimensionId: string,
  input: DimensionValueCreateInput,
): Promise<DimensionValueOut> {
  return apiMutation<DimensionValueOut>(`${BASE}/dimensions/${dimensionId}/values`, {
    body: input,
  });
}

export function updateDimensionValue(
  dimensionId: string,
  valueId: string,
  input: DimensionValueUpdateInput,
): Promise<DimensionValueOut> {
  return apiMutation<DimensionValueOut>(
    `${BASE}/dimensions/${dimensionId}/values/${valueId}`,
    { method: "PATCH", body: input },
  );
}

export function deactivateDimensionValue(
  dimensionId: string,
  valueId: string,
): Promise<DimensionValueOut> {
  return apiMutation<DimensionValueOut>(
    `${BASE}/dimensions/${dimensionId}/values/${valueId}/deactivate`,
    { body: {} },
  );
}

export function resolveDimension(
  input: DimensionResolveInput,
): Promise<DimensionResolveOut> {
  return apiMutation<DimensionResolveOut>(`${BASE}/dimensions/resolve`, {
    body: input,
  });
}

export function getDimensionDefaults(
  ownerType: DimensionOwnerType,
  ownerId: string,
  signal?: AbortSignal,
): Promise<DimensionDefaultsOut> {
  const query = queryString({ owner_type: ownerType, owner_id: ownerId });
  return apiRequest<DimensionDefaultsOut>(`${BASE}/dimension-defaults${query}`, {
    signal,
  });
}

export function putDimensionDefaults(
  input: DimensionDefaultsPutInput,
): Promise<DimensionDefaultsOut> {
  return apiMutation<DimensionDefaultsOut>(`${BASE}/dimension-defaults`, {
    method: "PUT",
    body: input,
  });
}
