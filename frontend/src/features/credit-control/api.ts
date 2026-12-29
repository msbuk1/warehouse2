import { apiMutation, apiRequest, ApiError } from "@/lib/api/client";
import { t } from "@/lib/labels";

/**
 * Hand-written client for feature 25 (customer statements and credit
 * control). Types mirror `backend/app/domains/finance/creditcontrol/
 * schemas.py` exactly: money crosses the API boundary as decimal strings
 * end to end, never floats. Reads use `apiRequest`; writes use
 * `apiMutation` (auto Idempotency-Key, as the credit-control routes
 * require); PDF downloads are authenticated blob fetches mirroring the
 * reporting export download because the shared client parses JSON only.
 * Paths are under `/creditcontrol` (statement runs are
 * `/creditcontrol/statement-runs`, disputes `/creditcontrol/disputes/...`,
 * promises and account history `/creditcontrol/customers/...`).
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

const BASE = "/api/v1/creditcontrol";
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

export interface PdfDownload {
  blob: Blob;
  filename: string;
}

/**
 * Authenticated blob fetch for a credit-control PDF (statement or
 * reminder letter). ApiError status carries 409 (not rendered/released
 * yet) and 404 (missing) so callers can word those cases plainly.
 */
async function downloadPdf(
  path: string,
  fallbackFilename: string,
): Promise<PdfDownload> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    credentials: "include",
    headers: { Accept: "application/pdf" },
  });
  if (!response.ok) {
    let message = response.statusText || t("credit-control.the-pdf-download-failed", "The PDF download failed.");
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

// ---------------------------------------------------------------------------
// Statements and statement runs
// ---------------------------------------------------------------------------

export interface StatementAgeingOut {
  current: string;
  days_1_30: string;
  days_31_60: string;
  days_61_90: string;
  days_91_120: string;
  over_120: string;
  total: string;
  as_at: string;
}

export interface StatementLineOut {
  type: string;
  date: string;
  reference: string;
  due_date: string | null;
  debit: string;
  credit: string;
  running_balance: string;
}

export interface StatementOut {
  id: string;
  statement_run_id: string;
  customer_id: string;
  version: number;
  period_from: string;
  period_to: string;
  opening_balance: string;
  closing_balance: string;
  ageing: StatementAgeingOut;
  customer_name: string | null;
  customer_address_line1: string | null;
  customer_address_line2: string | null;
  customer_city: string | null;
  customer_county: string | null;
  customer_postcode: string | null;
  customer_country_code: string | null;
  sha256: string | null;
  byte_size: number | null;
  status: string;
  error_text: string | null;
}

export interface StatementDetailOut extends StatementOut {
  lines: StatementLineOut[];
  credit_held_footer: string;
}

export type StatementSelectionKind = "ALL" | "GROUP" | "LIST";

export interface StatementSelectionIn {
  kind: StatementSelectionKind;
  customer_group_id?: string | null;
  customer_ids?: string[];
}

export interface StatementRunCreateInput {
  period_from: string;
  period_to: string;
  selection: StatementSelectionIn;
}

export interface StatementRunCreatedOut {
  run_id: string;
  job_id: string;
  statement_count: number;
  period_from: string;
  period_to: string;
}

export interface StatementRunRetryOut {
  run_id: string;
  job_id: string;
  reset_count: number;
}

export interface StatementCountsOut {
  total: number;
  rendered: number;
  failed: number;
  pending: number;
}

export interface StatementRunOut {
  id: string;
  run_id: string;
  job_id: string | null;
  period_from: string;
  period_to: string;
  selection_kind: string;
  customer_group_id: string | null;
  customer_ids: string[] | null;
  job_status: string | null;
  job_progress: number | null;
  job_error: string | null;
  statements: StatementOut[];
  counts: StatementCountsOut;
}

export interface StatementListParams {
  page?: number;
  pageSize?: number;
  customerId?: string;
  runId?: string;
  status?: string;
  periodFrom?: string;
  periodTo?: string;
}

export function listStatements(
  params: StatementListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<StatementOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    customer_id: params.customerId || undefined,
    run_id: params.runId || undefined,
    status: params.status || undefined,
    period_from: params.periodFrom || undefined,
    period_to: params.periodTo || undefined,
  });
  return apiRequest<PageEnvelope<StatementOut>>(`${BASE}/statements${query}`, {
    signal,
  });
}

