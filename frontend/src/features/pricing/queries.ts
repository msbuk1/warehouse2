import { queryOptions, type QueryClient } from "@tanstack/react-query";

import type { ApiResult } from "@/lib/api/client";
import {
  listProductCategories,
  listProducts,
  listProductTypes,
  type ProductCategoryRecord,
  type ProductRecord,
  type ProductTypeRecord,
} from "@/lib/api/catalog";
import {
  getDiscountRecord,
  getPriceListRecord,
  listDiscounts,
  listPriceListRangeProducts,
  listPriceLists,
  type DiscountListParams,
  type PageEnvelope,
  type PriceListListParams,
  type PriceListOut,
  type PriceListProductOut,
  type PriceListRangeOut,
  type RangeProductsPageParams,
} from "./api";

export const pricingKeys = {
  priceLists: (params: PriceListListParams) =>
    ["pricing", "price-lists", params] as const,
  priceList: (priceListId: string) =>
    ["pricing", "price-list", priceListId] as const,
  rangeProductsPrefix: (priceListId: string, rangeId: string) =>
    ["pricing", "price-list", priceListId, "range", rangeId, "products"] as const,
  rangeProducts: (
    priceListId: string,
    rangeId: string,
    params: RangeProductsPageParams,
  ) =>
    [
      "pricing",
      "price-list",
      priceListId,
      "range",
      rangeId,
      "products",
      params,
    ] as const,
  discounts: (params: DiscountListParams) =>
    ["pricing", "discounts", params] as const,
  discount: (discountId: string) =>
    ["pricing", "discount", discountId] as const,
  catalogProducts: ["pricing", "catalog", "products"] as const,
  catalogCategories: ["pricing", "catalog", "product-categories"] as const,
  catalogProductTypes: ["pricing", "catalog", "product-types"] as const,
};

export function priceListsQueryOptions(params: PriceListListParams = {}) {
  return queryOptions({
    queryKey: pricingKeys.priceLists(params),
    queryFn: ({ signal }) => listPriceLists(params, signal),
  });
}

export function priceListQueryOptions(
  priceListId: string,
  options: { includeProducts?: boolean } = {},
) {
  const includeProducts = options.includeProducts ?? true;
  return queryOptions({
    queryKey: pricingKeys.priceList(priceListId),
    queryFn: ({ signal }) =>
      getPriceListRecord(priceListId, { signal, includeProducts }),
    enabled: Boolean(priceListId),
  });
}

export function rangeProductsQueryOptions(
  priceListId: string,
  rangeId: string,
  params: RangeProductsPageParams = {},
) {
  return queryOptions({
    queryKey: pricingKeys.rangeProducts(priceListId, rangeId, params),
    queryFn: ({ signal }) =>
      listPriceListRangeProducts(priceListId, rangeId, params, signal),
    enabled: Boolean(priceListId && rangeId),
    placeholderData: (previousData) => previousData,
  });
}

export function currentPriceListEtag(
  queryClient: QueryClient,
  priceListId: string,
): string | undefined {
  const cached = queryClient.getQueryData<ApiResult<PriceListOut>>(
    pricingKeys.priceList(priceListId),
  );
  return cached?.etag ?? undefined;
}

/** Adopt the version/ETag returned by a granular write before the next write. */
export function adoptPriceListVersion(
  queryClient: QueryClient,
  priceListId: string,
  etag: string | null | undefined,
): void {
  if (!etag) {
    return;
  }
  queryClient.setQueryData<ApiResult<PriceListOut>>(
    pricingKeys.priceList(priceListId),
    (old) => {
      if (!old) {
        return old;
      }
      const match = /^"?(\d+)"?$/.exec(etag.trim());
      const version = match ? Number(match[1]) : old.data.version + 1;
      return { ...old, etag, data: { ...old.data, version } };
    },
  );
}

export function replaceCachedPriceList(
  queryClient: QueryClient,
  priceListId: string,
  result: ApiResult<PriceListOut>,
): void {
  queryClient.setQueryData<ApiResult<PriceListOut>>(
    pricingKeys.priceList(priceListId),
    result,
  );
}

export function patchCachedRange(
  queryClient: QueryClient,
  priceListId: string,
  rangeId: string,
  updater: (range: PriceListRangeOut) => PriceListRangeOut,
): void {
  queryClient.setQueryData<ApiResult<PriceListOut>>(
    pricingKeys.priceList(priceListId),
    (old) => {
      if (!old) {
        return old;
      }
      return {
        ...old,
        data: {
          ...old.data,
          ranges: old.data.ranges.map((range) =>
            range.id === rangeId ? updater(range) : range,
          ),
        },
      };
    },
  );
}

