import {
  apiMutation,
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  type ApiResult,
} from "@/lib/api/client";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

/**
 * Hand-written client for feature 14/31 (customer pricing). Price lists and
 * customer price structures share one hierarchy under `/price-lists`:
 * price list -> effective ranges -> products -> optional quantity breaks.
 * Amounts and quantities cross the API boundary as decimal strings end to
 * end — never floats.
 */

export type PricingSource =
  | "LINE_OVERRIDE"
  | "CUSTOMER_PRICE"
  | "HEADER_PRICE_LIST"
  | "GROUP_DEFAULT_PRICE_LIST"
  | "RETAIL_PRICE";

export type DiscountScopeType = "PRODUCT" | "TYPE" | "CATEGORY";
export type PriceListKind = "GENERAL" | "CUSTOMER" | "ALL";

export interface PriceListBreakOut {
  id: string;
  min_qty: string;
  unit_price: string;
}

export interface PriceListProductOut {
  id: string;
  product_id: string;
  product_code: string | null;
  product_name: string | null;
  product_rrp: string | null;
  unit_price: string;
  breaks: PriceListBreakOut[];
}

export interface PriceListRangeOut {
  id: string;
  valid_from: string | null;
  valid_to: string | null;
  products: PriceListProductOut[];
  /** Whole-range counts; present on summary reads and grid responses. */
  product_count?: number;
  break_count?: number;
}

