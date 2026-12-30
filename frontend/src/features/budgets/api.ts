import {
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  parseError,
  type ApiResult,
} from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import type { DimensionValueOut, PageEnvelope } from "@/features/ledger/api";

type Schemas = components["schemas"];

export type BudgetOut = Schemas["BudgetOut"];
export type BudgetDetail = Schemas["BudgetDetailOut"];
export type BudgetPeriod = Schemas["BudgetPeriodOut"];
export type BudgetRowOut = Schemas["BudgetRowOut"];
export type BudgetRowDimension = Schemas["BudgetRowDimensionOut"];
export type BudgetStatus = BudgetOut["status"];
export type BudgetPage = Schemas["Page_BudgetOut_"];
export type BudgetCreateInput = Schemas["BudgetCreateRequest"];
export type BudgetUpdateInput = Schemas["BudgetUpdateRequest"];
export type BudgetSpreadInput = Schemas["BudgetSpreadRequest"];
export type BudgetImportCheck = Schemas["BudgetImportCheckOut"];
export type BudgetCopyInput = Schemas["BudgetCopyRequest"];

const BASE = "/api/v1/budgets";

export interface BudgetListParams {
  page: number;
  fiscalYearId: string;
  status: BudgetStatus | "";
}

export function listBudgets(params: BudgetListParams, signal?: AbortSignal): Promise<BudgetPage> {
  const search = new URLSearchParams({ page: String(params.page), page_size: "20" });
  if (params.fiscalYearId) search.set("fiscal_year_id", params.fiscalYearId);
  if (params.status) search.set("status", params.status);
  return apiRequest<BudgetPage>(`${BASE}?${search}`, { signal });
}

export function getBudget(budgetId: string, signal?: AbortSignal): Promise<ApiResult<BudgetDetail>> {
  return apiRequestWithMeta<BudgetDetail>(`${BASE}/${budgetId}`, { signal });
}

export function createBudget(input: BudgetCreateInput): Promise<ApiResult<BudgetDetail>> {
  return apiMutationWithMeta<BudgetDetail>(BASE, { body: input });
}

export function copyBudget(budgetId: string, input: BudgetCopyInput): Promise<ApiResult<BudgetDetail>> {
  return apiMutationWithMeta<BudgetDetail>(`${BASE}/${budgetId}/copy`, { body: input });
}

/** Changes to an existing draft carry the ETag the draft was read with. */
function ifMatch(etag: string | null): Record<string, string> {
  return etag ? { "If-Match": etag } : {};
}

export function updateBudget(
  budgetId: string,
  input: BudgetUpdateInput,
  etag: string | null,
): Promise<ApiResult<BudgetDetail>> {
  return apiMutationWithMeta<BudgetDetail>(`${BASE}/${budgetId}`, {
    method: "PATCH",
    body: input,
    headers: ifMatch(etag),
  });
}

export function spreadBudgetRow(
  budgetId: string,
  input: BudgetSpreadInput,
  etag: string | null,
): Promise<ApiResult<BudgetDetail>> {
  return apiMutationWithMeta<BudgetDetail>(`${BASE}/${budgetId}/spread`, {
    body: input,
    headers: ifMatch(etag),
  });
}

export function changeBudgetStatus(
  budgetId: string,
  action: "activate" | "archive",
  etag: string | null,
): Promise<ApiResult<BudgetDetail>> {
  return apiMutationWithMeta<BudgetDetail>(`${BASE}/${budgetId}/${action}`, {
    headers: ifMatch(etag),
  });
}

const CSV_HEADERS = { "Content-Type": "text/csv" };

/** Say what importing the file would change. Nothing is saved. */
export function checkBudgetFile(budgetId: string, file: File): Promise<BudgetImportCheck> {
  return apiRequest<BudgetImportCheck>(`${BASE}/${budgetId}/import/check`, {
    method: "POST",
    headers: CSV_HEADERS,
    body: file,
  });
}

export function importBudgetFile(
  budgetId: string,
  file: File,
  etag: string | null,
): Promise<ApiResult<BudgetDetail>> {
  return apiMutationWithMeta<BudgetDetail>(`${BASE}/${budgetId}/import`, {
    headers: { ...CSV_HEADERS, ...ifMatch(etag) },
    body: file,
  });
}

/** The budget as a file that can be edited in a spreadsheet and imported. */
export async function downloadBudgetFile(budget: BudgetOut): Promise<void> {
  const response = await fetch(`${BASE}/${budget.id}/amounts.csv`, { credentials: "include" });
  if (!response.ok) throw await parseError(response);
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = `${budget.name}, version ${budget.version_number}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Every value of a dimension, read a page at a time so none is left out. */
export async function listEveryDimensionValue(
  dimensionId: string,
  signal?: AbortSignal,
): Promise<DimensionValueOut[]> {
  const values: DimensionValueOut[] = [];
  for (let page = 1; ; page += 1) {
    const result = await apiRequest<PageEnvelope<DimensionValueOut>>(
      `/api/v1/dimensions/${dimensionId}/values?page=${page}&page_size=100`,
      { signal },
    );
    values.push(...result.data);
    if (result.data.length === 0 || values.length >= result.pagination.total) {
      return values;
    }
  }
}

/** Every version of a year's budget, so the report can offer all of them. */
export async function listEveryBudget(
  fiscalYearId: string,
  signal?: AbortSignal,
): Promise<BudgetOut[]> {
  const budgets: BudgetOut[] = [];
  for (let page = 1; ; page += 1) {
    const result = await apiRequest<PageEnvelope<BudgetOut>>(
      `${BASE}?fiscal_year_id=${fiscalYearId}&page=${page}&page_size=100`,
      { signal },
    );
    budgets.push(...result.data);
    if (result.data.length === 0 || budgets.length >= result.pagination.total) {
      return budgets;
    }
  }
}
