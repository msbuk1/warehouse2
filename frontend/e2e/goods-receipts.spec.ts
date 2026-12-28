import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";
import { overlappingCells } from "./column-overlap";

const SUPPLIER_ID = "00000000-0000-0000-0000-000000000101";
const WAREHOUSE_ID = "00000000-0000-0000-0000-000000005001";
const UOM_EA_ID = "00000000-0000-0000-0000-000000000801";

const LOT_PRODUCT_ID = "00000000-0000-0000-0000-000000000301";
const PLAIN_PRODUCT_ID = "00000000-0000-0000-0000-000000000302";
const SERVICE_PRODUCT_ID = "00000000-0000-0000-0000-000000000303";

const LOCATION_A1_ID = "00000000-0000-0000-0000-000000006001";
const LOCATION_A2_ID = "00000000-0000-0000-0000-000000006002";

const PO_A_ID = "00000000-0000-0000-0000-000000001001";
const PO_B_ID = "00000000-0000-0000-0000-000000001002";
const PO_C_ID = "00000000-0000-0000-0000-000000001003";
const PO_A_LOT_LINE_ID = "00000000-0000-0000-0000-000000002001";
const PO_A_PLAIN_LINE_ID = "00000000-0000-0000-0000-000000002002";
const PO_A_SERVICE_LINE_ID = "00000000-0000-0000-0000-000000002003";
const PO_B_LOT_LINE_ID = "00000000-0000-0000-0000-000000002011";
const PO_C_LOT_LINE_ID = "00000000-0000-0000-0000-000000002021";

const GRN_B_ID = "00000000-0000-0000-0000-000000004001";

const FULL_PERMISSIONS = [
  "dashboard:view",
  "purchasing:order:view",
  "purchasing:order:create",
  "purchasing:order:edit",
  "purchasing:order:confirm",
  "purchasing:order:cancel",
  "purchasing:order:close",
  "purchasing:receipt:view",
  "purchasing:receipt:create",
  "purchasing:receipt:reverse",
  "accounting:settings:view",
  "accounting:vat:view",
];

const BASE_USER = {
  id: "00000000-0000-0000-0000-000000000001",
  login: "MSBUK1",
  displayName: "MSBUK1",
  role: "ADMINISTRATOR",
  roles: ["ADMINISTRATOR"],
  explicitPermissions: [] as string[],
  locationScope: null,
  theme: "standard" as const,
  themeMode: "dark" as const,
  density: "comfy" as const,
  breakGlass: [] as never[],
  reauthenticatedUntil: null,
};

function authUser(permissions: string[]): AuthUser {
  return { ...BASE_USER, permissions };
}

function wireUser(user: AuthUser) {
  return {
    id: user.id,
    login: user.login,
    display_name: user.displayName,
    role: user.role,
    roles: user.roles,
    permissions: user.permissions,
    explicit_permissions: user.explicitPermissions,
    location_scope: user.locationScope,
    theme: user.theme,
    theme_mode: user.themeMode,
    break_glass: [],
    reauthenticated_until: null,
  };
}

async function mockSession(page: Page, permissions: string[]) {
  const body = JSON.stringify({
    status: "authenticated",
    user: wireUser(authUser(permissions)),
  });
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body }),
  );
  await page.route("**/api/v1/auth/preferences", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body }),
  );
  await page.route("**/api/v1/auth/sign-out", (route) =>
    route.fulfill({ status: 204, body: "" }),
  );
  await page.route("**/api/v1/health", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ status: "ok" }),
    }),
  );
}

function pagePayload<T>(data: T[]) {
  return JSON.stringify({
    data,
    pagination: { page: 1, page_size: 20, total: data.length, pages: 1 },
  });
}

function json(route: Route, body: unknown, status = 200, etag?: string) {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: etag ? { ETag: etag } : undefined,
    body: JSON.stringify(body),
  });
}

function errorBody(message: string, code = "unprocessable") {
  return { error: { code, message, details: null, request_id: "test-req" } };
}

// ---------------------------------------------------------------------------
// Master rows
// ---------------------------------------------------------------------------

