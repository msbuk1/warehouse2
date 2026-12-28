import {
  apiMutation,
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  type ApiResult,
} from "@/lib/api/client";

/** Fulfilment method settings client (feature 47 slice 1). */

export type AllocationMode = "AUTOMATIC" | "MANUAL";
export type NonStockInvoicing = "STRAIGHT_TO_INVOICE" | "WITH_GOODS";
export type InvoiceTiming = "ON_DESPATCH" | "ON_ACKNOWLEDGEMENT";

export interface FulfilmentMethodOut {
  id: string;
  code: string;
  name: string;
  is_active: boolean;
  allocation_mode: AllocationMode | string;
  ship_complete: boolean;
  non_stock_invoicing: NonStockInvoicing | string;
  invoice_timing: InvoiceTiming | string;
  despatch_method_id: string | null;
  default_warehouse_id: string | null;
  version: number;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

export interface FulfilmentMethodCreateInput {
  code: string;
  name: string;
  allocation_mode: AllocationMode;
  ship_complete: boolean;
  non_stock_invoicing: NonStockInvoicing;
  invoice_timing: InvoiceTiming;
  despatch_method_id?: string | null;
  default_warehouse_id?: string | null;
  is_active?: boolean;
}

export interface FulfilmentMethodUpdateInput {
  name?: string;
  allocation_mode?: AllocationMode;
  ship_complete?: boolean;
  non_stock_invoicing?: NonStockInvoicing;
  invoice_timing?: InvoiceTiming;
  despatch_method_id?: string | null;
  default_warehouse_id?: string | null;
  is_active?: boolean;
}

export interface FulfilmentMethodListParams {
  page?: number;
  pageSize?: number;
  search?: string;
  isActive?: boolean;
}

export interface FulfilmentMethodPage {
  data: FulfilmentMethodOut[];
  pagination: {
    page: number;
    page_size: number;
    total: number;
    pages: number;
  };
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

export function listFulfilmentMethods(
  params: FulfilmentMethodListParams = {},
  signal?: AbortSignal,
): Promise<FulfilmentMethodPage> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    search: params.search,
    is_active: params.isActive,
  });
  return apiRequest<FulfilmentMethodPage>(`${BASE}/fulfilment-methods${query}`, {
    signal,
  });
}

export function getFulfilmentMethodRecord(
  methodId: string,
  signal?: AbortSignal,
): Promise<ApiResult<FulfilmentMethodOut>> {
  return apiRequestWithMeta<FulfilmentMethodOut>(
    `${BASE}/fulfilment-methods/${methodId}`,
    { signal },
  );
}

export function createFulfilmentMethod(
  input: FulfilmentMethodCreateInput,
): Promise<FulfilmentMethodOut> {
  return apiMutation<FulfilmentMethodOut>(`${BASE}/fulfilment-methods`, {
    body: input,
  });
}

export function updateFulfilmentMethod(
  methodId: string,
  input: FulfilmentMethodUpdateInput,
  etag: string,
): Promise<ApiResult<FulfilmentMethodOut>> {
  return apiMutationWithMeta<FulfilmentMethodOut>(
    `${BASE}/fulfilment-methods/${methodId}`,
    { method: "PATCH", body: input, headers: { "If-Match": etag } },
  );
}

export function deactivateFulfilmentMethod(
  methodId: string,
  etag?: string,
): Promise<FulfilmentMethodOut> {
  return apiMutation<FulfilmentMethodOut>(
    `${BASE}/fulfilment-methods/${methodId}/deactivate`,
    {
      body: {},
      ...(etag ? { headers: { "If-Match": etag } } : {}),
    },
  );
}

export function deleteFulfilmentMethod(
  methodId: string,
  etag?: string,
): Promise<void> {
  return apiMutation<void>(`${BASE}/fulfilment-methods/${methodId}`, {
    method: "DELETE",
    ...(etag ? { headers: { "If-Match": etag } } : {}),
  });
}

export function getCompanyDefaultFulfilmentMethod(
  signal?: AbortSignal,
): Promise<FulfilmentMethodOut> {
  return apiRequest<FulfilmentMethodOut>(
    `${BASE}/fulfilment-methods/company-default`,
    { signal },
  );
}

export function setCompanyDefaultFulfilmentMethod(
  fulfilmentMethodId: string,
): Promise<FulfilmentMethodOut> {
  return apiMutation<FulfilmentMethodOut>(
    `${BASE}/fulfilment-methods/company-default`,
    { method: "PATCH", body: { fulfilment_method_id: fulfilmentMethodId } },
  );
}
