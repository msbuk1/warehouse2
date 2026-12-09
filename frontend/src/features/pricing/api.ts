import {
  apiMutation,
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  type ApiResult,
} from "@/lib/api/client";

/**
 * Hand-written client for feature 14 (customer pricing). The generated
 * schema is stale for these endpoints until the coordinator regenerates it,
 * so the fixed contract for this feature is modelled here instead of
 * imported from schema.d.ts, mirroring the approach used by feature 05
 * (partners). Amounts and quantities cross the API boundary as decimal
 * strings end to end — never floats.
 *
 * Contract assumptions for the backend builder:
 * - List endpoints return the house page envelope `{ data, pagination }`;
 *   a plain array is also tolerated (normalised to a one-page envelope).
 * - Single-record reads may carry an ETag; PATCH sends `If-Match` only
 *   when the read returned one, so either ETag style works.
 * - Dates are `YYYY-MM-DD` strings or null (unbounded).
 */

export type PricingSource =
  | "LINE_OVERRIDE"
  | "CUSTOMER_PRICE"
  | "HEADER_PRICE_LIST"
  | "GROUP_DEFAULT_PRICE_LIST"
  | "RETAIL_PRICE";

export type DiscountScopeType = "PRODUCT" | "TYPE" | "CATEGORY";

export interface PriceListLineOut {
  id: string;
  line_number: number;
  product_id: string;
  product_code: string | null;
  product_name: string | null;
  min_qty: string;
  unit_price: string;
  valid_from: string | null;
  valid_to: string | null;
}

export interface PriceListOut {
  id: string;
  name: string;
  is_active: boolean;
  valid_from: string | null;
  valid_to: string | null;
  lines: PriceListLineOut[];
}

export interface PriceListLineInput {
  product_id: string;
  min_qty: string;
  unit_price: string;
  valid_from?: string | null;
  valid_to?: string | null;
  is_active?: boolean;
}

export interface PriceListCreateInput {
  name: string;
  valid_from?: string | null;
  valid_to?: string | null;
  is_active?: boolean;
  lines: PriceListLineInput[];
}

export interface PriceListUpdateInput {
  name?: string;
  valid_from?: string | null;
  valid_to?: string | null;
  is_active?: boolean;
  /** Omitted = unchanged; supplied = replace wholesale. */
  lines?: PriceListLineInput[];
}

export interface CustomerPriceOut {
  id: string;
  customer_id: string;
  customer_code: string | null;
  customer_name: string | null;
  product_id: string;
  product_code: string | null;
  product_name: string | null;
  min_qty: string;
  unit_price: string;
  valid_from: string | null;
  valid_to: string | null;
  is_active: boolean;
}

export interface CustomerPriceCreateInput {
  customer_id: string;
  product_id: string;
  min_qty: string;
  unit_price: string;
  valid_from?: string | null;
  valid_to?: string | null;
  is_active?: boolean;
}

export interface CustomerPriceUpdateInput {
  customer_id?: string;
  product_id?: string;
  min_qty?: string;
  unit_price?: string;
  valid_from?: string | null;
  valid_to?: string | null;
  is_active?: boolean;
}

export interface DiscountOut {
  id: string;
  scope_type: DiscountScopeType;
  product_id: string | null;
  product_code: string | null;
  product_name: string | null;
  product_type_id: string | null;
  product_type_name: string | null;
  category_id: string | null;
  category_name: string | null;
  discount_pct: string;
  valid_from: string | null;
  valid_to: string | null;
  is_active: boolean;
}

export interface DiscountCreateInput {
  scope_type: DiscountScopeType;
  product_id?: string | null;
  product_type_id?: string | null;
  category_id?: string | null;
  discount_pct: string;
  valid_from?: string | null;
  valid_to?: string | null;
  is_active?: boolean;
}

export interface DiscountUpdateInput {
  scope_type?: DiscountScopeType;
  product_id?: string | null;
  product_type_id?: string | null;
  category_id?: string | null;
  discount_pct?: string;
  valid_from?: string | null;
  valid_to?: string | null;
  is_active?: boolean;
}

