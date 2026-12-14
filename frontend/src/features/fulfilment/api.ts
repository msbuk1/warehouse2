import {
  apiMutation,
  apiRequest,
  apiRequestWithMeta,
  type ApiResult,
} from "@/lib/api/client";

/**
 * Hand-written client for feature 16 (allocation, picking, packing and
 * shipping). Types mirror
 * `backend/app/domains/sales/fulfilment/schemas.py` exactly: every
 * quantity, weight and dimension crosses the API boundary as a decimal
 * string, never a float. Quantities on allocations, picks and shipment
 * lines are stock-UoM quantities. Writes use `apiMutation` /
 * `apiMutationWithMeta` (auto Idempotency-Key), as the write routes
 * require. Allocation is a reservation only — it never writes a stock
 * movement (O2C-18) — so nothing here is presented as a movement.
 */

export interface AllocationOut {
  id: string;
  sales_order_id: string;
  sales_order_line_id: string;
  line_number: number | null;
  product_id: string;
  warehouse_id: string;
  location_id: string;
  location_code: string | null;
  lot_id: string | null;
  lot_number: string | null;
  serial_number: string | null;
  quantity: string;
  state: string;
  line_allocation_state: string | null;
  created_by: string;
  created_at: string;
  released_at: string | null;
  released_by: string | null;
  fulfilled_at: string | null;
  fulfilled_by: string | null;
}

export interface AllocationPageOut {
  data: AllocationOut[];
  pagination: {
    page: number;
    page_size: number;
    total: number;
    pages: number;
  };
}

export interface AllocationLineResultOut {
  line_id: string;
  line_number: number;
  requested_quantity: string;
  allocated_quantity: string;
  shortfall_quantity: string;
}

export interface AllocationRunOut {
  sales_order_id: string;
  version: number | null;
  results: AllocationLineResultOut[];
}

export interface ShipmentLineOut {
  id: string;
  line_number: number;
  sales_order_id: string;
  sales_order_line_id: string;
  sales_order_allocation_id: string;
  product_id: string;
  product_sku: string;
  product_type_code: string;
  quantity_allocated: string;
  quantity_picked: string | null;
  quantity_shipped: string | null;
  short_pick_reason: string | null;
  scanned_barcode: string | null;
  stock_document_line_id: string | null;
}

export interface ShipmentPackageOut {
  id: string;
  package_index: number;
  weight_kg: string;
  length_m: string | null;
  width_m: string | null;
  height_m: string | null;
  dimensions_text: string | null;
}

export interface ShipmentChargeOut {
  id: string;
  line_number: number;
  charge_definition_id: string | null;
  definition_code: string;
  definition_name: string | null;
  side: string;
  basis: string;
  applies_per: string;
  rate: string;
  basis_quantity: string;
  amount: string;
  vat_code_id: string | null;
  vat_rate_pct: string | null;
  account_role: string;
  source_charge_id: string | null;
  source_fulfilment_type: string | null;
  source_fulfilment_id: string | null;
}

export interface ShipmentOut {
  id: string;
  document_type: string;
  document_number: string;
  status: string;
  version: number;
  sales_order_id: string;
  customer_id: string | null;
  customer_name: string | null;
  warehouse_id: string;
  warehouse_code: string | null;
  carrier: string | null;
  tracking_number: string | null;
  dispatch_date: string | null;
  delivery_address_line1: string | null;
  delivery_address_line2: string | null;
  delivery_city: string | null;
  delivery_county: string | null;
  delivery_postcode: string | null;
  delivery_country_code: string | null;
  stock_document_id: string | null;
  journal_entry_id: string | null;
  is_invoiceable: boolean;
  dispatched_at: string | null;
  dispatched_by: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  lines: ShipmentLineOut[];
  packages: ShipmentPackageOut[];
  charges: ShipmentChargeOut[];
}

export interface ShipmentListOut {
  id: string;
  document_type: string;
  document_number: string;
  status: string;
  version: number;
  sales_order_id: string;
  customer_name: string | null;
  warehouse_id: string;
  warehouse_code: string | null;
  carrier: string | null;
  tracking_number: string | null;
  dispatch_date: string | null;
  stock_document_id: string | null;
  journal_entry_id: string | null;
  is_invoiceable: boolean;
  created_at: string;
  updated_at: string;
}