export function getStatement(
  statementId: string,
  signal?: AbortSignal,
): Promise<StatementDetailOut> {
  return apiRequest<StatementDetailOut>(`${BASE}/statements/${statementId}`, {
    signal,
  });
}

export function getStatementRun(
  runId: string,
  signal?: AbortSignal,
): Promise<StatementRunOut> {
  return apiRequest<StatementRunOut>(`${BASE}/statement-runs/${runId}`, {
    signal,
  });
}

/** 202 create; `apiMutation` sends the required Idempotency-Key. */
export function createStatementRun(
  input: StatementRunCreateInput,
): Promise<StatementRunCreatedOut> {
  return apiMutation<StatementRunCreatedOut>(`${BASE}/statement-runs`, {
    method: "POST",
    body: input,
  });
}

/** 202 retry of FAILED statements; 409 when a job for the run is queued. */
export function retryFailedStatements(
  runId: string,
): Promise<StatementRunRetryOut> {
  return apiMutation<StatementRunRetryOut>(
    `${BASE}/statement-runs/${runId}/retry-failed`,
    { method: "POST", body: {} },
  );
}

export function downloadStatementPdf(
  statementId: string,
): Promise<PdfDownload> {
  return downloadPdf(
    `${BASE}/statements/${statementId}/pdf`,
    `statement-${statementId}.pdf`,
  );
}

// ---------------------------------------------------------------------------
// Reminders (suggestions)
// ---------------------------------------------------------------------------

export interface ReminderOut {
  id: string;
  customer_id: string;
  policy_id: string;
  step_id: string;
  step_days_overdue: number;
  interval_days: number;
  status: string;
  generation_date: string;
  issued_at: string | null;
  issued_by: string | null;
  cancel_reason: string | null;
  sha256: string | null;
  byte_size: number | null;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

export interface ReminderInvoiceOut {
  id: string;
  reminder_id: string;
  sales_invoice_id: string;
  step_id: string;
  coverage_status: string;
  exclusion_reason: string | null;
  open_amount_snapshot: string;
  sales_invoice_number: string | null;
  due_date: string | null;
}

export interface ReminderDetailOut extends ReminderOut {
  invoices: ReminderInvoiceOut[];
  template_code: string | null;
  template_subject: string | null;
  template_body: string | null;
  overdue_amount: string;
  oldest_due_date: string | null;
}

export interface ReminderListParams {
  page?: number;
  pageSize?: number;
  customerId?: string;
  status?: string;
}

export function listReminders(
  params: ReminderListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<ReminderOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    customer_id: params.customerId || undefined,
    status: params.status || undefined,
  });
  return apiRequest<PageEnvelope<ReminderOut>>(`${BASE}/reminders${query}`, {
    signal,
  });
}

export function getReminder(
  reminderId: string,
  signal?: AbortSignal,
): Promise<ReminderDetailOut> {
  return apiRequest<ReminderDetailOut>(`${BASE}/reminders/${reminderId}`, {
    signal,
  });
}

/** 202 `{ job_id }`; 409 when a suggestion job is already queued. */
export function runRemindersNow(): Promise<{ job_id: string }> {
  return apiMutation<{ job_id: string }>(`${BASE}/reminders/run-now`, {
    method: "POST",
    body: {},
  });
}

/** 422 when no covered invoice remains eligible after revalidation. */
export function releaseReminder(
  reminderId: string,
): Promise<ReminderDetailOut> {
  return apiMutation<ReminderDetailOut>(
    `${BASE}/reminders/${reminderId}/release`,
    { method: "POST", body: {} },
  );
}

export function cancelReminder(
  reminderId: string,
  reason: string,
): Promise<ReminderDetailOut> {
  return apiMutation<ReminderDetailOut>(
    `${BASE}/reminders/${reminderId}/cancel`,
    { method: "POST", body: { reason } },
  );
}

