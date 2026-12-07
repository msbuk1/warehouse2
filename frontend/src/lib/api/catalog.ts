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
type ProductCategoryPage = components["schemas"]["Page_ProductCategoryOut_"];
type ProductTypePage = components["schemas"]["Page_ProductTypeOut_"];
type ProductWarehousePage = components["schemas"]["Page_ProductWarehouseOut_"];

export type UomRecord = components["schemas"]["UomOut"];
export type ProductRecord = components["schemas"]["ProductOut"];
export type ProductCategoryRecord = components["schemas"]["ProductCategoryOut"];
export type ProductTypeRecord = components["schemas"]["ProductTypeOut"];
export type ProductWarehouseRecord = components["schemas"]["ProductWarehouseOut"];
export type UomCreateInput = components["schemas"]["UomCreateRequest"];
export type UomUpdateInput = components["schemas"]["UomUpdateRequest"];
export type ProductCreateInput = components["schemas"]["ProductCreateRequest"];
export type ProductUpdateInput = components["schemas"]["ProductUpdateRequest"];
export type ProductCategoryCreateInput =
  components["schemas"]["ProductCategoryCreateRequest"];
export type ProductCategoryUpdateInput =
  components["schemas"]["ProductCategoryUpdateRequest"];
export type ProductTypeCreateInput =
  components["schemas"]["ProductTypeCreateRequest"];
export type ProductTypeUpdateInput =
  components["schemas"]["ProductTypeUpdateRequest"];
export type ProductWarehouseCreateInput =
  components["schemas"]["ProductWarehouseCreateRequest"];

type ProductListQuery = NonNullable<
  operations["list_products_api_v1_products_get"]["parameters"]["query"]
>;
type UomListQuery = NonNullable<
  operations["list_uoms_api_v1_uoms_get"]["parameters"]["query"]
>;
type ProductCategoryListQuery = NonNullable<
  operations["list_product_categories_api_v1_product_categories_get"]["parameters"]["query"]
>;
type ProductTypeListQuery = NonNullable<
  operations["list_product_types_api_v1_product_types_get"]["parameters"]["query"]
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
  categoryId?: string;
  typeId?: string;
}

export interface UomListParams extends PageParams {
  isActive?: boolean;
}

export interface ProductCategoryListParams extends PageParams {
  isActive?: boolean;
}

export interface ProductTypeListParams extends PageParams {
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
    category_id: params.categoryId,
    type_id: params.typeId,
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

function productCategoryListQuery(
  params: ProductCategoryListParams,
): ProductCategoryListQuery {
  return {
    page: params.page,
    page_size: params.pageSize,
    search: params.search,
    is_active: params.isActive,
  };
}

function productTypeListQuery(params: ProductTypeListParams): ProductTypeListQuery {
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
// Product categories
// ---------------------------------------------------------------------------

export function listProductCategories(
  params: ProductCategoryListParams = {},
  signal?: AbortSignal,
): Promise<ProductCategoryPage> {
  return apiRequest<ProductCategoryPage>(
    `${BASE}/product-categories${query(productCategoryListQuery(params))}`,
    { signal },
  );
}

export function getProductCategoryRecord(
  categoryId: string,
  signal?: AbortSignal,
): Promise<ApiResult<ProductCategoryRecord>> {
  return apiRequestWithMeta<ProductCategoryRecord>(
    `${BASE}/product-categories/${categoryId}`,
    { signal },
  );
}

export function createProductCategory(
  input: ProductCategoryCreateInput,
): Promise<ProductCategoryRecord> {
  return apiMutation<ProductCategoryRecord>(`${BASE}/product-categories`, {
    body: input,
  });
}

export function updateProductCategory(
  categoryId: string,
  input: ProductCategoryUpdateInput,
  etag: string,
): Promise<ApiResult<ProductCategoryRecord>> {
  return apiMutationWithMeta<ProductCategoryRecord>(
    `${BASE}/product-categories/${categoryId}`,
    { method: "PATCH", body: input, headers: { "If-Match": etag } },
  );
}

export async function deactivateProductCategory(
  categoryId: string,
): Promise<void> {
  const current = await getProductCategoryRecord(categoryId);
  if (!current.etag) {
    throw new Error("The product category did not return an ETag.");
  }
  await updateProductCategory(categoryId, { is_active: false }, current.etag);
}

// ---------------------------------------------------------------------------
// Product types
// ---------------------------------------------------------------------------

export function listProductTypes(
  params: ProductTypeListParams = {},
  signal?: AbortSignal,
): Promise<ProductTypePage> {
  return apiRequest<ProductTypePage>(
    `${BASE}/product-types${query(productTypeListQuery(params))}`,
    { signal },
  );
}

export function getProductTypeRecord(
  typeId: string,
  signal?: AbortSignal,
): Promise<ApiResult<ProductTypeRecord>> {
  return apiRequestWithMeta<ProductTypeRecord>(
    `${BASE}/product-types/${typeId}`,
    { signal },
  );
}

export function createProductType(
  input: ProductTypeCreateInput,
): Promise<ProductTypeRecord> {
  return apiMutation<ProductTypeRecord>(`${BASE}/product-types`, {
    body: input,
  });
}

export function updateProductType(
  typeId: string,
  input: ProductTypeUpdateInput,
  etag: string,
): Promise<ApiResult<ProductTypeRecord>> {
  return apiMutationWithMeta<ProductTypeRecord>(`${BASE}/product-types/${typeId}`, {
    method: "PATCH",
    body: input,
    headers: { "If-Match": etag },
  });
}

export async function deactivateProductType(typeId: string): Promise<void> {
  const current = await getProductTypeRecord(typeId);
  if (!current.etag) {
    throw new Error("The product type did not return an ETag.");
  }
  await updateProductType(typeId, { is_active: false }, current.etag);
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
