import { queryOptions } from "@tanstack/react-query";

import {
  getProductCategoryRecord,
  getProductRecord,
  getProductTypeRecord,
  getUomRecord,
  listItemSuppliers,
  listProductBarcodes,
  listProductCategories,
  listProductTypes,
  listProductWarehouses,
  listProducts,
  listUoms,
  type ProductCategoryListParams,
  type ProductListParams,
  type ProductTypeListParams,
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
  productCategories: (params: ProductCategoryListParams) =>
    ["master-data", "product-categories", params] as const,
  productCategory: (categoryId: string) =>
    ["master-data", "product-category", categoryId] as const,
  productTypes: (params: ProductTypeListParams) =>
    ["master-data", "product-types", params] as const,
  productType: (typeId: string) =>
    ["master-data", "product-type", typeId] as const,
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
  productBarcodes: (productId: string) =>
    ["master-data", "product-barcodes", productId] as const,
  itemSuppliers: (productId: string) =>
    ["master-data", "item-suppliers", productId] as const,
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

export function productCategoriesQueryOptions(
  params: ProductCategoryListParams = {},
) {
  return queryOptions({
    queryKey: masterDataKeys.productCategories(params),
    queryFn: ({ signal }) => listProductCategories(params, signal),
  });
}

export function productCategoryQueryOptions(categoryId: string) {
  return queryOptions({
    queryKey: masterDataKeys.productCategory(categoryId),
    queryFn: ({ signal }) => getProductCategoryRecord(categoryId, signal),
    enabled: Boolean(categoryId),
  });
}

export function productTypesQueryOptions(params: ProductTypeListParams = {}) {
  return queryOptions({
    queryKey: masterDataKeys.productTypes(params),
    queryFn: ({ signal }) => listProductTypes(params, signal),
  });
}

export function productTypeQueryOptions(typeId: string) {
  return queryOptions({
    queryKey: masterDataKeys.productType(typeId),
    queryFn: ({ signal }) => getProductTypeRecord(typeId, signal),
    enabled: Boolean(typeId),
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

export function productBarcodesQueryOptions(productId: string) {
  return queryOptions({
    queryKey: masterDataKeys.productBarcodes(productId),
    queryFn: ({ signal }) => listProductBarcodes(productId, signal),
    enabled: Boolean(productId),
  });
}

export function itemSuppliersQueryOptions(productId: string) {
  return queryOptions({
    queryKey: masterDataKeys.itemSuppliers(productId),
    queryFn: ({ signal }) => listItemSuppliers(productId, signal),
    enabled: Boolean(productId),
  });
}

export function locationQueryOptions(locationId: string) {
  return queryOptions({
    queryKey: masterDataKeys.location(locationId),
    queryFn: ({ signal }) => getLocationRecord(locationId, signal),
    enabled: Boolean(locationId),
  });
}