export function downloadReminderPdf(
  reminderId: string,
): Promise<PdfDownload> {
  return downloadPdf(
    `${BASE}/reminders/${reminderId}/pdf`,
    `reminder-${reminderId}.pdf`,
  );
}

// ---------------------------------------------------------------------------
// Reminder policies and message templates
// ---------------------------------------------------------------------------

export interface MessageTemplateOut {
  id: string;
  code: string;
  subject: string;
  body: string;
  is_active: boolean;
  version: number;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

export interface MessageTemplateCreateInput {
  code: string;
  subject: string;
  body: string;
  is_active?: boolean;
}

export interface MessageTemplatePatchInput {
  code?: string | null;
  subject?: string | null;
  body?: string | null;
  is_active?: boolean | null;
}

export interface ReminderPolicyStepOut {
  id: string;
  policy_id: string;
  template_id: string;
  days_overdue: number;
  interval_days: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ReminderPolicyOut {
  id: string;
  name: string;
  is_active: boolean;
  version: number;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
  steps: ReminderPolicyStepOut[];
}

export interface ReminderPolicyStepCreateInput {
  days_overdue: number;
  interval_days: number;
  template_id: string;
  is_active?: boolean;
}

export interface ReminderPolicyStepPatchInput {
  days_overdue?: number | null;
  interval_days?: number | null;
  template_id?: string | null;
  is_active?: boolean | null;
}

export function listReminderPolicies(
  params: { page?: number; pageSize?: number } = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<ReminderPolicyOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
  });
  return apiRequest<PageEnvelope<ReminderPolicyOut>>(
    `${BASE}/reminder-policies${query}`,
    { signal },
  );
}

export function createReminderPolicy(name: string): Promise<ReminderPolicyOut> {
  return apiMutation<ReminderPolicyOut>(`${BASE}/reminder-policies`, {
    method: "POST",
    body: { name },
  });
}

export function patchReminderPolicy(
  policyId: string,
  name: string,
): Promise<ReminderPolicyOut> {
  return apiMutation<ReminderPolicyOut>(
    `${BASE}/reminder-policies/${policyId}`,
    { method: "PATCH", body: { name } },
  );
}

export function activateReminderPolicy(
  policyId: string,
): Promise<ReminderPolicyOut> {
  return apiMutation<ReminderPolicyOut>(
    `${BASE}/reminder-policies/${policyId}/activate`,
    { method: "POST", body: {} },
  );
}

export function createReminderPolicyStep(
  policyId: string,
  input: ReminderPolicyStepCreateInput,
): Promise<ReminderPolicyStepOut> {
  return apiMutation<ReminderPolicyStepOut>(
    `${BASE}/reminder-policies/${policyId}/steps`,
    { method: "POST", body: input },
  );
}

export function patchReminderPolicyStep(
  stepId: string,
  input: ReminderPolicyStepPatchInput,
): Promise<ReminderPolicyStepOut> {
  return apiMutation<ReminderPolicyStepOut>(
    `${BASE}/reminder-policies/steps/${stepId}`,
    { method: "PATCH", body: input },
  );
}

/**
 * Unreferenced steps delete (204 → null here); referenced steps are
 * deactivated instead (200 with the step), which the caller surfaces.
 */
export async function deleteReminderPolicyStep(
  stepId: string,
): Promise<ReminderPolicyStepOut | null> {
  const result = await apiMutation<ReminderPolicyStepOut | undefined>(
    `${BASE}/reminder-policies/steps/${stepId}`,
    { method: "DELETE" },
  );
  return result ?? null;
}

export function listMessageTemplates(
  params: { page?: number; pageSize?: number } = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<MessageTemplateOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
  });
  return apiRequest<PageEnvelope<MessageTemplateOut>>(
    `${BASE}/message-templates${query}`,
    { signal },
  );
}

/** Unknown `{{tokens}}` are a 422 from the server. */
export function createMessageTemplate(
  input: MessageTemplateCreateInput,
): Promise<MessageTemplateOut> {
  return apiMutation<MessageTemplateOut>(`${BASE}/message-templates`, {
    method: "POST",
    body: input,
  });
}

