import { queryOptions } from "@tanstack/react-query";

import {
  getProductRecord,
  getUomRecord,
  listProductWarehouses,
  listProducts,
  listUoms,
  type ProductListParams,
  type ProductWarehouseListParams,
  type UomListParams,
} from "@/lib/api/catalog";
import {
  getLocationRecord,
  getWarehouseRecord,
  listLocations,
  listWarehouses,
  type LocationListParams,
  type WarehouseListParams,
} from "@/lib/api/warehouse";

export const masterDataKeys = {
  products: (params: ProductListParams) =>
    ["master-data", "products", params] as const,
  product: (productId: string) =>
    ["master-data", "product", productId] as const,
  productWarehouses: (params: ProductWarehouseListParams) =>
    ["master-data", "product-warehouses", params] as const,
  uoms: (params: UomListParams) => ["master-data", "uoms", params] as const,
  uom: (uomId: string) => ["master-data", "uom", uomId] as const,
  warehouses: (params: WarehouseListParams) =>
    ["master-data", "warehouses", params] as const,
  warehouse: (warehouseId: string) =>
    ["master-data", "warehouse", warehouseId] as const,
  locations: (params: LocationListParams) =>
    ["master-data", "locations", params] as const,
  location: (locationId: string) =>
    ["master-data", "location", locationId] as const,
};

export function productsQueryOptions(params: ProductListParams) {
  return queryOptions({
    queryKey: masterDataKeys.products(params),
    queryFn: ({ signal }) => listProducts(params, signal),
  });
}

export function productQueryOptions(productId: string) {
  return queryOptions({
    queryKey: masterDataKeys.product(productId),
    queryFn: ({ signal }) => getProductRecord(productId, signal),
    enabled: Boolean(productId),
  });
}

export function productWarehousesQueryOptions(
  params: ProductWarehouseListParams,
) {
  return queryOptions({
    queryKey: masterDataKeys.productWarehouses(params),
    queryFn: ({ signal }) => listProductWarehouses(params, signal),
    enabled: Boolean(params.productId),
  });
}

export function uomsQueryOptions(params: UomListParams) {
  return queryOptions({
    queryKey: masterDataKeys.uoms(params),
    queryFn: ({ signal }) => listUoms(params, signal),
  });
}

export function uomQueryOptions(uomId: string) {
  return queryOptions({
    queryKey: masterDataKeys.uom(uomId),
    queryFn: ({ signal }) => getUomRecord(uomId, signal),
    enabled: Boolean(uomId),
  });
}

export function warehousesQueryOptions(params: WarehouseListParams) {
  return queryOptions({
    queryKey: masterDataKeys.warehouses(params),
    queryFn: ({ signal }) => listWarehouses(params, signal),
  });
}

export function warehouseQueryOptions(warehouseId: string) {
  return queryOptions({
    queryKey: masterDataKeys.warehouse(warehouseId),
    queryFn: ({ signal }) => getWarehouseRecord(warehouseId, signal),
    enabled: Boolean(warehouseId),
  });
}

export function locationsQueryOptions(params: LocationListParams) {
  return queryOptions({
    queryKey: masterDataKeys.locations(params),
    queryFn: ({ signal }) => listLocations(params, signal),
  });
}

export function locationQueryOptions(locationId: string) {
  return queryOptions({
    queryKey: masterDataKeys.location(locationId),
    queryFn: ({ signal }) => getLocationRecord(locationId, signal),
    enabled: Boolean(locationId),
  });
}