export interface ShipmentPageOut {
  data: ShipmentListOut[];
  pagination: {
    page: number;
    page_size: number;
    total: number;
    pages: number;
  };
}

export interface ShipmentCreateOut {
  data: ShipmentOut[];
}

export interface ShipmentListParams {
  page?: number;
  pageSize?: number;
  salesOrderId?: string;
  warehouseId?: string;
  status?: string;
  search?: string;
}

export interface PickLineInput {
  shipment_line_id: string;
  quantity_picked: string;
  short_pick_reason?: string | null;
  barcode?: string | null;
}

export interface PackageInput {
  weight_kg: string;
  length_m?: string | null;
  width_m?: string | null;
  height_m?: string | null;
  dimensions_text?: string | null;
}

export interface DispatchInput {
  carrier?: string | null;
  tracking_number?: string | null;
  dispatch_date?: string | null;
}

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

export function listAllocations(
  salesOrderId: string,
  signal?: AbortSignal,
): Promise<AllocationPageOut> {
  const query = queryString({ page_size: 100 });
  return apiRequest<AllocationPageOut>(
    `${BASE}/sales-orders/${salesOrderId}/allocations${query}`,
    { signal },
  );
}

export function allocateSalesOrder(
  salesOrderId: string,
): Promise<AllocationRunOut> {
  return apiMutation<AllocationRunOut>(
    `${BASE}/sales-orders/${salesOrderId}/allocate`,
    { method: "POST", body: {} },
  );
}

export function releaseAllocation(
  allocationId: string,
  reason?: string | null,
): Promise<AllocationOut> {
  return apiMutation<AllocationOut>(
    `${BASE}/allocations/${allocationId}/release`,
    {
      method: "POST",
      body: { reason: reason?.trim() ? reason.trim() : null },
    },
  );
}

export function createShipments(input: {
  sales_order_id: string;
  warehouse_id?: string | null;
}): Promise<ShipmentCreateOut> {
  return apiMutation<ShipmentCreateOut>(`${BASE}/shipments`, {
    method: "POST",
    body: {
      sales_order_id: input.sales_order_id,
      warehouse_id: input.warehouse_id ?? null,
    },
  });
}

export function listShipments(
  params: ShipmentListParams = {},
  signal?: AbortSignal,
): Promise<ShipmentPageOut> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    sales_order_id: params.salesOrderId || undefined,
    warehouse_id: params.warehouseId || undefined,
    status: params.status || undefined,
    search: params.search || undefined,
  });
  return apiRequest<ShipmentPageOut>(`${BASE}/shipments${query}`, { signal });
}

export function getShipment(
  shipmentId: string,
  signal?: AbortSignal,
): Promise<ApiResult<ShipmentOut>> {
  return apiRequestWithMeta<ShipmentOut>(`${BASE}/shipments/${shipmentId}`, {
    signal,
  });
}

export function recordPick(
  shipmentId: string,
  lines: PickLineInput[],
): Promise<ShipmentOut> {
  return apiMutation<ShipmentOut>(`${BASE}/shipments/${shipmentId}/pick`, {
    method: "POST",
    body: { lines },
  });
}

export function registerPackages(
  shipmentId: string,
  packages: PackageInput[],
): Promise<ShipmentOut> {
  return apiMutation<ShipmentOut>(`${BASE}/shipments/${shipmentId}/packages`, {
    method: "POST",
    body: { packages },
  });
}

export function dispatchShipment(
  shipmentId: string,
  input: DispatchInput,
): Promise<ShipmentOut> {
  return apiMutation<ShipmentOut>(`${BASE}/shipments/${shipmentId}/dispatch`, {
    method: "POST",
    body: {
      carrier: input.carrier?.trim() ? input.carrier.trim() : null,
      tracking_number: input.tracking_number?.trim()
        ? input.tracking_number.trim()
        : null,
      dispatch_date: input.dispatch_date || null,
    },
  });
}