export function patchMessageTemplate(
  templateId: string,
  input: MessageTemplatePatchInput,
): Promise<MessageTemplateOut> {
  return apiMutation<MessageTemplateOut>(
    `${BASE}/message-templates/${templateId}`,
    { method: "PATCH", body: input },
  );
}

// ---------------------------------------------------------------------------
// Disputes, promises and account history
// ---------------------------------------------------------------------------

export interface DisputeOut {
  id: string;
  sales_invoice_id: string;
  status: string;
  reason: string;
  outcome: string | null;
  opened_by: string;
  opened_at: string;
  closed_by: string | null;
  closed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface PromiseOut {
  id: string;
  customer_id: string;
  promised_date: string;
  amount: string;
  note: string | null;
  status: string;
  fulfilled_at: string | null;
  fulfilled_by: string | null;
  broken_at: string | null;
  broken_by: string | null;
  broken_reason: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  cancel_reason: string | null;
  is_overdue: boolean;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

export interface PromiseCreateInput {
  promised_date: string;
  amount: string;
  note?: string | null;
}

export type AccountHistoryKind =
  | "statement"
  | "reminder"
  | "dispute"
  | "promise"
  | "hold";

export interface AccountHistoryEntryOut {
  kind: AccountHistoryKind;
  occurred_at: string;
  id: string;
  title: string | null;
  status: string | null;
  period_from: string | null;
  period_to: string | null;
  version: number | null;
  closing_balance: string | null;
  step_days_overdue: number | null;
  interval_days: number | null;
  sales_invoice_id: string | null;
  reason: string | null;
  outcome: string | null;
  opened_at: string | null;
  closed_at: string | null;
  promised_date: string | null;
  amount: string | null;
  note: string | null;
  action: string | null;
  actor: string | null;
}

export function listDisputesForInvoice(
  invoiceId: string,
  params: { page?: number; pageSize?: number } = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<DisputeOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
  });
  return apiRequest<PageEnvelope<DisputeOut>>(
    `${BASE}/sales-invoices/${invoiceId}/disputes${query}`,
    { signal },
  );
}

export function createDispute(
  invoiceId: string,
  reason: string,
): Promise<DisputeOut> {
  return apiMutation<DisputeOut>(
    `${BASE}/sales-invoices/${invoiceId}/disputes`,
    { method: "POST", body: { reason } },
  );
}

export function closeDispute(
  disputeId: string,
  outcome: string,
): Promise<DisputeOut> {
  return apiMutation<DisputeOut>(`${BASE}/disputes/${disputeId}/close`, {
    method: "POST",
    body: { outcome },
  });
}

export function listPromisesForCustomer(
  customerId: string,
  params: { page?: number; pageSize?: number } = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<PromiseOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
  });
  return apiRequest<PageEnvelope<PromiseOut>>(
    `${BASE}/customers/${customerId}/promises${query}`,
    { signal },
  );
}

export function createPromise(
  customerId: string,
  input: PromiseCreateInput,
): Promise<PromiseOut> {
  return apiMutation<PromiseOut>(`${BASE}/customers/${customerId}/promises`, {
    method: "POST",
    body: input,
  });
}

export function cancelPromise(
  promiseId: string,
  reason: string,
): Promise<PromiseOut> {
  return apiMutation<PromiseOut>(`${BASE}/promises/${promiseId}/cancel`, {
    method: "POST",
    body: { reason },
  });
}

export function breakPromise(
  promiseId: string,
  reason?: string | null,
): Promise<PromiseOut> {
  return apiMutation<PromiseOut>(`${BASE}/promises/${promiseId}/break`, {
    method: "POST",
    body: { reason: reason ?? null },
  });
}

export interface AccountHistoryParams {
  page?: number;
  pageSize?: number;
  /** Comma-separated kinds, e.g. `statement,promise`; omitted = all. */
  types?: string;
}

export function listAccountHistory(
  customerId: string,
  params: AccountHistoryParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<AccountHistoryEntryOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    types: params.types || undefined,
  });
  return apiRequest<PageEnvelope<AccountHistoryEntryOut>>(
    `${BASE}/customers/${customerId}/account-history${query}`,
    { signal },
  );
}
