import { apiMutation, apiRequest, ApiError } from "@/lib/api/client";
import { t } from "@/lib/labels";

/**
 * Hand-written client for feature 22 (query report writer). Types mirror
 * `backend/app/domains/reporting/querywriter_routes.py`: result cells and
 * bound parameters are decimal strings (never floats). The CSV export
 * create is the one route that requires an Idempotency-Key; it uses
 * `apiMutation` like the feature-21 report exports.
 */

const BASE = "/api/v1";
const QUERY_BASE = `${BASE}/reports/query`;

export type QueryMode = "BUILDER" | "RAW";

export interface QueryColumnOut {
  name: string;
  category: string;
  data_type: string;
  is_key: boolean;
}

export interface QueryViewOut {
  name: string;
  columns: QueryColumnOut[];
}

export interface QueryLimitsOut {
  default_limit: number;
  max_limit: number;
  timeout_ms: number;
}

export interface QuerySchemaOut {
  views: QueryViewOut[];
  limits: QueryLimitsOut;
  configured: boolean;
}

export type BuilderOperator =
  | "eq"
  | "ne"
  | "lt"
  | "lte"
  | "gt"
  | "gte"
  | "contains"
  | "is_null"
  | "is_not_null"
  | "in_list";

export interface BuilderFilter {
  field: string;
  operator: BuilderOperator;
  value?: unknown;
  values?: unknown[] | null;
}

export type AggregateFunction = "sum" | "count" | "avg" | "min" | "max";

export interface BuilderAggregate {
  field: string;
  function: AggregateFunction;
}

export interface BuilderSort {
  key: string;
  direction: "asc" | "desc";
}

export interface BuilderDefinition {
  view: string;
  fields: string[];
  filters: BuilderFilter[];
  group_by: string[];
  aggregates: BuilderAggregate[];
  sort: BuilderSort[];
  limit?: number | null;
}

export interface QueryRunCreate {
  mode: QueryMode;
  sql?: string | null;
  params?: Record<string, unknown>;
  definition?: BuilderDefinition | null;
  saved_query_id?: string | null;
  limit?: number | null;
}

export interface QueryRunOut {
  run_id: string;
  mode: string;
  outcome: string;
  columns: string[];
  rows: Record<string, unknown>[];
  truncated: boolean;
  row_count: number;
  duration_ms: number;
}

export interface SavedQueryOut {
  id: string;
  owner_user_id: string;
  name: string;
  description: string | null;
  mode: QueryMode;
  definition: Record<string, unknown> | null;
  sql_text: string | null;
  shared: boolean;
  created_at: string;
  updated_at: string;
}

export interface SavedQueryCreate {
  name: string;
  description?: string | null;
  mode: QueryMode;
  definition?: BuilderDefinition | Record<string, unknown> | null;
  sql_text?: string | null;
  shared?: boolean;
}

export interface SavedQueryUpdate {
  name?: string;
  description?: string | null;
  definition?: BuilderDefinition | Record<string, unknown> | null;
  sql_text?: string | null;
  shared?: boolean;
}

export interface QueryRunHistoryOut {
  id: string;
  actor_user_id: string;
  saved_query_id: string | null;
  mode: string;
  statement_text: string;
  params: Record<string, unknown>;
  duration_ms: number;
  row_count: number;
  truncated: boolean;
  outcome: string;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
}

export interface QueryExportCreate {
  mode: QueryMode;
  sql?: string | null;
  params?: Record<string, unknown>;
  definition?: BuilderDefinition | null;
}

export interface QueryExportCreatedOut {
  export_id: string;
  job_id: string;
  status: string;
  report_key: string;
  expires_at: string | null;
}

export const OPERATOR_OPTIONS: { value: BuilderOperator; label: string }[] = [
  { value: "eq", label: t("query-writer.equals", "Equals") },
  { value: "ne", label: t("query-writer.does-not-equal", "Does not equal") },
  { value: "lt", label: t("query-writer.less-than", "Less than") },
  { value: "lte", label: t("query-writer.less-than-or-equal", "Less than or equal") },
  { value: "gt", label: t("query-writer.greater-than", "Greater than") },
  { value: "gte", label: t("query-writer.greater-than-or-equal", "Greater than or equal") },
  { value: "contains", label: t("query-writer.contains", "Contains") },
  { value: "in_list", label: t("query-writer.in-list", "In list") },
  { value: "is_null", label: t("query-writer.is-null", "Is null") },
  { value: "is_not_null", label: t("query-writer.is-not-null", "Is not null") },
];

export const AGGREGATE_OPTIONS: { value: AggregateFunction; label: string }[] = [
  { value: "sum", label: t("query-writer.sum", "Sum") },
  { value: "count", label: t("query-writer.count", "Count") },
  { value: "avg", label: t("query-writer.average", "Average") },
  { value: "min", label: t("query-writer.min", "Min") },
  { value: "max", label: t("query-writer.max", "Max") },
];