const SUPPLIER = {
  id: SUPPLIER_ID,
  code: "NW-001",
  name: "Northwind Components",
  is_active: true,
  payment_term_id: null,
  vat_registration_number: "GB100200300",
  tax_status: null,
  vat_code_id: null,
  currency: "GBP",
  email: "orders@northwind.example",
  phone: "0113 496 0000",
  lead_time_days: 7,
  has_bank_details: false,
  account_number_masked: null,
  address_line1: "Unit 4, Canal Works",
  address_line2: null,
  city: "Leeds",
  county: null,
  postcode: "LS1 1AA",
  country_code: "GB",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const WAREHOUSE = {
  id: WAREHOUSE_ID,
  code: "MAIN",
  name: "Main Warehouse",
  address: null,
  is_active: true,
  version: 1,
  created_by: "MSBUK1",
  updated_by: "MSBUK1",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

function productRow(opts: {
  id: string;
  sku: string;
  description: string;
  typeCode: string;
  typeName: string;
  lot: boolean;
  serial: boolean;
  expiry: boolean;
}) {
  return {
    id: opts.id,
    sku: opts.sku,
    description: opts.description,
    category_id: "00000000-0000-0000-0000-000000000601",
    category_code: "GEN",
    category_name: "General",
    type_id: "00000000-0000-0000-0000-000000000701",
    type_code: opts.typeCode,
    type_name: opts.typeName,
    uom_id: UOM_EA_ID,
    retail_price: "12.00",
    wac: "10.0000",
    lead_time_days: 7,
    net_weight_kg: "0.100",
    gross_weight_kg: "0.120",
    unit_volume_m3: "0.001",
    lot_tracked: opts.lot,
    lot_policy: null,
    serial_tracked: opts.serial,
    sales_uom_id: null,
    sales_uom_conversion: null,
    vat_code_id: null,
    expiry_tracked: opts.expiry,
    default_supplier_id: SUPPLIER_ID,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

const PRODUCTS = [
  productRow({ id: LOT_PRODUCT_ID, sku: "LOT-001", description: "Sealant Kit", typeCode: "FIN", typeName: "Finished", lot: true, serial: false, expiry: true }),
  productRow({ id: PLAIN_PRODUCT_ID, sku: "PLN-002", description: "Steel Bracket", typeCode: "FIN", typeName: "Finished", lot: false, serial: false, expiry: false }),
  productRow({ id: SERVICE_PRODUCT_ID, sku: "SVC-003", description: "Installation Service", typeCode: "SERVICE", typeName: "Service", lot: false, serial: false, expiry: false }),
];

const LOCATIONS = [
  {
    id: LOCATION_A1_ID,
    code: "A-01",
    name: "Receiving Bay",
    warehouse_id: WAREHOUSE_ID,
    location_type: "STANDARD",
    is_virtual: false,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: LOCATION_A2_ID,
    code: "A-02",
    name: "Bulk Store",
    warehouse_id: WAREHOUSE_ID,
    location_type: "STANDARD",
    is_virtual: false,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const PRODUCT_WAREHOUSES = [
  { product_id: LOT_PRODUCT_ID, default_location_id: LOCATION_A1_ID, default_location_code: "A-01", default_location_name: "Receiving Bay" },
  { product_id: PLAIN_PRODUCT_ID, default_location_id: LOCATION_A2_ID, default_location_code: "A-02", default_location_name: "Bulk Store" },
];

async function mockShared(page: Page) {
  const routes: Array<[string, (route: Route) => Promise<void>]> = [
    ["**/api/v1/suppliers**", async (route) => json(route, JSON.parse(pagePayload([SUPPLIER])))],
    ["**/api/v1/warehouses**", async (route) => json(route, JSON.parse(pagePayload([WAREHOUSE])))],
    ["**/api/v1/locations**", async (route) => json(route, JSON.parse(pagePayload(LOCATIONS)))],
    ["**/api/v1/products**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/v1/products") {
        return json(route, JSON.parse(pagePayload(PRODUCTS)));
      }
      return json(route, JSON.parse(pagePayload([])));
    }],
    ["**/api/v1/product-warehouses**", async (route) => {
      const url = new URL(route.request().url());
      const productId = url.searchParams.get("product_id");
      const rows = PRODUCT_WAREHOUSES.filter((row) => row.product_id === productId).map((row) => ({
        ...row,
        id: `00000000-0000-0000-0000-000000007${row.product_id.slice(-1)}01`,
        warehouse_id: WAREHOUSE_ID,
        allow_negative_stock: false,
        is_active: true,
        version: 1,
      }));
      return json(route, JSON.parse(pagePayload(rows)));
    }],
    ["**/api/v1/uoms**", async (route) =>
      json(route, JSON.parse(pagePayload([
        { id: UOM_EA_ID, code: "EA", description: "Each", precision: 0, base_uom_id: null, conversion_factor: null, is_active: true, version: 1, created_by: "MSBUK1", updated_by: "MSBUK1", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" },
      ])))],
    ["**/api/v1/payment-terms**", async (route) => json(route, JSON.parse(pagePayload([])))],
    ["**/api/v1/vat-codes**", async (route) => json(route, JSON.parse(pagePayload([])))],
    ["**/api/v1/charge-definitions**", async (route) => json(route, JSON.parse(pagePayload([])))],
    ["**/api/v1/dimensions**", async (route) => json(route, JSON.parse(pagePayload([])))],
    ["**/api/v1/dimension-defaults**", async (route) =>
      json(route, { owner_type: "product", owner_id: null, defaults: [] })],
    ["**/api/v1/documents/templates/active**", async (route) => json(route, [])],
    ["**/api/v1/records/**", async (route) => json(route, JSON.parse(pagePayload([])))],
    ["**/api/v1/accounting-settings**", async (route) =>
      json(route, {
        fiscal_year_start_month: 1,
        ap_cutoff_days: 5,
        grni_account_id: null,
        vat_clearing_account_id: null,
        year_end_clearing_account_id: null,
        payment_run_sun: null,
        originating_sort_code: null,
        originating_account_number: null,
        over_receipt_tolerance_percent: "5.0000",
        over_receipt_tolerance_quantity: "1.0000",
      })],
  ];
  for (const [pattern, handler] of routes) {
    await page.route(pattern, handler);
  }
}

// ---------------------------------------------------------------------------
// Stateful PO + GRN mock
// ---------------------------------------------------------------------------

type MockRecord = Record<string, unknown>;

const PO_STATUS_LABELS: Record<number, string> = {
  10: "Planned",
  20: "Entered",
  30: "Confirmed",
  40: "Partially Received",
  50: "Received",
  90: "Closed",
  99: "Cancelled",
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function money(value: number): string {
  return round2(value).toFixed(2);
}

function poLine(opts: {
  id: string;
  lineNumber: number;
  productId: string;
  sku: string;
  description: string;
  typeCode: string;
  quantity: number;
  cost: number;
  received?: number;
  closed?: number;
}): MockRecord {
  const net = round2(opts.quantity * opts.cost);
  return {
    id: opts.id,
    line_number: opts.lineNumber,
    product_id: opts.productId,
    product_sku: opts.sku,
    product_description: opts.description,
    product_type_code: opts.typeCode,
    uom_id: UOM_EA_ID,
    uom_code: "EA",
    gross_weight_kg: "0.120",
    unit_volume_m3: "0.001",
    quantity: opts.quantity.toFixed(4),
    unit_cost: opts.cost.toFixed(4),
    discount_percent: "0.0000",
    expected_date: "2026-12-20",
    vat_code_id: null,
    vat_rate_pct: "20.0000",
    net_amount: money(net),
    vat_amount: money(net * 0.2),
    gross_amount: money(net * 1.2),
    quantity_received: (opts.received ?? 0).toFixed(4),
    quantity_closed: (opts.closed ?? 0).toFixed(4),
    closed_by: (opts.closed ?? 0) > 0 ? "MSBUK1" : null,
    closed_at: (opts.closed ?? 0) > 0 ? "2026-12-10T09:00:00Z" : null,
    close_reason: (opts.closed ?? 0) > 0 ? "Supplier short" : null,
    dimensions: [],
    source_document_type: null,
    source_document_id: null,
    source_line_id: null,
  };
}

function refreshPoDerived(order: MockRecord) {
  const lines = order.lines as MockRecord[];
  const received = lines.reduce((acc, line) => acc + Number(line.quantity_received), 0);
  const effective = lines.reduce(
    (acc, line) => acc + Number(line.quantity) - Number(line.quantity_closed),
    0,
  );
  order.received_pct =
    effective > 0 ? ((received / effective) * 100).toFixed(2) : "0.00";
  if (order.status !== 90 && order.status !== 99) {
    const complete =
      lines.length > 0 &&
      lines.every(
        (line) =>
          Number(line.quantity_received) + Number(line.quantity_closed) >=
          Number(line.quantity),
      );
    if (complete) {
      order.status = 50;
    } else if (received > 0) {
      order.status = 40;
    } else {
      order.status = 30;
    }
    order.status_label = PO_STATUS_LABELS[Number(order.status)];
  }
}

function seedOrder(opts: {
  id: string;
  number: string;
  status: number;
  lines: MockRecord[];
}): MockRecord {
  const lineNet = opts.lines.reduce((acc, line) => acc + Number(line.net_amount), 0);
  const order: MockRecord = {
    id: opts.id,
    document_type: "PURCHASE_ORDER",
    document_number: opts.number,
    status: opts.status,
    status_label: PO_STATUS_LABELS[opts.status],
    version: 3,
    currency_code: "GBP",
    supplier_id: SUPPLIER_ID,
    supplier_code: SUPPLIER.code,
    supplier_name: SUPPLIER.name,
    supplier_address_line1: SUPPLIER.address_line1,
    supplier_address_line2: null,
    supplier_city: SUPPLIER.city,
    supplier_county: null,
    supplier_postcode: SUPPLIER.postcode,
    supplier_country_code: "GB",
    warehouse_id: WAREHOUSE_ID,
    warehouse_code: WAREHOUSE.code,
    warehouse_name: WAREHOUSE.name,
    order_date: "2026-12-05",
    payment_term_id: null,
    payment_term_code: null,
    reference: null,
    line_net_total: money(lineNet),
    line_vat_total: money(lineNet * 0.2),
    charge_net_total: "0.00",
    charge_vat_total: "0.00",
    grand_total: money(lineNet * 1.2),
    received_pct: "0.00",
    earliest_expected_date: "2026-12-20",
    confirmed_by: "MSBUK1",
    confirmed_at: "2026-12-06T09:00:00Z",
    cancelled_by: null,
    cancelled_at: null,
    cancel_reason: null,
    closed_by: null,
    closed_at: null,
    created_by: "MSBUK1",
    created_at: "2026-12-05T08:00:00Z",
    updated_at: "2026-12-06T09:00:00Z",
    lines: opts.lines,
    charges: [],
  };
  refreshPoDerived(order);
  order.status = opts.status;
  order.status_label = PO_STATUS_LABELS[opts.status];
  return order;
}

interface ReceiptState {
  orders: MockRecord[];
  receipts: MockRecord[];
  discrepancies: MockRecord[];
  createBodies: Array<Record<string, unknown>>;
  idempotencyKeys: Array<string | undefined>;
  reverseBodies: Array<Record<string, unknown>>;
  grnCounter: number;
  discCounter: number;
}

function grnLineOut(poLine: MockRecord, index: number, body: MockRecord, receivedBefore: number): MockRecord {
  const qty = Number(body.quantity);
  const unitCost = body.unit_cost ? Number(body.unit_cost) : Number(poLine.unit_cost);
  const isStock = poLine.product_type_code !== "SERVICE" && poLine.product_type_code !== "CHARGE";
  return {
    id: `00000000-0000-0000-0000-0000000041${String(index + 1).padStart(2, "0")}`,
    line_number: index + 1,
    purchase_order_line_id: poLine.id,
    product_id: poLine.product_id,
    product_sku: poLine.product_sku,
    product_description: poLine.product_description,
    product_type_code: poLine.product_type_code,
    uom_id: UOM_EA_ID,
    uom_code: "EA",
    quantity: qty.toFixed(4),
    unit_cost: unitCost.toFixed(4),
    line_net_amount: money(qty * unitCost),
    ordered_quantity: poLine.quantity,
    quantity_received_before: receivedBefore.toFixed(4),
    quantity_received_after: (receivedBefore + qty).toFixed(4),
    is_stock_line: isStock,
    location_id: isStock ? (body.location_id ?? LOCATION_A1_ID) : null,
    lot_id: body.lot_number ? `00000000-0000-0000-0000-0000000042${String(index + 1).padStart(2, "0")}` : null,
    lot_number: isStock ? (body.lot_number ?? null) : null,
    expiry_date: isStock ? (body.expiry_date ?? null) : null,
    serial_number: isStock ? (body.serial_number ?? null) : null,
    stock_document_line_id: isStock ? `00000000-0000-0000-0000-0000000043${String(index + 1).padStart(2, "0")}` : null,
  };
}

function newState(): ReceiptState {
  const poB = seedOrder({
    id: PO_B_ID,
    number: "PO-20261204-003",
    status: 40,
    lines: [
      poLine({ id: PO_B_LOT_LINE_ID, lineNumber: 1, productId: LOT_PRODUCT_ID, sku: "LOT-001", description: "Sealant Kit", typeCode: "FIN", quantity: 10, cost: 20, received: 4 }),
    ],
  });
  const grnB: MockRecord = {
    id: GRN_B_ID,
    document_type: "GOODS_RECEIPT",
    document_number: "GRN-20261206-001",
    status: 30,
    status_label: "Posted",
    version: 1,
    currency_code: "GBP",
    purchase_order_id: PO_B_ID,
    purchase_order_number: poB.document_number,
    supplier_id: SUPPLIER_ID,
    warehouse_id: WAREHOUSE_ID,
    receipt_date: "2026-12-06",
    reference: null,
    stock_document_id: "00000000-0000-0000-0000-000000004501",
    journal_entry_id: "00000000-0000-0000-0000-000000004601",
    reversal_stock_document_id: null,
    reversal_journal_entry_id: null,
    reversed_by: null,
    reversed_at: null,
    total_quantity: "4.0000",
    receipt_net_total: "80.00",
    created_by: "MSBUK1",
    created_at: "2026-12-06T10:00:00Z",
    updated_at: "2026-12-06T10:00:00Z",
    lines: [
      {
        id: "00000000-0000-0000-0000-000000004101",
        line_number: 1,
        purchase_order_line_id: PO_B_LOT_LINE_ID,
        product_id: LOT_PRODUCT_ID,
        product_sku: "LOT-001",
        product_description: "Sealant Kit",
        product_type_code: "FIN",
        uom_id: UOM_EA_ID,
        uom_code: "EA",
        quantity: "4.0000",
        unit_cost: "20.0000",
        line_net_amount: "80.00",
        ordered_quantity: "10.0000",
        quantity_received_before: "0.0000",
        quantity_received_after: "4.0000",
        is_stock_line: true,
        location_id: LOCATION_A1_ID,
        lot_id: "00000000-0000-0000-0000-000000004201",
        lot_number: "LOT-41",
        expiry_date: "2027-06-30",
        serial_number: null,
        stock_document_line_id: "00000000-0000-0000-0000-000000004301",
      },
    ],
    charges: [],
    discrepancies: [
      {
        id: "00000000-0000-0000-0000-000000005001",
        goods_receipt_id: GRN_B_ID,
        goods_receipt_number: "GRN-20261206-001",
        goods_receipt_status: 30,
        goods_receipt_line_id: "00000000-0000-0000-0000-000000004101",
        purchase_order_id: PO_B_ID,
        purchase_order_number: "PO-20261204-003",
        purchase_order_line_id: PO_B_LOT_LINE_ID,
        product_id: LOT_PRODUCT_ID,
        discrepancy_type: "PRICE",
        status: "OPEN",
        ordered_quantity: null,
        received_quantity: "4.0000",
        quantity_variance: null,
        expected_unit_cost: "20.0000",
        recorded_unit_cost: "19.0000",
        notes: "Recorded receipt cost 19.0000 differs from the purchase order line cost 20.0000.",
        evidence_reference: null,
        recorded_by: "MSBUK1",
        created_at: "2026-12-06T10:00:00Z",
      },
    ],
  };
  return {
    orders: [
      seedOrder({
        id: PO_A_ID,
        number: "PO-20261205-001",
        status: 30,
        lines: [
          poLine({ id: PO_A_LOT_LINE_ID, lineNumber: 1, productId: LOT_PRODUCT_ID, sku: "LOT-001", description: "Sealant Kit", typeCode: "FIN", quantity: 10, cost: 10 }),
          poLine({ id: PO_A_PLAIN_LINE_ID, lineNumber: 2, productId: PLAIN_PRODUCT_ID, sku: "PLN-002", description: "Steel Bracket", typeCode: "FIN", quantity: 5, cost: 4 }),
          poLine({ id: PO_A_SERVICE_LINE_ID, lineNumber: 3, productId: SERVICE_PRODUCT_ID, sku: "SVC-003", description: "Installation Service", typeCode: "SERVICE", quantity: 1, cost: 50 }),
        ],
      }),
      poB,
      seedOrder({
        id: PO_C_ID,
        number: "PO-20261203-001",
        status: 50,
        lines: [
          poLine({ id: PO_C_LOT_LINE_ID, lineNumber: 1, productId: LOT_PRODUCT_ID, sku: "LOT-001", description: "Sealant Kit", typeCode: "FIN", quantity: 10, cost: 10, received: 10 }),
        ],
      }),
    ],
    receipts: [grnB],
    discrepancies: [...(grnB.discrepancies as MockRecord[])],
    createBodies: [],
    idempotencyKeys: [],
    reverseBodies: [],
    grnCounter: 1,
    discCounter: 1,
  };
}

function listRowOf(order: MockRecord): MockRecord {
  const { lines: _lines, charges: _charges, ...rest } = order;
  void _lines;
  void _charges;
  return rest;
}

function pageEnvelope(rows: MockRecord[], page: number, pageSize: number) {
  const total = rows.length;
  return {
    data: rows.slice((page - 1) * pageSize, page * pageSize),
    pagination: { page, page_size: pageSize, total, pages: Math.max(1, Math.ceil(total / pageSize)) },
  };
}

const SUMMARY = {
  open_po_count: 3,
  open_warehouse_count: 1,
  value_on_order: "370.00",
  late_count: 0,
  received_this_month_total: "0.00",
  received_this_month_count: 0,
};

async function mockPurchaseOrders(page: Page, state: ReceiptState) {
  await page.route("**/api/v1/purchase-orders**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/v1/purchase-orders", "") || "";
    const method = request.method();

    if (method === "GET" && path === "") {
      const statusParam = url.searchParams.get("status");
      let rows = state.orders;
      if (statusParam) rows = rows.filter((o) => Number(o.status) === Number(statusParam));
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("page_size") ?? "20");
      return json(route, {
        ...pageEnvelope(rows.map(listRowOf), pageNumber, pageSize),
        summary: SUMMARY,
      });
    }

    const detailMatch = path.match(/^\/([^/]+)$/);
    if (method === "GET" && detailMatch) {
      const order = state.orders.find((row) => row.id === detailMatch[1]);
      if (!order) return json(route, errorBody("Purchase order not found.", "not_found"), 404);
      return json(route, order, 200, `"${String(order.version)}"`);
    }

    const closeLineMatch = path.match(/^\/([^/]+)\/lines\/([^/]+)\/close-short$/);
    const closeOrderMatch = path.match(/^\/([^/]+)\/close-short$/);
    if (method === "POST" && (closeLineMatch || closeOrderMatch)) {
      const orderId = (closeLineMatch ?? closeOrderMatch)?.[1];
      const order = state.orders.find((row) => row.id === orderId);
      if (!order) return json(route, errorBody("Purchase order not found.", "not_found"), 404);
      const body = request.postDataJSON() as Record<string, unknown>;
      const reason = String(body.reason ?? "").trim();
      if (!reason) return json(route, errorBody("A reason is required."), 422);
      const lines = order.lines as MockRecord[];
      const targets = closeLineMatch
        ? lines.filter((line) => line.id === closeLineMatch[2])
        : lines;
      for (const line of targets) {
        const open = Number(line.quantity) - Number(line.quantity_received) - Number(line.quantity_closed);
        line.quantity_closed = (Number(line.quantity_closed) + Math.max(open, 0)).toFixed(4);
        line.closed_by = "MSBUK1";
        line.closed_at = "2026-12-13T09:00:00Z";
        line.close_reason = reason;
      }
      const allCovered = lines.every(
        (line) => Number(line.quantity_received) + Number(line.quantity_closed) >= Number(line.quantity),
      );
      if (closeOrderMatch || allCovered) {
        order.status = 90;
        order.status_label = PO_STATUS_LABELS[90];
        order.closed_by = "MSBUK1";
        order.closed_at = "2026-12-13T09:00:00Z";
      }
      refreshPoDerived(order);
      if (closeOrderMatch) {
        order.status = 90;
        order.status_label = PO_STATUS_LABELS[90];
      }
      order.version = Number(order.version ?? 1) + 1;
      return json(route, order, 200, `"${String(order.version)}"`);
    }

    return route.fallback();
  });
}

async function mockGoodsReceipts(page: Page, state: ReceiptState) {
  await page.route("**/api/v1/goods-receipts**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/v1/goods-receipts", "") || "";
    const method = request.method();

    if (method === "POST" && path === "") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.createBodies.push(body);
      state.idempotencyKeys.push(request.headers()["idempotency-key"]);
      const order = state.orders.find((row) => row.id === body.purchase_order_id);
      if (!order) return json(route, errorBody("Purchase order not found.", "not_found"), 404);
      if (![30, 40].includes(Number(order.status))) {
        return json(route, errorBody("Goods can only be received against a Confirmed or Partially Received purchase order.", "conflict"), 409);
      }
      state.grnCounter += 1;
      const receiptId = `00000000-0000-0000-0000-0000000040${String(state.grnCounter).padStart(2, "0")}`;
      const linesIn = body.lines as Array<Record<string, unknown>>;
      const poLines = order.lines as MockRecord[];
      const outLines: MockRecord[] = [];
      const outDiscrepancies: MockRecord[] = [];
      let totalQty = 0;
      let netTotal = 0;
      linesIn.forEach((lineIn, index) => {
        const poLine = poLines.find((row) => row.id === lineIn.purchase_order_line_id) as MockRecord;
        const receivedBefore = Number(poLine.quantity_received);
        const qty = Number(lineIn.quantity);
        const expectedCost = Number(poLine.unit_cost);
        const out = grnLineOut(poLine, index, lineIn, receivedBefore);
        outLines.push(out);
        totalQty += qty;
        const isStock = out.is_stock_line === true;
        if (isStock) netTotal += Number(out.line_net_amount);
        const effective = Number(poLine.quantity) - Number(poLine.quantity_closed);
        const allowed = Math.max(effective * 0.05, 1);
        const after = receivedBefore + qty;
        const addDisc = (type: string, notes: string, extra: MockRecord) => {
          state.discCounter += 1;
          const disc: MockRecord = {
            id: `00000000-0000-0000-0000-0000000050${String(state.discCounter).padStart(2, "0")}`,
            goods_receipt_id: receiptId,
            goods_receipt_number: `GRN-20261213-${String(state.grnCounter).padStart(3, "0")}`,
            goods_receipt_status: 30,
            goods_receipt_line_id: out.id,
            purchase_order_id: order.id,
            purchase_order_number: order.document_number,
            purchase_order_line_id: poLine.id,
            product_id: poLine.product_id,
            discrepancy_type: type,
            status: "OPEN",
            ordered_quantity: effective.toFixed(4),
            received_quantity: (type === "QUANTITY" ? after : qty).toFixed(4),
            quantity_variance: type === "QUANTITY" ? (after - effective).toFixed(4) : null,
            expected_unit_cost: type === "PRICE" ? expectedCost.toFixed(4) : null,
            recorded_unit_cost: type === "PRICE" ? Number(lineIn.unit_cost ?? expectedCost).toFixed(4) : null,
            notes,
            evidence_reference: lineIn.evidence_reference ?? null,
            recorded_by: "MSBUK1",
            created_at: "2026-12-13T10:00:00Z",
            ...extra,
          };
          outDiscrepancies.push(disc);
          state.discrepancies.push(disc);
        };
        if (after - effective > allowed) {
          addDisc("QUANTITY", `Received ${after} exceeds the ordered quantity ${effective} (after closed-short) by ${after - effective}, outside the configured over-receipt tolerance; the receipt still posted (P2P-11).`, {});
        }
        if (lineIn.unit_cost !== undefined && Number(lineIn.unit_cost) !== expectedCost) {
          addDisc("PRICE", `Recorded receipt cost ${lineIn.unit_cost} differs from the purchase order line cost ${expectedCost}; the recorded cost drives WAC and GRNI (P2P-16).`, {});
        }
        if (lineIn.discrepancy_type) {
          addDisc(String(lineIn.discrepancy_type), String(lineIn.discrepancy_notes ?? ""), {});
        }
        poLine.quantity_received = after.toFixed(4);
      });
      refreshPoDerived(order);
      const receipt: MockRecord = {
        id: receiptId,
        document_type: "GOODS_RECEIPT",
        document_number: `GRN-20261213-${String(state.grnCounter).padStart(3, "0")}`,
        status: 30,
        status_label: "Posted",
        version: 1,
        currency_code: "GBP",
        purchase_order_id: order.id,
        purchase_order_number: order.document_number,
        supplier_id: SUPPLIER_ID,
        warehouse_id: WAREHOUSE_ID,
        receipt_date: body.receipt_date ?? "2026-12-13",
        reference: body.reference ?? null,
        stock_document_id: "00000000-0000-0000-0000-000000004501",
        journal_entry_id: "00000000-0000-0000-0000-000000004601",
        reversal_stock_document_id: null,
        reversal_journal_entry_id: null,
        reversed_by: null,
        reversed_at: null,
        total_quantity: totalQty.toFixed(4),
        receipt_net_total: money(netTotal),
        created_by: "MSBUK1",
        created_at: "2026-12-13T10:00:00Z",
        updated_at: "2026-12-13T10:00:00Z",
        lines: outLines,
        charges: [],
        discrepancies: outDiscrepancies,
      };
      state.receipts = [receipt, ...state.receipts];
      return json(route, receipt, 201, '"1"');
    }

    if (method === "GET" && path === "") {
      let rows = state.receipts;
      const poParam = url.searchParams.get("purchase_order_id");
      const statusParam = url.searchParams.get("status");
      const searchParam = url.searchParams.get("search")?.toLowerCase();
      const fromParam = url.searchParams.get("date_from");
      const toParam = url.searchParams.get("date_to");
      if (poParam) rows = rows.filter((r) => r.purchase_order_id === poParam);
      if (statusParam) rows = rows.filter((r) => Number(r.status) === Number(statusParam));
      if (searchParam) rows = rows.filter((r) => String(r.document_number).toLowerCase().includes(searchParam));
      if (fromParam) rows = rows.filter((r) => String(r.receipt_date) >= fromParam);
      if (toParam) rows = rows.filter((r) => String(r.receipt_date) <= toParam);
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("page_size") ?? "20");
      const listRows = rows.map((r) => {
        const { lines: _l, charges: _c, discrepancies: _d, ...rest } = r;
        void _l; void _c; void _d;
        return rest;
      });
      return json(route, pageEnvelope(listRows, pageNumber, pageSize));
    }

    const reverseMatch = path.match(/^\/([^/]+)\/reverse$/);
    if (method === "POST" && reverseMatch) {
      const receipt = state.receipts.find((row) => row.id === reverseMatch[1]);
      if (!receipt) return json(route, errorBody("Goods receipt not found.", "not_found"), 404);
      let body: Record<string, unknown> = {};
      try {
        body = request.postDataJSON() as Record<string, unknown>;
      } catch {
        body = {};
      }
      state.reverseBodies.push(body);
      receipt.status = 99;
      receipt.status_label = "Reversed";
      receipt.reversed_by = "MSBUK1";
      receipt.reversed_at = "2026-12-13T11:00:00Z";
      receipt.version = Number(receipt.version ?? 1) + 1;
      const order = state.orders.find((row) => row.id === receipt.purchase_order_id);
      if (order) {
        const poLines = order.lines as MockRecord[];
        for (const line of receipt.lines as MockRecord[]) {
          const poLine = poLines.find((row) => row.id === line.purchase_order_line_id);
          if (poLine) {
            poLine.quantity_received = (
              Number(poLine.quantity_received) - Number(line.quantity)
            ).toFixed(4);
          }
        }
        refreshPoDerived(order);
      }
      for (const disc of state.discrepancies) {
        if (disc.goods_receipt_id === receipt.id) disc.goods_receipt_status = 99;
      }
      return json(route, receipt, 200, `"${String(receipt.version)}"`);
    }

    const detailMatch = path.match(/^\/([^/]+)$/);
    if (method === "GET" && detailMatch) {
      const receipt = state.receipts.find((row) => row.id === detailMatch[1]);
      if (!receipt) return json(route, errorBody("Goods receipt not found.", "not_found"), 404);
      return json(route, receipt, 200, `"${String(receipt.version)}"`);
    }

    return route.fallback();
  });

  await page.route("**/api/v1/receiving-discrepancies**", async (route) => {
    const url = new URL(route.request().url());
    let rows = state.discrepancies;
    const statusParam = url.searchParams.get("status");
    const typeParam = url.searchParams.get("discrepancy_type");
    const poParam = url.searchParams.get("purchase_order_id");
    const fromParam = url.searchParams.get("date_from");
    const toParam = url.searchParams.get("date_to");
    if (statusParam) rows = rows.filter((r) => r.status === statusParam);
    if (typeParam) rows = rows.filter((r) => r.discrepancy_type === typeParam);
    if (poParam) rows = rows.filter((r) => r.purchase_order_id === poParam);
    if (fromParam) rows = rows.filter((r) => String(r.created_at).slice(0, 10) >= fromParam);
    if (toParam) rows = rows.filter((r) => String(r.created_at).slice(0, 10) <= toParam);
    const pageNumber = Number(url.searchParams.get("page") ?? "1");
    const pageSize = Number(url.searchParams.get("page_size") ?? "20");
    return json(route, pageEnvelope(rows, pageNumber, pageSize));
  });
}

