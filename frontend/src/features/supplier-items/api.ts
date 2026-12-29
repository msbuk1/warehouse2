import {
  apiMutation,
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  type ApiResult,
} from "@/lib/api/client";
import type { CatalogPage } from "@/lib/api/catalog";
import type { IncotermValues } from "@/features/partners/api";
import type { components } from "@/lib/api/schema";

/** Supplier items (feature 41, SIT-01): one supplier's terms for one product. */

export type SupplierItemOut = components["schemas"]["SupplierItemOut"];
export type SupplierItemPage = CatalogPage<SupplierItemOut>;

/** Decimal fields stay strings end to end, never floats. */
export interface SupplierItemUpdateInput extends Partial<IncotermValues> {
  supplier_part_number?: string | null;
  lead_time_days?: number | null;
  /** Changing it needs catalog:supplier-price:edit (SIT-07). */
  unit_cost?: string | null;
  moq?: string | null;
  order_multiple?: string | null;
  is_default?: boolean;
  is_active?: boolean;
}

export interface SupplierItemCreateInput
  extends Omit<SupplierItemUpdateInput, "is_active"> {
  product_id: string;
  supplier_id: string;
}

export interface SupplierItemListParams {
  page?: number;
  pageSize?: number;
  search?: string;
  supplierId?: string;
  isActive?: boolean;
}

const BASE = "/api/v1/supplier-items";

export function listSupplierItems(
  params: SupplierItemListParams,
  signal?: AbortSignal,
): Promise<SupplierItemPage> {
  const query = new URLSearchParams();
  const values = {
    page: params.page,
    page_size: params.pageSize,
    search: params.search,
    supplier_id: params.supplierId,
    is_active: params.isActive,
  };
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== "") {
      query.set(key, String(value));
    }
  }
  return apiRequest<SupplierItemPage>(`${BASE}?${query.toString()}`, { signal });
}

export function getSupplierItem(
  itemId: string,
  signal?: AbortSignal,
): Promise<ApiResult<SupplierItemOut>> {
  return apiRequestWithMeta<SupplierItemOut>(`${BASE}/${itemId}`, { signal });
}

export function createSupplierItem(
  input: SupplierItemCreateInput,
): Promise<SupplierItemOut> {
  return apiMutation<SupplierItemOut>(BASE, { body: input });
}

export function updateSupplierItem(
  itemId: string,
  input: SupplierItemUpdateInput,
  etag: string,
): Promise<ApiResult<SupplierItemOut>> {
  return apiMutationWithMeta<SupplierItemOut>(`${BASE}/${itemId}`, {
    method: "PATCH",
    body: input,
    headers: { "If-Match": etag },
  });
}