export interface PriceListOut {
  id: string;
  name: string;
  customer_id: string | null;
  customer_code: string | null;
  customer_name: string | null;
  is_active: boolean;
  ranges: PriceListRangeOut[];
  version: number;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

export interface PriceListBreakInput {
  min_qty: string;
  unit_price: string;
}

export interface PriceListProductInput {
  product_id: string;
  unit_price: string;
  breaks: PriceListBreakInput[];
}

export interface PriceListRangeInput {
  valid_from: string | null;
  valid_to: string | null;
  products: PriceListProductInput[];
}

export interface PriceListCreateInput {
  name?: string | null;
  customer_id?: string | null;
  is_active?: boolean;
  ranges: PriceListRangeInput[];
}

export interface PriceListUpdateInput {
  name?: string | null;
  is_active?: boolean;
  /** Omitted = unchanged; supplied (even empty) replaces the ranges tree. */
  ranges?: PriceListRangeInput[];
}

export interface PriceListRangeCreateInput {
  valid_from: string | null;
  valid_to: string | null;
}

export interface PriceListRangeUpdateInput {
  valid_from?: string | null;
  valid_to?: string | null;
}

export interface PriceListRangeProductUpdateInput {
  unit_price: string;
}

export interface PriceListRangeProductBreaksUpdateInput {
  breaks: PriceListBreakInput[];
}

export interface PriceListRangeProductsAddOut {
  added: PriceListProductOut[];
  skipped_product_ids: string[];
}

export interface RangeProductsPageParams {
  page?: number;
  pageSize?: number;
  search?: string;
  sort?: string;
  filter?: string;
}

export interface DiscountOut {
  id: string;
  scope_type: DiscountScopeType;
  product_id: string | null;
  product_code: string | null;
  product_name: string | null;
  product_type_code: string | null;
  product_type_name: string | null;
  category_code: string | null;
  category_name: string | null;
  discount_pct: string;
  valid_from: string | null;
  valid_to: string | null;
  is_active: boolean;
}

export interface DiscountCreateInput {
  scope_type: DiscountScopeType;
  product_id?: string | null;
  product_type_code?: string | null;
  category_code?: string | null;
  discount_pct: string;
  valid_from?: string | null;
  valid_to?: string | null;
  is_active?: boolean;
}

export interface DiscountUpdateInput {
  scope_type?: DiscountScopeType;
  product_id?: string | null;
  product_type_code?: string | null;
  category_code?: string | null;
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
  price_list_name: string | null;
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

export interface PriceListListParams extends PricingPageParams {
  kind?: PriceListKind;
  customerId?: string;
  sort?: string;
}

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

function priceListQuery(params: PriceListListParams): string {
  return queryString({
    page: params.page,
    page_size: params.pageSize,
    search: params.search,
    is_active: params.isActive,
    kind: params.kind,
    customer_id: params.customerId,
    sort: params.sort,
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

function conditionalHeaders(
  etag: string | null | undefined,
): Record<string, string> | undefined {
  return etag ? { "If-Match": etag } : undefined;
}

function patchRecord<T>(
  path: string,
  input: unknown,
  etag: string | null | undefined,
): Promise<ApiResult<T>> {
  return apiMutationWithMeta<T>(path, {
    method: "PATCH",
    body: input,
    headers: conditionalHeaders(etag),
  });
}

function deleteRecord<T>(
  path: string,
  etag: string | null | undefined,
): Promise<ApiResult<T>> {
  return apiMutationWithMeta<T>(path, {
    method: "DELETE",
    headers: conditionalHeaders(etag),
  });
}

/** Humanised source label for the preview result (feature 14 reuse). */
export function pricingSourceLabel(source: PricingSource | string): string {
  switch (source) {
    case "LINE_OVERRIDE":
      return t("pricing.line-override", "Line override");
    case "CUSTOMER_PRICE":
      return t("pricing.customer-price", "Customer price");
    case "HEADER_PRICE_LIST":
      return t("pricing.header-price-list", "Header price list");
    case "GROUP_DEFAULT_PRICE_LIST":
      return t("pricing.group-default-list", "Group default list");
    case "RETAIL_PRICE":
      return t("pricing.retail-price", "Retail price");
    default:
      return sentenceCase(source);
  }
}

/** "CODE · NAME" display, falling back to the supplied label. */
export function namedLabel(
  code: string | null | undefined,
  name: string | null | undefined,
  fallback: string,
): string {
  const parts = [code, name].filter(
    (part): part is string => Boolean(part && part.trim()),
  );
  return parts.length > 0 ? parts.join(" · ") : fallback;
}

export function validityLabel(
  validFrom: string | null,
  validTo: string | null,
): string {
  return `${validFrom ?? "…"} — ${validTo ?? "…"}`;
}

/** Human label for one effective range; null bounds are unbounded. */
export function rangePeriodLabel(
  validFrom: string | null,
  validTo: string | null,
): string {
  if (!validFrom && !validTo) {
    return t("pricing.always", "Always");
  }
  if (validFrom && validTo) {
    return `${validFrom} — ${validTo}`;
  }
  if (validFrom) {
    return t("pricing.from-valid-from", "From {validFrom}", { validFrom });
  }
  return t("pricing.to-valid-to", "To {validTo}", { validTo });
}

export function priceListRangeCount(
  list: Pick<PriceListOut, "ranges">,
): number {
  return list.ranges.length;
}

export function priceListRangeProductCount(
  range: Pick<PriceListRangeOut, "products" | "product_count">,
): number {
  return range.product_count ?? range.products.length;
}

export function priceListRangeBreakCount(
  range: Pick<PriceListRangeOut, "products" | "break_count">,
): number {
  return (
    range.break_count ??
    range.products.reduce((total, product) => total + product.breaks.length, 0)
  );
}

export function priceListProductCount(
  list: Pick<PriceListOut, "ranges">,
): number {
  return list.ranges.reduce(
    (total, range) => total + priceListRangeProductCount(range),
    0,
  );
}

export function priceListBreakCount(
  list: Pick<PriceListOut, "ranges">,
): number {
  return list.ranges.reduce(
    (total, range) => total + priceListRangeBreakCount(range),
    0,
  );
}

/** Customer structure label; never falls back to a raw UUID. */
export function priceListCustomerLabel(
  list: Pick<PriceListOut, "customer_code" | "customer_name" | "name">,
): string {
  const parts = [list.customer_code, list.customer_name].filter(
    (part): part is string => Boolean(part && part.trim()),
  );
  return parts.length > 0 ? parts.join(" · ") : list.name;
}

/** Product row label; never falls back to a raw UUID. */
export function priceListProductLabel(
  product: Pick<PriceListProductOut, "product_code" | "product_name">,
): string {
  const parts = [product.product_code, product.product_name].filter(
    (part): part is string => Boolean(part && part.trim()),
  );
  return parts.length > 0 ? parts.join(" · ") : t("common.product", "Product");
}

export function scopeLabel(scope: DiscountScopeType): string {
  if (scope === "PRODUCT") {
    return t("common.product", "Product");
  }
  if (scope === "TYPE") {
    return t("common.type", "Type");
  }
  return t("common.category", "Category");
}

export function discountTargetLabel(discount: DiscountOut): string {
  if (discount.scope_type === "PRODUCT") {
    return namedLabel(
      discount.product_code,
      discount.product_name,
      t("common.product", "Product"),
    );
  }
  if (discount.scope_type === "TYPE") {
    return (
      discount.product_type_name ??
      namedLabel(null, null, t("pricing.product-type", "Product type"))
    );
  }
  return discount.category_name ?? namedLabel(null, null, t("common.category", "Category"));
}

// ---------------------------------------------------------------------------
// Price lists (general lists and customer price structures)
// ---------------------------------------------------------------------------

export function listPriceLists(
  params: PriceListListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<PriceListOut>> {
  return listRequest<PriceListOut>(
    `${BASE}/price-lists${priceListQuery(params)}`,
    signal,
  );
}

export function getPriceListRecord(
  priceListId: string,
  options: { signal?: AbortSignal; includeProducts?: boolean } = {},
): Promise<ApiResult<PriceListOut>> {
  const includeProducts = options.includeProducts ?? true;
  const suffix = includeProducts ? "" : "?include_products=false";
  return apiRequestWithMeta<PriceListOut>(
    `${BASE}/price-lists/${priceListId}${suffix}`,
    { signal: options.signal },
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
    `${BASE}/price-lists/${priceListId}?include_products=false`,
    input,
    etag,
  );
}

export function deactivatePriceList(
  priceListId: string,
  etag?: string | null,
): Promise<PriceListOut> {
  return apiMutation<PriceListOut>(
    `${BASE}/price-lists/${priceListId}/deactivate`,
    {
      body: {},
      ...(etag ? { headers: { "If-Match": etag } } : {}),
    },
  );
}

export function listPriceListRangeProducts(
  priceListId: string,
  rangeId: string,
  params: RangeProductsPageParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<PriceListProductOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    search: params.search,
    sort: params.sort,
    filter: params.filter,
  });
  return listRequest<PriceListProductOut>(
    `${BASE}/price-lists/${priceListId}/ranges/${rangeId}/products${query}`,
    signal,
  );
}

export function addPriceListRange(
  priceListId: string,
  input: PriceListRangeCreateInput,
  etag: string | null | undefined,
): Promise<ApiResult<PriceListRangeOut>> {
  return apiMutationWithMeta<PriceListRangeOut>(
    `${BASE}/price-lists/${priceListId}/ranges`,
    { method: "POST", body: input, headers: conditionalHeaders(etag) },
  );
}

export function updatePriceListRange(
  priceListId: string,
  rangeId: string,
  input: PriceListRangeUpdateInput,
  etag: string | null | undefined,
): Promise<ApiResult<PriceListRangeOut>> {
  return patchRecord<PriceListRangeOut>(
    `${BASE}/price-lists/${priceListId}/ranges/${rangeId}`,
    input,
    etag,
  );
}

export function removePriceListRange(
  priceListId: string,
  rangeId: string,
  etag: string | null | undefined,
): Promise<ApiResult<void>> {
  return deleteRecord<void>(
    `${BASE}/price-lists/${priceListId}/ranges/${rangeId}`,
    etag,
  );
}

export function addPriceListRangeProducts(
  priceListId: string,
  rangeId: string,
  input: { products: PriceListProductInput[] },
  etag: string | null | undefined,
): Promise<ApiResult<PriceListRangeProductsAddOut>> {
  return apiMutationWithMeta<PriceListRangeProductsAddOut>(
    `${BASE}/price-lists/${priceListId}/ranges/${rangeId}/products`,
    { method: "POST", body: input, headers: conditionalHeaders(etag) },
  );
}

export function updatePriceListRangeProduct(
  priceListId: string,
  rangeId: string,
  productRowId: string,
  input: PriceListRangeProductUpdateInput,
  etag: string | null | undefined,
): Promise<ApiResult<PriceListProductOut>> {
  return patchRecord<PriceListProductOut>(
    `${BASE}/price-lists/${priceListId}/ranges/${rangeId}/products/${productRowId}`,
    input,
    etag,
  );
}

export function updatePriceListRangeProductBreaks(
  priceListId: string,
  rangeId: string,
  productRowId: string,
  input: PriceListRangeProductBreaksUpdateInput,
  etag: string | null | undefined,
): Promise<ApiResult<PriceListProductOut>> {
  return apiMutationWithMeta<PriceListProductOut>(
    `${BASE}/price-lists/${priceListId}/ranges/${rangeId}/products/${productRowId}/breaks`,
    { method: "PUT", body: input, headers: conditionalHeaders(etag) },
  );
}

export function removePriceListRangeProduct(
  priceListId: string,
  rangeId: string,
  productRowId: string,
  etag: string | null | undefined,
): Promise<ApiResult<void>> {
  return deleteRecord<void>(
    `${BASE}/price-lists/${priceListId}/ranges/${rangeId}/products/${productRowId}`,
    etag,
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
