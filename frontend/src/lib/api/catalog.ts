import {
  apiMutation,
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  type ApiResult,
} from "./client";
import type { components, operations } from "./schema";

import { t } from "@/lib/labels";

type UomPage = components["schemas"]["Page_UomOut_"];
type ProductCategoryPage = components["schemas"]["Page_ProductCategoryOut_"];
type ProductTypePage = components["schemas"]["Page_ProductTypeOut_"];

/** Page envelope over the extended (amended) record types above. */
export interface CatalogPage<T> {
  data: T[];
  pagination: {
    page: number;
    page_size: number;
    total: number;
    pages: number;
  };
}

export type UomRecord = components["schemas"]["UomOut"];
/**
 * Post-build amendments (feature 04): sales UoM + conversion (decimal
 * string), a nullable VAT code FK (code only, never a rate), an
 * expiry-tracking flag (requires lot tracking) and a derived default
 * supplier. Modelled here because schema.d.ts is stale for these fields.
 * `default_supplier_id` is derived server-side from the default
 * item-supplier row and is never sent on create/update.
 */
export type ProductRecord = components["schemas"]["ProductOut"] & {
  sales_uom_id: string | null;
  sales_uom_conversion: string | null;
  vat_code_id: string | null;
  expiry_tracked: boolean;
  default_supplier_id: string | null;
};
export type ProductCategoryRecord = components["schemas"]["ProductCategoryOut"];
export type ProductTypeRecord = components["schemas"]["ProductTypeOut"];
/** Amendment (feature 04): per-warehouse planning keys gain these fields. */
export type ProductWarehouseRecord = components["schemas"]["ProductWarehouseOut"] & {
  allow_negative_stock: boolean;
  default_location_id: string | null;
  /** Derived server-side from the default location row; null with no default. */
  default_location_code: string | null;
  default_location_name: string | null;
  /** Backend returns the aggregate version (sent as If-Match on update). */
  version?: number;
};
type ProductPage = CatalogPage<ProductRecord>;
type ProductWarehousePage = CatalogPage<ProductWarehouseRecord>;
export type UomCreateInput = components["schemas"]["UomCreateRequest"];
export type UomUpdateInput = components["schemas"]["UomUpdateRequest"];
export type ProductCreateInput = components["schemas"]["ProductCreateRequest"] & {
  sales_uom_id?: string | null;
  sales_uom_conversion?: string | null;
  vat_code_id?: string | null;
  expiry_tracked?: boolean;
};
export type ProductUpdateInput = components["schemas"]["ProductUpdateRequest"] & {
  sales_uom_id?: string | null;
  sales_uom_conversion?: string | null;
  vat_code_id?: string | null;
  expiry_tracked?: boolean;
};

/** Post-build amendment (feature 04): a barcode row for a product. */
export interface ProductBarcodeRecord {
  id: string;
  product_id: string;
  barcode: string;
  uom_id: string | null;
  is_primary: boolean;
}

export interface ProductBarcodeCreateInput {
  barcode: string;
  uom_id?: string | null;
  is_primary?: boolean;
}

/** Post-build amendment (feature 04): a supplier linked to a product. */
export interface ItemSupplierRecord {
  id: string;
  product_id: string;
  supplier_id: string;
  supplier_code?: string | null;
  supplier_name?: string | null;
  supplier_part_number?: string | null;
  lead_time_days: number | null;
  /** Decimal strings end to end — never floats (backend Decimal fields). */
  unit_cost: string | null;
  moq: string | null;
  order_multiple: string | null;
  is_default: boolean;
  is_active: boolean;
  /** Aggregate version, sent back as If-Match on update. */
  version?: number;
}

export interface ItemSupplierCreateInput {
  supplier_id: string;
  supplier_part_number?: string | null;
  lead_time_days?: number | null;
  unit_cost?: string | null;
  moq?: string | null;
  order_multiple?: string | null;
  is_default?: boolean;
}

export interface ItemSupplierUpdateInput {
  supplier_part_number?: string | null;
  lead_time_days?: number | null;
  unit_cost?: string | null;
  moq?: string | null;
  order_multiple?: string | null;
  is_default?: boolean;
}

/** Barcode lookup resolves to this summary (backend BarcodeLookupOut). */
export interface BarcodeLookupRecord {
  barcode_id: string;
  barcode: string;
  barcode_uom_id: string | null;
  is_primary: boolean;
  product_id: string;
  sku: string;
  description: string;
  product_uom_id: string;
}
export type ProductCategoryCreateInput =
  components["schemas"]["ProductCategoryCreateRequest"];
export type ProductCategoryUpdateInput =
  components["schemas"]["ProductCategoryUpdateRequest"];
export type ProductTypeCreateInput =
  components["schemas"]["ProductTypeCreateRequest"];
export type ProductTypeUpdateInput =
  components["schemas"]["ProductTypeUpdateRequest"];
export type ProductWarehouseCreateInput =
  components["schemas"]["ProductWarehouseCreateRequest"] & {
    allow_negative_stock?: boolean;
    default_location_id?: string | null;
  };

/**
 * Hand-written update input for product-warehouse links (amendment):
 * only the two new fields are editable here. Assumed endpoint is the
 * house PATCH /product-warehouses/{id} pattern.
 */