export interface ViewCube {
  title: string;
  grain: string;
  description: string;
}

/**
 * Friendly catalogue for the approved reporting views (docs/reporting-views.md).
 * The SQL names stay unchanged so saved SQL, grants and docs remain stable;
 * the UI presents them as pre-joined reporting cubes.
 */
export const VIEW_CUBES: Record<string, ViewCube> = {
  reporting_journal_lines: {
    title: t("query-writer.journal-lines", "Journal lines"),
    grain: t("query-writer.one-row-per-journal-line", "One row per journal line"),
    description:
      t(
        "query-writer.posted-journal-entry-line-account-and-dimension",
        "Posted journal entry, line, account and dimension maps already joined.",
      ),
  },
  reporting_account_daily_balances: {
    title: t("query-writer.account-daily-balances", "Account daily balances"),
    grain: t("query-writer.account-accounting-date", "Account × accounting date"),
    description: t(
      "query-writer.posted-debit-and-credit-totals-per-account",
      "Posted debit and credit totals per account per day.",
    ),
  },
  reporting_sales_invoice_lines: {
    title: t("query-writer.sales-invoice-lines", "Sales invoice lines"),
    grain: t("query-writer.invoice-line-charge-row", "Invoice line ∪ charge row"),
    description:
      t(
        "query-writer.invoice-header-customer-product-vat-and-accounts",
        "Invoice header, customer, product, VAT and accounts already joined.",
      ),
  },
  reporting_purchase_invoice_lines: {
    title: t("query-writer.purchase-invoice-lines", "Purchase invoice lines"),
    grain: t("query-writer.invoice-line-charge-row", "Invoice line ∪ charge row"),
    description:
      t(
        "query-writer.invoice-header-supplier-purchase-order-warehouse-product",
        "Invoice header, supplier, purchase order, warehouse, product, VAT and accounts already joined.",
      ),
  },
  reporting_sales_order_lines: {
    title: t("query-writer.sales-order-lines", "Sales order lines"),
    grain: t("query-writer.order-line-charge-row", "Order line ∪ charge row"),
    description:
      t(
        "query-writer.order-header-customer-warehouse-product-vat-fulfilment",
        "Order header, customer, warehouse, product, VAT, fulfilment quantities and charges already joined.",
      ),
  },
  reporting_purchase_order_lines: {
    title: t("query-writer.purchase-order-lines", "Purchase order lines"),
    grain: t("query-writer.order-line-charge-row", "Order line ∪ charge row"),
    description:
      t(
        "query-writer.order-header-supplier-warehouse-product-vat-receipt",
        "Order header, supplier, warehouse, product, VAT, receipt/invoice progress and charges already joined.",
      ),
  },
  reporting_goods_receipt_lines: {
    title: t("query-writer.goods-receipt-lines", "Goods receipt lines"),
    grain: t("query-writer.receipt-line-charge-row", "Receipt line ∪ charge row"),
    description:
      t(
        "query-writer.receipt-header-purchase-order-supplier-warehouse-product",
        "Receipt header, purchase order, supplier, warehouse, product, location, lot and charges already joined.",
      ),
  },
  reporting_shipment_lines: {
    title: t("query-writer.shipment-lines", "Shipment lines"),
    grain: t("query-writer.shipment-line-charge-row", "Shipment line ∪ charge row"),
    description:
      t(
        "query-writer.shipment-header-sales-order-customer-warehouse-product",
        "Shipment header, sales order, customer, warehouse, product, picked/shipped quantities and COGS already joined.",
      ),
  },
  reporting_allocations: {
    title: t("query-writer.settlement-allocations", "Settlement allocations"),
    grain: t("query-writer.one-row-per-settlement-event", "One row per settlement event"),
    description:
      t(
        "query-writer.payment-credit-note-and-write-off-settlements",
        "Payment, credit note and write-off settlements joined to invoice header and party/control account.",
      ),
  },
  reporting_stock_balances: {
    title: t("query-writer.stock-balances", "Stock balances"),
    grain: t("query-writer.product-current-location", "Product × current location"),
    description:
      t(
        "query-writer.product-category-location-and-warehouse-labels-already",
        "Product, category, location and warehouse labels already joined; on-hand and allocated.",
      ),
  },
  reporting_stock_movements: {
    title: t("query-writer.stock-movements", "Stock movements"),
    grain: t("query-writer.one-row-per-stock-log-entry", "One row per stock-log entry"),
    description:
      t(
        "query-writer.movement-joined-to-stock-document-product-location",
        "Movement joined to stock document, product, location, warehouse and lot.",
      ),
  },
  reporting_customers: {
    title: t("query-writer.customers", "Customers"),
    grain: t("query-writer.one-row-per-customer", "One row per customer"),
    description:
      t(
        "query-writer.group-payment-terms-credit-vat-and-area",
        "Group, payment terms, credit, VAT and area. No contact details.",
      ),
  },
  reporting_suppliers: {
    title: t("common.suppliers", "Suppliers"),
    grain: t("query-writer.one-row-per-supplier", "One row per supplier"),
    description:
      t(
        "query-writer.payment-terms-lead-time-vat-and-area",
        "Payment terms, lead time, VAT and area. No contact details.",
      ),
  },
  reporting_products: {
    title: t("common.products", "Products"),
    grain: t("query-writer.one-row-per-product", "One row per product"),
    description:
      t(
        "query-writer.category-type-units-price-cost-vat-weights",
        "Category, type, units, price, cost, VAT, weights and tracking settings.",
      ),
  },
};