export interface PricingPreviewInput {
  product_id: string;
  customer_id: string | null;
  quantity: string;
  header_price_list_id: string | null;
  document_date: string;
  line_override_price: string | null;
  line_override_discount_pct: string | null;
}

export interface PricingPreviewOut {
  unit_price: string;
  discount_pct: string;
  line_total: string;
  source: PricingSource;
  matched_min_qty: string | null;
  price_list_id: string | null;
  customer_price_id: string | null;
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

export interface PricingPageParams {
  page?: number;
  pageSize?: number;
  search?: string;
  isActive?: boolean;
}

export type PriceListListParams = PricingPageParams;
export type CustomerPriceListParams = PricingPageParams;
export type DiscountListParams = PricingPageParams;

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

function listQuery(params: PricingPageParams): string {
  return queryString({
    page: params.page,
    page_size: params.pageSize,
    search: params.search,
    is_active: params.isActive,
  });
}

function normalizePage<T>(
  payload: PageEnvelope<T> | T[],
): PageEnvelope<T> {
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

function listRequest<T>(
  path: string,
  signal?: AbortSignal,
): Promise<PageEnvelope<T>> {
  return apiRequest<PageEnvelope<T> | T[]>(path, { signal }).then(
    normalizePage,
  );
}

function patchRecord<T>(
  path: string,
  input: unknown,
  etag: string | null | undefined,
): Promise<ApiResult<T>> {
  if (etag) {
    return apiMutationWithMeta<T>(path, {
      method: "PATCH",
      body: input,
      headers: { "If-Match": etag },
    });
  }
  return apiMutationWithMeta<T>(path, { method: "PATCH", body: input });
}

/** Humanised source label for the preview result (feature 14 reuse). */
export function pricingSourceLabel(source: PricingSource | string): string {
  switch (source) {
    case "LINE_OVERRIDE":
      return "LINE OVERRIDE";
    case "CUSTOMER_PRICE":
      return "CUSTOMER PRICE";
    case "HEADER_PRICE_LIST":
      return "HEADER PRICE LIST";
    case "GROUP_DEFAULT_PRICE_LIST":
      return "GROUP DEFAULT LIST";
    case "RETAIL_PRICE":
      return "RETAIL PRICE";
    default:
      return source.replace(/_/g, " ");
  }
}

/** "CODE · NAME" display, falling back to the id when names are absent. */
export function namedLabel(
  code: string | null | undefined,
  name: string | null | undefined,
  id: string,
): string {
  const parts = [code, name].filter(
    (part): part is string => Boolean(part && part.trim()),
  );
  return parts.length > 0 ? parts.join(" · ") : id;
}

export function validityLabel(
  validFrom: string | null,
  validTo: string | null,
): string {
  return `${validFrom ?? "…"} — ${validTo ?? "…"}`;
}

export function scopeLabel(scope: DiscountScopeType): string {
  if (scope === "PRODUCT") {
    return "PRODUCT";
  }
  if (scope === "TYPE") {
    return "TYPE";
  }
  return "CATEGORY";
}

export function discountTargetLabel(discount: DiscountOut): string {
  if (discount.scope_type === "PRODUCT") {
    return namedLabel(
      discount.product_code,
      discount.product_name,
      discount.product_id ?? discount.id,
    );
  }
  if (discount.scope_type === "TYPE") {
    return discount.product_type_name ?? discount.product_type_id ?? "—";
  }
  return discount.category_name ?? discount.category_id ?? "—";
}

// ---------------------------------------------------------------------------
// Price lists
// ---------------------------------------------------------------------------

export function listPriceLists(
  params: PriceListListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<PriceListOut>> {
  return listRequest<PriceListOut>(
    `${BASE}/price-lists${listQuery(params)}`,
    signal,
  );
}

export function getPriceListRecord(
  priceListId: string,
  signal?: AbortSignal,
): Promise<ApiResult<PriceListOut>> {
  return apiRequestWithMeta<PriceListOut>(
    `${BASE}/price-lists/${priceListId}`,
    { signal },
  );
}

export function createPriceList(
  input: PriceListCreateInput,
): Promise<PriceListOut> {
  return apiMutation<PriceListOut>(`${BASE}/price-lists`, { body: input });
}

export function updatePriceList(
  priceListId: string,
  input: PriceListUpdateInput,
  etag: string | null | undefined,
): Promise<ApiResult<PriceListOut>> {
  return patchRecord<PriceListOut>(
    `${BASE}/price-lists/${priceListId}`,
    input,
    etag,
  );
}

export function deactivatePriceList(
  priceListId: string,
): Promise<PriceListOut> {
  return apiMutation<PriceListOut>(
    `${BASE}/price-lists/${priceListId}/deactivate`,
    { body: {} },
  );
}

// ---------------------------------------------------------------------------
// Customer prices
// ---------------------------------------------------------------------------

export function listCustomerPrices(
  params: CustomerPriceListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<CustomerPriceOut>> {
  return listRequest<CustomerPriceOut>(
    `${BASE}/customer-prices${listQuery(params)}`,
    signal,
  );
}

export function getCustomerPriceRecord(
  customerPriceId: string,
  signal?: AbortSignal,
): Promise<ApiResult<CustomerPriceOut>> {
  return apiRequestWithMeta<CustomerPriceOut>(
    `${BASE}/customer-prices/${customerPriceId}`,
    { signal },
  );
}

export function createCustomerPrice(
  input: CustomerPriceCreateInput,
): Promise<CustomerPriceOut> {
  return apiMutation<CustomerPriceOut>(`${BASE}/customer-prices`, {
    body: input,
  });
}

export function updateCustomerPrice(
  customerPriceId: string,
  input: CustomerPriceUpdateInput,
  etag: string | null | undefined,
): Promise<ApiResult<CustomerPriceOut>> {
  return patchRecord<CustomerPriceOut>(
    `${BASE}/customer-prices/${customerPriceId}`,
    input,
    etag,
  );
}

export function deactivateCustomerPrice(
  customerPriceId: string,
): Promise<CustomerPriceOut> {
  return apiMutation<CustomerPriceOut>(
    `${BASE}/customer-prices/${customerPriceId}/deactivate`,
    { body: {} },
  );
}

// ---------------------------------------------------------------------------
// Discounts
// ---------------------------------------------------------------------------

export function listDiscounts(
  params: DiscountListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<DiscountOut>> {
  return listRequest<DiscountOut>(
    `${BASE}/discounts${listQuery(params)}`,
    signal,
  );
}

export function getDiscountRecord(
  discountId: string,
  signal?: AbortSignal,
): Promise<ApiResult<DiscountOut>> {
  return apiRequestWithMeta<DiscountOut>(`${BASE}/discounts/${discountId}`, {
    signal,
  });
}

export function createDiscount(
  input: DiscountCreateInput,
): Promise<DiscountOut> {
  return apiMutation<DiscountOut>(`${BASE}/discounts`, { body: input });
}

export function updateDiscount(
  discountId: string,
  input: DiscountUpdateInput,
  etag: string | null | undefined,
): Promise<ApiResult<DiscountOut>> {
  return patchRecord<DiscountOut>(
    `${BASE}/discounts/${discountId}`,
    input,
    etag,
  );
}

export function deactivateDiscount(discountId: string): Promise<DiscountOut> {
  return apiMutation<DiscountOut>(`${BASE}/discounts/${discountId}/deactivate`, {
    body: {},
  });
}

// ---------------------------------------------------------------------------
// Pricing preview (one resolution entry point — feature 14, reused by 15)
// ---------------------------------------------------------------------------

export function previewPricing(
  input: PricingPreviewInput,
): Promise<PricingPreviewOut> {
  return apiMutation<PricingPreviewOut>(`${BASE}/pricing/preview`, {
    body: input,
  });
}
