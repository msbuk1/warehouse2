import {
  apiMutation,
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  type ApiResult,
} from "./client";
import type { components, operations } from "./schema";

type UomPage = components["schemas"]["Page_UomOut_"];
type ProductPage = components["schemas"]["Page_ProductOut_"];
type ProductWarehousePage = components["schemas"]["Page_ProductWarehouseOut_"];

export type UomRecord = components["schemas"]["UomOut"];
export type ProductRecord = components["schemas"]["ProductOut"];
export type ProductWarehouseRecord = components["schemas"]["ProductWarehouseOut"];
export type UomCreateInput = components["schemas"]["UomCreateRequest"];
export type UomUpdateInput = components["schemas"]["UomUpdateRequest"];
export type ProductCreateInput = components["schemas"]["ProductCreateRequest"];
export type ProductUpdateInput = components["schemas"]["ProductUpdateRequest"];
export type ProductWarehouseCreateInput =
  components["schemas"]["ProductWarehouseCreateRequest"];

type ProductListQuery = NonNullable<
  operations["list_products_api_v1_products_get"]["parameters"]["query"]
>;
type UomListQuery = NonNullable<
  operations["list_uoms_api_v1_uoms_get"]["parameters"]["query"]
>;
type ProductWarehouseListQuery = NonNullable<
  operations["list_product_warehouses_api_v1_product_warehouses_get"]["parameters"]["query"]
>;

const BASE = "/api/v1";

export interface PageParams {
  page?: number;
  pageSize?: number;
  search?: string;
}

export interface ProductListParams extends PageParams {
  isActive?: boolean;
  category?: string;
}

export interface UomListParams extends PageParams {
  isActive?: boolean;
}

export interface ProductWarehouseListParams {
  productId: string;
  warehouseId?: string;
  page?: number;
  pageSize?: number;
}

function query(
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

function productListQuery(params: ProductListParams): ProductListQuery {
  return {
    page: params.page,
    page_size: params.pageSize,
    search: params.search,
    is_active: params.isActive,
    category: params.category,
  };
}

function uomListQuery(params: UomListParams): UomListQuery {
  return {
    page: params.page,
    page_size: params.pageSize,
    search: params.search,
    is_active: params.isActive,
  };
}

function productWarehouseListQuery(
  params: ProductWarehouseListParams,
): ProductWarehouseListQuery {
  return {
    product_id: params.productId,
    warehouse_id: params.warehouseId,
    page: params.page,
    page_size: params.pageSize,
  };
}

// ---------------------------------------------------------------------------
// Units of measure
// ---------------------------------------------------------------------------

export function listUoms(
  params: UomListParams = {},
  signal?: AbortSignal,
): Promise<UomPage> {
  return apiRequest<UomPage>(
    `${BASE}/uoms${query(uomListQuery(params))}`,
    { signal },
  );
}

export function getUomRecord(
  uomId: string,
  signal?: AbortSignal,
): Promise<ApiResult<UomRecord>> {
  return apiRequestWithMeta<UomRecord>(`${BASE}/uoms/${uomId}`, { signal });
}

export function createUom(input: UomCreateInput): Promise<UomRecord> {
  return apiMutation<UomRecord>(`${BASE}/uoms`, { body: input });
}

export function updateUom(
  uomId: string,
  input: UomUpdateInput,
  etag: string,
): Promise<ApiResult<UomRecord>> {
  return apiMutationWithMeta<UomRecord>(`${BASE}/uoms/${uomId}`, {
    method: "PATCH",
    body: input,
    headers: { "If-Match": etag },
  });
}

export async function deactivateUom(uomId: string): Promise<void> {
  const current = await getUomRecord(uomId);
  if (!current.etag) {
    throw new Error("The unit of measure did not return an ETag.");
  }
  await updateUom(uomId, { is_active: false }, current.etag);
}

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

export function listProducts(
  params: ProductListParams = {},
  signal?: AbortSignal,
): Promise<ProductPage> {
  return apiRequest<ProductPage>(
    `${BASE}/products${query(productListQuery(params))}`,
    { signal },
  );
}

export function getProductRecord(
  productId: string,
  signal?: AbortSignal,
): Promise<ApiResult<ProductRecord>> {
  return apiRequestWithMeta<ProductRecord>(`${BASE}/products/${productId}`, {
    signal,
  });
}

export function createProduct(input: ProductCreateInput): Promise<ProductRecord> {
  return apiMutation<ProductRecord>(`${BASE}/products`, { body: input });
}

export function updateProduct(
  productId: string,
  input: ProductUpdateInput,
  etag: string,
): Promise<ApiResult<ProductRecord>> {
  return apiMutationWithMeta<ProductRecord>(`${BASE}/products/${productId}`, {
    method: "PATCH",
    body: input,
    headers: { "If-Match": etag },
  });
}

export async function deactivateProduct(productId: string): Promise<void> {
  const current = await getProductRecord(productId);
  if (!current.etag) {
    throw new Error("The product did not return an ETag.");
  }
  await updateProduct(productId, { is_active: false }, current.etag);
}

// ---------------------------------------------------------------------------
// Product/warehouse links
// ---------------------------------------------------------------------------

export function listProductWarehouses(
  params: ProductWarehouseListParams,
  signal?: AbortSignal,
): Promise<ProductWarehousePage> {
  return apiRequest<ProductWarehousePage>(
    `${BASE}/product-warehouses${query(productWarehouseListQuery(params))}`,
    { signal },
  );
}

export function createProductWarehouse(
  input: ProductWarehouseCreateInput,
): Promise<ProductWarehouseRecord> {
  return apiMutation<ProductWarehouseRecord>(`${BASE}/product-warehouses`, {
    body: input,
  });
}