async function setup(page: Page, permissions: string[] = FULL_PERMISSIONS) {
  const state = newState();
  await mockSession(page, permissions);
  await mockShared(page);
  await mockPurchaseOrders(page, state);
  await mockGoodsReceipts(page, state);
  return state;
}

/** Receive 8 more on PO_B's lot line (cumulative 12 vs ordered 10, tolerance 1). */
async function receiveOverToleranceOnPoB(page: Page) {
  await page.goto(`/purchasing/goods-receipts/new?purchaseOrderId=${PO_B_ID}`);
  await expect(page.getByRole("heading", { name: "New goods receipt" })).toBeVisible();
  await expect(page.locator("#grn-po")).toHaveValue(PO_B_ID);
  await page.locator("#grn-line-0-quantity").fill("8");
  await page.locator("#grn-line-0-lot-number").fill("LOT-88");
  await page.locator("#grn-line-0-expiry-date").fill("2027-03-31");
  await expect(page.getByText(/Over tolerance/)).toBeVisible();
  await page.getByRole("button", { name: "Post receipt" }).click();
  await expect(page.getByTestId("grn-discrepancies-notice")).toBeVisible();
}

test("receive from PO detail posts lot fields, default location and a stock-free service line", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/purchasing/purchase-orders/${PO_A_ID}`);
  await expect(page.getByRole("heading", { name: "PO-20261205-001" })).toBeVisible();
  await page.getByRole("link", { name: "Receive goods" }).click();
  await expect(page.getByRole("heading", { name: "New goods receipt" })).toBeVisible();
  await expect(page.locator("#grn-po")).toHaveValue(PO_A_ID);
  await expect(page.getByTestId("grn-tolerance-hint")).toContainText("5%");

  // Lot-tracked line: default location prefilled from product/warehouse.
  await expect(page.locator("#grn-line-0-location")).toHaveValue(LOCATION_A1_ID);
  await page.locator("#grn-line-0-quantity").fill("4");
  await page.locator("#grn-line-0-lot-number").fill("LOT-77");
  await page.locator("#grn-line-0-expiry-date").fill("2027-01-31");

  // Service line: quantity only, no location/lot row rendered for it.
  await expect(page.locator("#grn-line-2-location")).toHaveCount(0);
  await page.locator("#grn-line-2-quantity").fill("1");

  await page.getByRole("button", { name: "Post receipt" }).click();
  await expect(
    page.getByRole("heading", { name: /GRN-20261213-/ }),
  ).toBeVisible();
  await expect(page.locator(".status-pill", { hasText: "Posted" }).first()).toBeVisible();
  await expect(page.getByText("LOT-77")).toBeVisible();
  await expect(page.getByText("No stock").first()).toBeVisible();

  const body = state.createBodies[0];
  expect(body).toMatchObject({ purchase_order_id: PO_A_ID });
  const lines = body?.lines as Array<Record<string, unknown>>;
  expect(lines).toHaveLength(2);
  expect(lines[0]).toMatchObject({
    purchase_order_line_id: PO_A_LOT_LINE_ID,
    quantity: "4",
    location_id: LOCATION_A1_ID,
    lot_number: "LOT-77",
    expiry_date: "2027-01-31",
  });
  expect(lines[0]).not.toHaveProperty("unit_cost");
  expect(lines[0]).not.toHaveProperty("serial_number");
  const serviceLine = lines.find((line) => line.purchase_order_line_id === PO_A_SERVICE_LINE_ID);
  expect(serviceLine).toEqual({
    purchase_order_line_id: PO_A_SERVICE_LINE_ID,
    quantity: "1",
  });
  expect(state.idempotencyKeys[0]).toBeTruthy();
});

test("under-receipt leaves the PO partially received with progress and a related GRN", async ({ page }) => {
  await setup(page);
  await page.goto(`/purchasing/goods-receipts/new?purchaseOrderId=${PO_A_ID}`);
  await page.locator("#grn-line-0-quantity").fill("4");
  await page.locator("#grn-line-0-lot-number").fill("LOT-77");
  await page.locator("#grn-line-0-expiry-date").fill("2027-01-31");
  await page.getByRole("button", { name: "Post receipt" }).click();
  await expect(page.getByRole("heading", { name: /GRN-20261213-/ })).toBeVisible();
  const grnNumber = await page.getByRole("heading", { name: /GRN-20261213-/ }).textContent();

  await page.goto(`/purchasing/purchase-orders/${PO_A_ID}`);
  await expect(page.getByText("Partly received").first()).toBeVisible();
  // 4 of 16 total ordered units received.
  await expect(page.getByTestId("po-received-pct")).toContainText("received 25%");
  const lotRow = page.locator("tbody tr").filter({ hasText: "LOT-001" });
  await expect(lotRow).toContainText("6");
  await expect(page.getByRole("link", { name: new RegExp(grnNumber ?? "GRN-", "i") })).toBeVisible();
  // Still receivable at 40.
  await expect(page.getByRole("link", { name: "Receive goods" })).toBeVisible();
});

test("over-tolerance receipt posts, raises a QUANTITY discrepancy and shows in the filtered list", async ({ page }) => {
  const state = await setup(page);
  await receiveOverToleranceOnPoB(page);
  await expect(page.getByText("Quantity").first()).toBeVisible();
  expect(state.createBodies[0]).toBeTruthy();

  await page.goto("/purchasing/receiving-discrepancies");
  await expect(page.getByRole("heading", { name: "Receiving discrepancies" })).toBeVisible();
  await expect(page.getByText("outside the configured over-receipt tolerance").first()).toBeVisible();

  await page.getByRole("button", { name: "Quantity", exact: true }).click();
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.locator(".data-table tbody tr")).toHaveCount(1);
  const table = page.locator(".data-table");
  await expect(table.getByText("PO-20261204-003")).toBeVisible();
  await expect(table.getByText(/GRN-20261213-/)).toBeVisible();
  // The seeded PRICE discrepancy is filtered out.
  await expect(page.getByText("Recorded receipt cost 19.0000 differs").first()).toHaveCount(0);
});

test("full receipt moves the PO to Received and the receive action disappears", async ({ page }) => {
  await setup(page);
  await page.goto(`/purchasing/goods-receipts/new?purchaseOrderId=${PO_A_ID}`);
  await page.locator("#grn-line-0-quantity").fill("10");
  await page.locator("#grn-line-0-lot-number").fill("LOT-FULL");
  await page.locator("#grn-line-0-expiry-date").fill("2027-01-31");
  await page.locator("#grn-line-1-quantity").fill("5");
  await page.locator("#grn-line-2-quantity").fill("1");
  await page.getByRole("button", { name: "Post receipt" }).click();
  await expect(page.getByRole("heading", { name: /GRN-20261213-/ })).toBeVisible();

  await page.goto(`/purchasing/purchase-orders/${PO_A_ID}`);
  await expect(page.getByText("Received").first()).toBeVisible();
  await expect(page.getByTestId("po-received-pct")).toContainText("received 100%");
  await expect(page.getByRole("link", { name: "Receive goods" })).toHaveCount(0);
});

test("received PO detail shows progress and no receive action", async ({ page }) => {
  await setup(page);
  await page.goto(`/purchasing/purchase-orders/${PO_C_ID}`);
  await expect(page.getByRole("heading", { name: "PO-20261203-001" })).toBeVisible();
  await expect(page.getByText("Received").first()).toBeVisible();
  await expect(page.getByTestId("po-received-pct")).toContainText("received 100%");
  await expect(page.getByRole("link", { name: "Receive goods" })).toHaveCount(0);
});

test("reverse flow confirms, marks the GRN reversed and restores PO progress", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/purchasing/goods-receipts/${GRN_B_ID}`);
  await expect(page.getByRole("heading", { name: "GRN-20261206-001" })).toBeVisible();
  await page.getByRole("button", { name: "Reverse" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Reverse goods receipt" })).toBeVisible();
  await dialog.getByRole("button", { name: "Reverse receipt" }).click();

  await expect(page.getByTestId("grn-reversed-notice")).toBeVisible();
  await expect(page.locator(".status-pill", { hasText: "Reversed" }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Reverse" })).toHaveCount(0);
  await expect(page.getByText(/HAS BEEN REVERSED BY MSBUK1/i)).toBeVisible();
  expect(state.reverseBodies[0]).toEqual({});

  await page.goto(`/purchasing/purchase-orders/${PO_B_ID}`);
  await expect(page.locator(".status-pill", { hasText: "Confirmed" }).first()).toBeVisible();
});

test("reverse button is absent without purchasing:receipt:reverse", async ({ page }) => {
  const permissions = FULL_PERMISSIONS.filter((perm) => perm !== "purchasing:receipt:reverse");
  await setup(page, permissions);
  await page.goto(`/purchasing/goods-receipts/${GRN_B_ID}`);
  await expect(page.getByRole("heading", { name: "GRN-20261206-001" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reverse" })).toHaveCount(0);
});

test("goods receipts list shows posted GRN with PO, supplier and totals", async ({ page }) => {
  await setup(page);
  await page.goto("/purchasing/goods-receipts");
  await expect(page.getByRole("heading", { name: "Goods receipts" })).toBeVisible();
  await expect(page.getByText("GRN-20261206-001")).toBeVisible();
  await expect(page.locator(".status-pill", { hasText: "Posted" }).first()).toBeVisible();
  await expect(page.getByText("NW-001 · Northwind Components")).toBeVisible();
  await expect(page.getByText("£80.00")).toBeVisible();

  await page.locator("#grn-list-search").fill("GRN-20261206-001");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.locator(".data-table tbody tr")).toHaveCount(1);
});

test("discrepancy list filters by purchase order and resets", async ({ page }) => {
  await setup(page);
  await receiveOverToleranceOnPoB(page);

  await page.goto("/purchasing/receiving-discrepancies");
  await expect(page.getByText("Recorded receipt cost 19.0000 differs").first()).toBeVisible();

  // Restrict to PO_A (no discrepancies recorded against it).
  await page.locator("#discrepancy-po").selectOption(PO_A_ID);
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByText("No matching discrepancies")).toBeVisible();

  await page.getByRole("button", { name: "Reset" }).click();
  await expect(page.getByText("Recorded receipt cost 19.0000 differs").first()).toBeVisible();
  await expect(page.getByText("outside the configured over-receipt tolerance").first()).toBeVisible();
});

test("EA precision blocks a fractional received quantity inline but allows a trailing-zero quantity", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/purchasing/goods-receipts/new?purchaseOrderId=${PO_A_ID}`);
  await expect(page.getByRole("heading", { name: "New goods receipt" })).toBeVisible();
  // Lot/expiry first so the quantity precision is the only blocker.
  await page.locator("#grn-line-0-lot-number").fill("LOT-PRECISION");
  await page.locator("#grn-line-0-expiry-date").fill("2027-01-31");

  const quantity = page.locator("#grn-line-0-quantity");
  await quantity.fill(".5");
  await expect(page.getByTestId("grn-quantity-precision-error-0")).toContainText(
    "Quantity for EA allows 0 decimal places",
  );
  await expect(quantity).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("button", { name: "Post receipt" })).toBeDisabled();
  expect(state.createBodies).toHaveLength(0);

  // Trailing zeros beyond the precision are value-equal and pass, like
  // the backend quantize check: 21.0 is not a precision violation...
  await quantity.fill("21.0");
  await expect(page.getByTestId("grn-quantity-precision-error-0")).toHaveCount(0);

  // ...and a trailing-zero quantity posts.
  await quantity.fill("2.0");
  await expect(page.getByTestId("grn-quantity-precision-error-0")).toHaveCount(0);
  await expect(quantity).not.toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("button", { name: "Post receipt" })).toBeEnabled();
  await page.getByRole("button", { name: "Post receipt" }).click();
  await expect(page.getByRole("heading", { name: /GRN-20261213-/ })).toBeVisible();
  const body = state.createBodies[0];
  const lines = body?.lines as Array<Record<string, unknown>>;
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({
    purchase_order_line_id: PO_A_LOT_LINE_ID,
    quantity: "2.0",
  });
});

test("manual discrepancy blocks posting until notes are entered", async ({ page }) => {
  await setup(page);
  await page.goto(`/purchasing/goods-receipts/new?purchaseOrderId=${PO_A_ID}`);
  await page.locator("#grn-line-0-quantity").fill("1");
  await page.locator("#grn-line-0-lot-number").fill("LOT-1");
  await page.locator("#grn-line-0-expiry-date").fill("2027-01-31");
  await page.locator("#grn-line-0-discrepancy-type").selectOption("CONDITION");
  await expect(page.getByRole("button", { name: "Post receipt" })).toBeDisabled();
  await page.locator("#grn-line-0-discrepancy-notes").fill("Carton crushed on arrival");
  await expect(page.getByRole("button", { name: "Post receipt" })).toBeEnabled();
});

test("receipt line columns never overlap, with hints and a discrepancy (issue 111)", async ({ page }) => {
  await setup(page);
  await page.goto(`/purchasing/goods-receipts/new?purchaseOrderId=${PO_A_ID}`);
  await page.locator("#grn-line-0-quantity").fill("1");
  await page.locator("#grn-line-0-lot-number").fill("LOT-1");
  await page.locator("#grn-line-0-discrepancy-type").selectOption("CONDITION");
  await page.locator("#grn-line-0-discrepancy-notes").fill("Crushed");
  for (const density of ["comfy", "compact"]) {
    await page
      .locator("html")
      .evaluate((root, value) => root.setAttribute("data-density", value), density);
    expect(await overlappingCells(page.locator(".doc-table"))).toEqual([]);
  }
});

test("close short from PO detail closes the order with a reason", async ({ page }) => {
  await setup(page);
  await page.goto(`/purchasing/purchase-orders/${PO_A_ID}`);
  await expect(page.getByRole("heading", { name: "PO-20261205-001" })).toBeVisible();
  await page.getByRole("button", { name: "Close short" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Close short" })).toBeVisible();
  await dialog.locator("input").fill("Supplier confirmed short shipment");
  await dialog.getByRole("button", { name: "Close short" }).click();
  await expect(page.locator(".status-pill", { hasText: "Closed" }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Receive goods" })).toHaveCount(0);
});

test("route guard sends a session without the receipt view scope to /denied", async ({ page }) => {
  await setup(page, ["dashboard:view", "purchasing:order:view"]);
  await page.goto("/purchasing/goods-receipts");
  await expect(page).toHaveURL(/\/denied\?scope=purchasing%3Areceipt%3Aview/);
  await expect(page.getByRole("heading", { name: "Access denied" })).toBeVisible();
});
