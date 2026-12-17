import { queryOptions, type QueryClient } from "@tanstack/react-query";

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
  listPriceLists,
  type DiscountListParams,
  type PriceListListParams,
} from "./api";

export const pricingKeys = {
  priceLists: (params: PriceListListParams) =>
    ["pricing", "price-lists", params] as const,
  priceList: (priceListId: string) =>
    ["pricing", "price-list", priceListId] as const,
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

export function priceListQueryOptions(priceListId: string) {
  return queryOptions({
    queryKey: pricingKeys.priceList(priceListId),
    queryFn: ({ signal }) => getPriceListRecord(priceListId, signal),
    enabled: Boolean(priceListId),
  });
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
