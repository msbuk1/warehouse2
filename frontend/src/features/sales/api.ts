import {
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  type ApiResult,
} from "@/lib/api/client";
// Credit hold moved to the partners client (feature 25 chunk 3); the
// re-export keeps existing sales imports unchanged.
export { setCustomerCreditHold } from "@/features/partners/api";

/**
 * Hand-written client for feature 15 (sales orders). Types mirror
 * `backend/app/domains/sales/orders/schemas.py` exactly: every money
 * and quantity crosses the API boundary as a decimal string, never a
 * float. Writes use `apiMutationWithMeta` (auto Idempotency-Key plus
 * the ETag for optimistic concurrency); PATCH sends the loaded ETag
 * as If-Match. The generated contract (`src/lib/api/schema.d.ts`) was
 * regenerated for this feature alongside this client.
 */

export interface DeliveryAddressFields {
  /**
   * Feature 39: a saved address of the customer. Send either this or the
   * typed fields, not both; null with typed fields is a one-off (CDA-04).
   */
  delivery_address_id?: string | null;
  delivery_address_line1?: string | null;
  delivery_address_line2?: string | null;
  delivery_city?: string | null;
  delivery_county?: string | null;
  delivery_postcode?: string | null;
  delivery_country_code?: string | null;
}

export interface SalesOrderLineRequest {
  id?: string | null;
  product_id: string;
  quantity: string;
  unit_price?: string | null;
  discount_percent?: string | null;
  vat_code_id?: string | null;
  dimensions?:
    | Record<string, string>
    | Array<Record<string, unknown>>
    | null;
  dimension_override_reason?: string | null;
}

export interface SalesOrderChargeRequest {
  charge_definition_id: string;
  override_amount?: string | null;
  override_reason?: string | null;
  is_overridden?: boolean | null;
}

export interface SalesOrderCreateInput extends DeliveryAddressFields {
  initial_status: 10 | 20;
  customer_id?: string | null;
  warehouse_id?: string | null;
  order_date?: string | null;
  required_date?: string | null;
  payment_term_id?: string | null;
  price_list_id?: string | null;
  fulfilment_method_id?: string | null;
  reference?: string | null;
  lines?: SalesOrderLineRequest[];
  charges?: SalesOrderChargeRequest[];
}

export interface SalesOrderUpdateInput extends DeliveryAddressFields {
  customer_id?: string | null;
  warehouse_id?: string | null;
  order_date?: string | null;
  required_date?: string | null;
  payment_term_id?: string | null;
  price_list_id?: string | null;
  fulfilment_method_id?: string | null;
  reference?: string | null;
  lines?: SalesOrderLineRequest[] | null;
  charges?: SalesOrderChargeRequest[] | null;
}

export interface SalesOrderLineOut {
  id: string;
  line_number: number;
  product_id: string;
  product_sku: string;
  product_description: string;
  product_type_code: string;
  uom_id: string;
  uom_code: string;
  stock_uom_id: string;
  stock_uom_code: string;
  sales_uom_conversion: string;
  gross_weight_kg: string;
  unit_volume_m3: string;
  warehouse_id: string | null;
  warehouse_code: string | null;
  quantity: string;
  unit_price: string;
  discount_percent: string;
  price_source: string | null;
  is_price_override: boolean;
  vat_code_id: string | null;
  vat_rate_pct: string | null;
  net_amount: string;
  vat_amount: string;
  gross_amount: string;
  fulfilment_status: string;
  quantity_allocated: string;
  quantity_fulfilled: string;
  quantity_invoiced: string;
  quantity_closed: string;
  closed_by: string | null;
  closed_at: string | null;
  close_reason: string | null;
  dimensions: Record<string, unknown> | Array<Record<string, unknown>> | null;
  source_document_type: string | null;
  source_document_id: string | null;
  source_line_id: string | null;
}

export interface SalesOrderChargeOut {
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
  resolved_account_id: string | null;
  determination_rule_id: string | null;
  override_amount: string | null;
  override_reason: string | null;
  override_by: string | null;
  override_at: string | null;
  is_overridden: boolean;
  effective_amount: string;
  vat_amount: string;
  gross_amount: string;
}

export interface SalesOrderOut {
  id: string;
  document_type: string;
  document_number: string;
  status: number;
  status_label: string;
  version: number;
  currency_code: string;
  customer_id: string | null;
  customer_code: string | null;
  customer_name: string | null;
  customer_address_line1: string | null;
  customer_address_line2: string | null;
  customer_city: string | null;
  customer_county: string | null;
  customer_postcode: string | null;
  customer_country_code: string | null;
  delivery_address_id: string | null;
  delivery_address_name: string | null;
  delivery_address_line1: string | null;
  delivery_address_line2: string | null;
  delivery_city: string | null;
  delivery_county: string | null;
  delivery_postcode: string | null;
  delivery_country_code: string | null;
  warehouse_id: string | null;
  warehouse_code: string | null;
  warehouse_name: string | null;
  fulfilment_method_id?: string;
  fulfilment_method_code?: string;
  fulfilment_method_name?: string;
  fulfilment_allocation_mode?: string;
  fulfilment_ship_complete?: boolean;
  fulfilment_non_stock_invoicing?: string;
  fulfilment_invoice_timing?: string;
  fulfilment_despatch_method_id?: string | null;
  fulfilment_default_warehouse_id?: string | null;
  order_date: string;
  required_date: string | null;
  due_date: string | null;
  payment_term_id: string | null;
  payment_term_code: string | null;
  price_list_id: string | null;
  reference: string | null;
  line_net_total: string;
  line_vat_total: string;
  charge_net_total: string;
  charge_vat_total: string;
  grand_total: string;
  acknowledged_by: string | null;
  acknowledged_at: string | null;
  credit_exposure_at_acknowledgement: string | null;
  credit_override_reason: string | null;
  credit_override_by: string | null;
  credit_override_at: string | null;
  approval_id: string | null;
  cancelled_by: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  closed_by: string | null;
  closed_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  lines: SalesOrderLineOut[];
  charges: SalesOrderChargeOut[];
}