export interface ProductWarehouseUpdateInput {
  allow_negative_stock?: boolean;
  default_location_id?: string | null;
}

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
  /** Natural key: the product category code (ADR 0056). */
  categoryCode?: string;
  /** Natural key: the product type code (ADR 0056). */
  typeCode?: string;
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
    category: params.categoryCode,
    type: params.typeCode,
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
    throw new Error(t("common.the-unit-of-measure-did-not-return", "The unit of measure did not return an ETag."));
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
  code: string,
  signal?: AbortSignal,
): Promise<ApiResult<ProductCategoryRecord>> {
  return apiRequestWithMeta<ProductCategoryRecord>(
    `${BASE}/product-categories/${code}`,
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
  code: string,
  input: ProductCategoryUpdateInput,
  etag: string,
): Promise<ApiResult<ProductCategoryRecord>> {
  return apiMutationWithMeta<ProductCategoryRecord>(
    `${BASE}/product-categories/${code}`,
    { method: "PATCH", body: input, headers: { "If-Match": etag } },
  );
}

export async function deactivateProductCategory(
  code: string,
): Promise<void> {
  const current = await getProductCategoryRecord(code);
  if (!current.etag) {
    throw new Error(t(
      "common.the-product-category-did-not-return-an",
      "The product category did not return an ETag.",
    ));
  }
  await updateProductCategory(code, { is_active: false }, current.etag);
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
  code: string,
  signal?: AbortSignal,
): Promise<ApiResult<ProductTypeRecord>> {
  return apiRequestWithMeta<ProductTypeRecord>(
    `${BASE}/product-types/${code}`,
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
  code: string,
  input: ProductTypeUpdateInput,
  etag: string,
): Promise<ApiResult<ProductTypeRecord>> {
  return apiMutationWithMeta<ProductTypeRecord>(`${BASE}/product-types/${code}`, {
    method: "PATCH",
    body: input,
    headers: { "If-Match": etag },
  });
}

export async function deactivateProductType(code: string): Promise<void> {
  const current = await getProductTypeRecord(code);
  if (!current.etag) {
    throw new Error(t("common.the-product-type-did-not-return-an", "The product type did not return an ETag."));
  }
  await updateProductType(code, { is_active: false }, current.etag);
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
    throw new Error(t("common.the-product-did-not-return-an-etag", "The product did not return an ETag."));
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

/**
 * PATCH /product-warehouses/{id} accepting allow_negative_stock +
 * default_location_id. The backend enforces If-Match against the row
 * version, so callers pass the version from the loaded link row.
 */
export function updateProductWarehouse(
  linkId: string,
  input: ProductWarehouseUpdateInput,
  version?: number,
): Promise<ProductWarehouseRecord> {
  return apiMutation<ProductWarehouseRecord>(
    `${BASE}/product-warehouses/${linkId}`,
    {
      method: "PATCH",
      body: input,
      headers: version !== undefined ? { "If-Match": `"${version}"` } : undefined,
    },
  );
}

// ---------------------------------------------------------------------------
// Product barcodes (amendment) — lists tolerate envelope or plain array
// ---------------------------------------------------------------------------

interface PageEnvelope<T> {
  data: T[];
  pagination: {
    page: number;
    page_size: number;
    total: number;
    pages: number;
  };
}

function normalizePage<T>(payload: PageEnvelope<T> | T[]): PageEnvelope<T> {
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

export function listProductBarcodes(
  productId: string,
  signal?: AbortSignal,
): Promise<PageEnvelope<ProductBarcodeRecord>> {
  return apiRequest<PageEnvelope<ProductBarcodeRecord> | ProductBarcodeRecord[]>(
    `${BASE}/products/${productId}/barcodes`,
    { signal },
  ).then(normalizePage);
}

export function createProductBarcode(
  productId: string,
  input: ProductBarcodeCreateInput,
): Promise<ProductBarcodeRecord> {
  return apiMutation<ProductBarcodeRecord>(
    `${BASE}/products/${productId}/barcodes`,
    { body: input },
  );
}

export function deleteProductBarcode(
  productId: string,
  barcodeId: string,
): Promise<void> {
  return apiMutation<void>(
    `${BASE}/products/${productId}/barcodes/${barcodeId}`,
    { method: "DELETE" },
  );
}

/** Barcode lookup resolves to the product summary (amendment). */
export function getProductByBarcode(
  barcode: string,
  signal?: AbortSignal,
): Promise<BarcodeLookupRecord> {
  return apiRequest<BarcodeLookupRecord>(
    `${BASE}/products/by-barcode${query({ barcode })}`,
    { signal },
  );
}

// ---------------------------------------------------------------------------
// Item suppliers (amendment) — lists tolerate envelope or plain array
// ---------------------------------------------------------------------------

export function listItemSuppliers(
  productId: string,
  signal?: AbortSignal,
): Promise<PageEnvelope<ItemSupplierRecord>> {
  return apiRequest<PageEnvelope<ItemSupplierRecord> | ItemSupplierRecord[]>(
    `${BASE}/products/${productId}/suppliers`,
    { signal },
  ).then(normalizePage);
}

export function createItemSupplier(
  productId: string,
  input: ItemSupplierCreateInput,
): Promise<ItemSupplierRecord> {
  return apiMutation<ItemSupplierRecord>(
    `${BASE}/products/${productId}/suppliers`,
    { body: input },
  );
}

export function updateItemSupplier(
  productId: string,
  linkId: string,
  input: ItemSupplierUpdateInput,
  version?: number,
): Promise<ItemSupplierRecord> {
  return apiMutation<ItemSupplierRecord>(
    `${BASE}/products/${productId}/suppliers/${linkId}`,
    {
      method: "PATCH",
      body: input,
      headers: version !== undefined ? { "If-Match": `"${version}"` } : undefined,
    },
  );
}

export function deactivateItemSupplier(
  productId: string,
  linkId: string,
): Promise<ItemSupplierRecord> {
  return apiMutation<ItemSupplierRecord>(
    `${BASE}/products/${productId}/suppliers/${linkId}/deactivate`,
    { body: {} },
  );
}