export function appendCachedRange(
  queryClient: QueryClient,
  priceListId: string,
  range: PriceListRangeOut,
): void {
  queryClient.setQueryData<ApiResult<PriceListOut>>(
    pricingKeys.priceList(priceListId),
    (old) => {
      if (!old) {
        return old;
      }
      if (old.data.ranges.some((existing) => existing.id === range.id)) {
        return old;
      }
      return {
        ...old,
        data: { ...old.data, ranges: [...old.data.ranges, range] },
      };
    },
  );
}

export function removeCachedRange(
  queryClient: QueryClient,
  priceListId: string,
  rangeId: string,
): void {
  queryClient.setQueryData<ApiResult<PriceListOut>>(
    pricingKeys.priceList(priceListId),
    (old) => {
      if (!old) {
        return old;
      }
      return {
        ...old,
        data: {
          ...old.data,
          ranges: old.data.ranges.filter((range) => range.id !== rangeId),
        },
      };
    },
  );
}

/** Update one product row across every cached page of a range's grid. */
export function updateCachedProductRow(
  queryClient: QueryClient,
  priceListId: string,
  rangeId: string,
  row: PriceListProductOut,
): void {
  queryClient.setQueriesData<PageEnvelope<PriceListProductOut>>(
    { queryKey: pricingKeys.rangeProductsPrefix(priceListId, rangeId) },
    (old) => {
      if (!old) {
        return old;
      }
      let changed = false;
      const data = old.data.map((item) => {
        if (item.id !== row.id) {
          return item;
        }
        changed = true;
        return row;
      });
      return changed ? { ...old, data } : old;
    },
  );
}

async function fetchAllActiveProducts(
  signal?: AbortSignal,
): Promise<ProductRecord[]> {
  const rows: ProductRecord[] = [];
  let page = 1;
  let pages = 1;
  do {
    const result = await listProducts(
      { page, pageSize: 100, isActive: true },
      signal,
    );
    rows.push(...result.data);
    pages = Math.max(1, result.pagination.pages);
    page += 1;
  } while (page <= pages && page <= 500);
  return rows.filter((row) => row.is_active);
}

async function fetchAllActiveCategories(
  signal?: AbortSignal,
): Promise<ProductCategoryRecord[]> {
  const rows: ProductCategoryRecord[] = [];
  let page = 1;
  let pages = 1;
  do {
    const result = await listProductCategories(
      { page, pageSize: 100, isActive: true },
      signal,
    );
    rows.push(...result.data);
    pages = Math.max(1, result.pagination.pages);
    page += 1;
  } while (page <= pages && page <= 500);
  return rows.filter((row) => row.is_active);
}

async function fetchAllActiveProductTypes(
  signal?: AbortSignal,
): Promise<ProductTypeRecord[]> {
  const rows: ProductTypeRecord[] = [];
  let page = 1;
  let pages = 1;
  do {
    const result = await listProductTypes(
      { page, pageSize: 100, isActive: true },
      signal,
    );
    rows.push(...result.data);
    pages = Math.max(1, result.pagination.pages);
    page += 1;
  } while (page <= pages && page <= 500);
  return rows.filter((row) => row.is_active);
}

/** All active products, following every page of the product master. */
export function pricingProductsQueryOptions() {
  return queryOptions({
    queryKey: pricingKeys.catalogProducts,
    queryFn: ({ signal }) => fetchAllActiveProducts(signal),
  });
}

export function pricingCategoriesQueryOptions() {
  return queryOptions({
    queryKey: pricingKeys.catalogCategories,
    queryFn: ({ signal }) => fetchAllActiveCategories(signal),
  });
}

export function pricingProductTypesQueryOptions() {
  return queryOptions({
    queryKey: pricingKeys.catalogProductTypes,
    queryFn: ({ signal }) => fetchAllActiveProductTypes(signal),
  });
}

export function discountsQueryOptions(params: DiscountListParams = {}) {
  return queryOptions({
    queryKey: pricingKeys.discounts(params),
    queryFn: ({ signal }) => listDiscounts(params, signal),
  });
}

export function discountQueryOptions(discountId: string) {
  return queryOptions({
    queryKey: pricingKeys.discount(discountId),
    queryFn: ({ signal }) => getDiscountRecord(discountId, signal),
    enabled: Boolean(discountId),
  });
}

/** Invalidate price-list list/detail caches and order-line preview caches. */
export function invalidatePriceListQueries(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({
    queryKey: ["pricing", "price-lists"],
  });
  void queryClient.invalidateQueries({
    queryKey: ["pricing", "price-list"],
  });
  void queryClient.invalidateQueries({
    queryKey: ["sales", "pricing-preview"],
  });
}