/** Acknowledge response: the order plus the credit/allocation decision. */
export interface SalesOrderAcknowledgeOut extends SalesOrderOut {
  credit_exposure: string;
  credit_limit: string;
  credit_warning: string | null;
  credit_override_used: boolean;
  allocation_requested_lines: number;
  allocation_allocated_lines: number;
  allocation_shortfall_lines: number;
}

export interface SalesOrderListOut {
  id: string;
  document_number: string;
  status: number;
  status_label: string;
  version: number;
  customer_id: string | null;
  customer_code: string | null;
  customer_name: string | null;
  warehouse_id: string | null;
  warehouse_code: string | null;
  warehouse_name: string | null;
  order_date: string;
  required_date: string | null;
  due_date: string | null;
  payment_term_id: string | null;
  price_list_id: string | null;
  reference: string | null;
  line_net_total: string;
  line_vat_total: string;
  charge_net_total: string;
  charge_vat_total: string;
  grand_total: string;
  created_at: string;
  updated_at: string;
}

export interface SalesOrderSummaryOut {
  open_so_count: number;
  open_customer_count: number;
  value_on_order: string;
  overdue_count: number;
}

export interface SalesOrderPageOut {
  data: SalesOrderListOut[];
  pagination: {
    page: number;
    page_size: number;
    total: number;
    pages: number;
  };
  summary: SalesOrderSummaryOut;
}

export interface SalesOrderListParams {
  page?: number;
  pageSize?: number;
  status?: number;
  customerId?: string;
  warehouseId?: string;
  search?: string;
  dateFrom?: string;
  dateTo?: string;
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

export function listSalesOrders(
  params: SalesOrderListParams = {},
  signal?: AbortSignal,
): Promise<SalesOrderPageOut> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    status: params.status,
    customer_id: params.customerId,
    warehouse_id: params.warehouseId,
    search: params.search,
    date_from: params.dateFrom,
    date_to: params.dateTo,
  });
  return apiRequest<SalesOrderPageOut>(`${BASE}/sales-orders${query}`, {
    signal,
  });
}

export function getSalesOrder(
  salesOrderId: string,
  signal?: AbortSignal,
): Promise<ApiResult<SalesOrderOut>> {
  return apiRequestWithMeta<SalesOrderOut>(
    `${BASE}/sales-orders/${salesOrderId}`,
    { signal },
  );
}

export function createSalesOrder(
  input: SalesOrderCreateInput,
): Promise<ApiResult<SalesOrderOut>> {
  return apiMutationWithMeta<SalesOrderOut>(`${BASE}/sales-orders`, {
    method: "POST",
    body: input,
  });
}

export function updateSalesOrder(
  salesOrderId: string,
  input: SalesOrderUpdateInput,
  etag: string,
): Promise<ApiResult<SalesOrderOut>> {
  return apiMutationWithMeta<SalesOrderOut>(
    `${BASE}/sales-orders/${salesOrderId}`,
    { method: "PATCH", body: input, headers: { "If-Match": etag } },
  );
}

/** Copy: POST with no body; the server returns a new draft (201). */
export function copySalesOrder(
  salesOrderId: string,
): Promise<ApiResult<SalesOrderOut>> {
  return apiMutationWithMeta<SalesOrderOut>(
    `${BASE}/sales-orders/${salesOrderId}/copy`,
    { method: "POST", body: {} },
  );
}

/** Copy the customer's current billing address onto the order (CDA-06). */
export function updateSalesOrderBillingAddress(
  salesOrderId: string,
): Promise<ApiResult<SalesOrderOut>> {
  return apiMutationWithMeta<SalesOrderOut>(
    `${BASE}/sales-orders/${salesOrderId}/update-billing-address`,
    { method: "POST", body: {} },
  );
}

export function enterSalesOrder(
  salesOrderId: string,
): Promise<ApiResult<SalesOrderOut>> {
  return apiMutationWithMeta<SalesOrderOut>(
    `${BASE}/sales-orders/${salesOrderId}/enter`,
    { method: "POST", body: {} },
  );
}

export function planSalesOrder(
  salesOrderId: string,
): Promise<ApiResult<SalesOrderOut>> {
  return apiMutationWithMeta<SalesOrderOut>(
    `${BASE}/sales-orders/${salesOrderId}/plan`,
    { method: "POST", body: {} },
  );
}

export function acknowledgeSalesOrder(
  salesOrderId: string,
  creditOverrideReason?: string,
): Promise<ApiResult<SalesOrderAcknowledgeOut>> {
  return apiMutationWithMeta<SalesOrderAcknowledgeOut>(
    `${BASE}/sales-orders/${salesOrderId}/acknowledge`,
    {
      method: "POST",
      body: creditOverrideReason
        ? { credit_override_reason: creditOverrideReason }
        : {},
    },
  );
}

export function cancelSalesOrder(
  salesOrderId: string,
  reason: string,
): Promise<ApiResult<SalesOrderOut>> {
  return apiMutationWithMeta<SalesOrderOut>(
    `${BASE}/sales-orders/${salesOrderId}/cancel`,
    { method: "POST", body: { reason } },
  );
}

export function closeShortSalesOrder(
  salesOrderId: string,
  reason: string,
): Promise<ApiResult<SalesOrderOut>> {
  return apiMutationWithMeta<SalesOrderOut>(
    `${BASE}/sales-orders/${salesOrderId}/close-short`,
    { method: "POST", body: { reason } },
  );
}