export function viewCubeFor(viewName: string): ViewCube {
  return (
    VIEW_CUBES[viewName] ?? {
      title: viewName,
      grain: t("query-writer.approved-reporting-cube", "Approved reporting cube"),
      description: t(
        "query-writer.pre-joined-reporting-cube-approved-for-ad",
        "Pre-joined reporting cube approved for ad-hoc queries.",
      ),
    }
  );
}

export function getQuerySchema(signal?: AbortSignal): Promise<QuerySchemaOut> {
  return apiRequest<QuerySchemaOut>(`${QUERY_BASE}/schema`, { signal });
}

export function runQuery(input: QueryRunCreate): Promise<QueryRunOut> {
  return apiRequest<QueryRunOut>(`${QUERY_BASE}/run`, {
    method: "POST",
    body: input,
  });
}

export function listSavedQueries(
  signal?: AbortSignal,
): Promise<SavedQueryOut[]> {
  return apiRequest<SavedQueryOut[]>(`${QUERY_BASE}/saved`, { signal });
}

export function createSavedQuery(
  input: SavedQueryCreate,
): Promise<SavedQueryOut> {
  return apiRequest<SavedQueryOut>(`${QUERY_BASE}/saved`, {
    method: "POST",
    body: input,
  });
}

export function updateSavedQuery(
  savedId: string,
  input: SavedQueryUpdate,
): Promise<SavedQueryOut> {
  return apiRequest<SavedQueryOut>(`${QUERY_BASE}/saved/${savedId}`, {
    method: "PATCH",
    body: input,
  });
}

export function deleteSavedQuery(savedId: string): Promise<void> {
  return apiRequest<void>(`${QUERY_BASE}/saved/${savedId}`, {
    method: "DELETE",
  });
}

export function shareSavedQuery(
  savedId: string,
  shared: boolean,
): Promise<SavedQueryOut> {
  return apiRequest<SavedQueryOut>(`${QUERY_BASE}/saved/${savedId}/share`, {
    method: "POST",
    body: { shared },
  });
}

export function listQueryRuns(
  signal?: AbortSignal,
): Promise<QueryRunHistoryOut[]> {
  return apiRequest<QueryRunHistoryOut[]>(`${QUERY_BASE}/runs`, { signal });
}

export function createQueryExport(
  input: QueryExportCreate,
): Promise<QueryExportCreatedOut> {
  return apiMutation<QueryExportCreatedOut>(`${QUERY_BASE}/export`, {
    method: "POST",
    body: input,
  });
}

/**
 * Extract distinct `:name` placeholders in order, ignoring `::` casts,
 * quoted literals/identifiers and comments. Mirrors the backend scanner's
 * placeholder rules closely enough for the parameter panel (the backend
 * remains the authority on validation).
 */
export function extractPlaceholders(sql: string): string[] {
  const names: string[] = [];
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (sql.startsWith("--", i)) {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end + 1;
      continue;
    }
    if (sql.startsWith("/*", i)) {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? sql.length : end + 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === quote) {
          if (sql[j + 1] === quote) {
            j += 2;
            continue;
          }
          break;
        }
        j += 1;
      }
      i = j + 1;
      continue;
    }
    if (ch === ":" && sql[i + 1] !== ":") {
      const match = /^:([A-Za-z_][A-Za-z0-9_]*)/.exec(sql.slice(i));
      if (match) {
        const name = match[1];
        if (!names.includes(name)) {
          names.push(name);
        }
        i += match[0].length;
        continue;
      }
    }
    i += 1;
  }
  return names;
}

/** Plain error text, appending the server's machine error code when present. */
export function queryErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    const code =
      error.details && typeof error.details.error_code === "string"
        ? error.details.error_code
        : null;
    return code ? `${error.message} [${code}]` : error.message;
  }
  return fallback;
}
