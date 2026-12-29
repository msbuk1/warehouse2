import {
  apiMutation,
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  type ApiResult,
} from "./client";
import type { components, operations } from "./schema";

import { t } from "@/lib/labels";

export interface WarehousePageEnvelope<T> {
  data: T[];
  pagination: {
    page: number;
    page_size: number;
    total: number;
    pages: number;
  };
}

/**
 * Post-build amendments (feature 04): Warehouse gains a nullable `address`;
 * Location gains `location_type` alongside the derived `is_virtual`.
 * Types not in the generated schema are modelled here (stale schema.d.ts).
 */
export type LocationType =
  | "STANDARD"
  | "BULK"
  | "PICKING"
  | "STAGING"
  | "DAMAGED"
  | "QC_HOLD"
  | "IN_TRANSIT";

/** Virtual types are excluded from sellable stock (P2I-40 / DEC-21). */
export const VIRTUAL_LOCATION_TYPES: readonly LocationType[] = [
  "DAMAGED",
  "QC_HOLD",
  "IN_TRANSIT",
];

export function isVirtualLocationType(
  locationType: LocationType | string | null | undefined,
): boolean {
  return locationType != null && VIRTUAL_LOCATION_TYPES.includes(locationType as LocationType);
}

export type WarehouseRecord = components["schemas"]["WarehouseOut"] & {
  address: string | null;
};
export type LocationRecord = components["schemas"]["LocationOut"] & {
  location_type: LocationType;
};
type WarehousePage = WarehousePageEnvelope<WarehouseRecord>;
type LocationPage = WarehousePageEnvelope<LocationRecord>;
export type WarehouseCreateInput =
  components["schemas"]["WarehouseCreateRequest"] & { address?: string | null };
export type WarehouseUpdateInput =
  components["schemas"]["WarehouseUpdateRequest"] & { address?: string | null };
export type LocationCreateInput = Omit<
  components["schemas"]["LocationCreateRequest"],
  "is_virtual"
> & { location_type: LocationType };
export type LocationUpdateInput = Omit<
  components["schemas"]["LocationUpdateRequest"],
  "is_virtual"
> & { location_type?: LocationType };

type WarehouseListQuery = NonNullable<
  operations["list_warehouses_api_v1_warehouses_get"]["parameters"]["query"]
>;
type LocationListQuery = NonNullable<
  operations["list_locations_api_v1_locations_get"]["parameters"]["query"]
>;

const BASE = "/api/v1";

export interface PageParams {
  page?: number;
  pageSize?: number;
  search?: string;
}

export interface WarehouseListParams extends PageParams {
  isActive?: boolean;
}

export interface LocationListParams extends PageParams {
  warehouseId?: string;
  isActive?: boolean;
  sellableOnly?: boolean;
  virtualOnly?: boolean;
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

function warehouseListQuery(params: WarehouseListParams): WarehouseListQuery {
  return {
    page: params.page,
    page_size: params.pageSize,
    search: params.search,
    is_active: params.isActive,
  };
}

function locationListQuery(params: LocationListParams): LocationListQuery {
  return {
    page: params.page,
    page_size: params.pageSize,
    search: params.search,
    warehouse_id: params.warehouseId,
    is_active: params.isActive,
    sellable_only: params.sellableOnly,
    filter: params.virtualOnly ? "is_virtual=true" : undefined,
  };
}

// ---------------------------------------------------------------------------
// Warehouses
// ---------------------------------------------------------------------------

export function listWarehouses(
  params: WarehouseListParams = {},
  signal?: AbortSignal,
): Promise<WarehousePage> {
  return apiRequest<WarehousePage>(
    `${BASE}/warehouses${query(warehouseListQuery(params))}`,
    { signal },
  );
}

export function getWarehouseRecord(
  warehouseId: string,
  signal?: AbortSignal,
): Promise<ApiResult<WarehouseRecord>> {
  return apiRequestWithMeta<WarehouseRecord>(`${BASE}/warehouses/${warehouseId}`, {
    signal,
  });
}

export function createWarehouse(
  input: WarehouseCreateInput,
): Promise<WarehouseRecord> {
  return apiMutation<WarehouseRecord>(`${BASE}/warehouses`, { body: input });
}

export function updateWarehouse(
  warehouseId: string,
  input: WarehouseUpdateInput,
  etag: string,
): Promise<ApiResult<WarehouseRecord>> {
  return apiMutationWithMeta<WarehouseRecord>(
    `${BASE}/warehouses/${warehouseId}`,
    {
      method: "PATCH",
      body: input,
      headers: { "If-Match": etag },
    },
  );
}

export async function deactivateWarehouse(warehouseId: string): Promise<void> {
  const current = await getWarehouseRecord(warehouseId);
  if (!current.etag) {
    throw new Error(t("common.the-warehouse-did-not-return-an-etag", "The warehouse did not return an ETag."));
  }
  await updateWarehouse(warehouseId, { is_active: false }, current.etag);
}

// ---------------------------------------------------------------------------
// Locations
// ---------------------------------------------------------------------------

export function listLocations(
  params: LocationListParams = {},
  signal?: AbortSignal,
): Promise<LocationPage> {
  return apiRequest<LocationPage>(
    `${BASE}/locations${query(locationListQuery(params))}`,
    { signal },
  );
}

export function getLocationRecord(
  locationId: string,
  signal?: AbortSignal,
): Promise<ApiResult<LocationRecord>> {
  return apiRequestWithMeta<LocationRecord>(`${BASE}/locations/${locationId}`, {
    signal,
  });
}

export function createLocation(
  input: LocationCreateInput,
): Promise<LocationRecord> {
  return apiMutation<LocationRecord>(`${BASE}/locations`, { body: input });
}

export function updateLocation(
  locationId: string,
  input: LocationUpdateInput,
  etag: string,
): Promise<ApiResult<LocationRecord>> {
  return apiMutationWithMeta<LocationRecord>(`${BASE}/locations/${locationId}`, {
    method: "PATCH",
    body: input,
    headers: { "If-Match": etag },
  });
}

export async function deactivateLocation(locationId: string): Promise<void> {
  const current = await getLocationRecord(locationId);
  if (!current.etag) {
    throw new Error(t("common.the-location-did-not-return-an-etag", "The location did not return an ETag."));
  }
  await updateLocation(locationId, { is_active: false }, current.etag);
}
