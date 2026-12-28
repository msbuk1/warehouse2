import {
  keepPreviousData,
  queryOptions,
  type QueryClient,
} from "@tanstack/react-query";

import {
  getSupplierItem,
  listSupplierItems,
  type SupplierItemListParams,
} from "./api";

const supplierItemKeys = {
  all: ["master-data", "supplier-items"] as const,
  list: (params: SupplierItemListParams) =>
    ["master-data", "supplier-items", "list", params] as const,
  detail: (itemId: string) =>
    ["master-data", "supplier-items", "detail", itemId] as const,
};

export function supplierItemsQueryOptions(params: SupplierItemListParams) {
  return queryOptions({
    queryKey: supplierItemKeys.list(params),
    queryFn: ({ signal }) => listSupplierItems(params, signal),
    placeholderData: keepPreviousData,
  });
}

export function supplierItemQueryOptions(itemId: string) {
  return queryOptions({
    queryKey: supplierItemKeys.detail(itemId),
    queryFn: ({ signal }) => getSupplierItem(itemId, signal),
    enabled: Boolean(itemId),
  });
}

/**
 * The same record shows on the product, on the supplier and in the list, so a
 * change from any of them refreshes all three.
 */
export function invalidateSupplierItems(queryClient: QueryClient): void {
  for (const queryKey of [
    supplierItemKeys.all,
    ["master-data", "item-suppliers"],
    ["master-data", "product"],
    ["master-data", "products"],
  ]) {
    void queryClient.invalidateQueries({ queryKey });
  }
}
