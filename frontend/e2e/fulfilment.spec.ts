import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const CUSTOMER_ID = "00000000-0000-0000-0000-000000000101";
const TERM_30_ID = "00000000-0000-0000-0000-000000000201";
const P_STOCK_ID = "00000000-0000-0000-0000-000000000301";
const VAT_ID = "00000000-0000-0000-0000-000000000501";
const CHARGE_DEF_ID = "00000000-0000-0000-0000-000000000403";
const WAREHOUSE_MAIN_ID = "00000000-0000-0000-0000-000000005001";
const WAREHOUSE_NORTH_ID = "00000000-0000-0000-0000-000000005002";
const UOM_EA_ID = "00000000-0000-0000-0000-000000000801";
const LOCATION_A1_ID = "00000000-0000-0000-0000-000000006001";
const LOCATION_A2_ID = "00000000-0000-0000-0000-000000006002";
const LOCATION_N1_ID = "00000000-0000-0000-0000-000000006003";
const JOURNAL_ID = "00000000-0000-0000-0000-000000007001";
const JOURNAL_NUMBER = "JNL-20261214-001";

const SO_A_ID = "00000000-0000-0000-0000-000000001001";
const SO_B_ID = "00000000-0000-0000-0000-000000001002";
const SO_D_ID = "00000000-0000-0000-0000-000000001004";
const LINE_1_ID = "00000000-0000-0000-0000-000000002001";
const LINE_2_ID = "00000000-0000-0000-0000-000000002002";
const LINE_3_ID = "00000000-0000-0000-0000-000000002003";
const LINE_4_ID = "00000000-0000-0000-0000-000000002004";
const LINE_5_ID = "00000000-0000-0000-0000-000000002005";
const LINE_6_ID = "00000000-0000-0000-0000-000000002006";

const ALLOC_A1_ID = "00000000-0000-0000-0000-000000003001";
const ALLOC_A2_ID = "00000000-0000-0000-0000-000000003002";
const ALLOC_A3_ID = "00000000-0000-0000-0000-000000003003";
const ALLOC_B1_ID = "00000000-0000-0000-0000-000000003011";
const ALLOC_B2_ID = "00000000-0000-0000-0000-000000003012";
const ALLOC_D1_ID = "00000000-0000-0000-0000-000000003021";
const ALLOC_D2_ID = "00000000-0000-0000-0000-000000003022";

const SHP_1_ID = "00000000-0000-0000-0000-000000004001";
const SHP_B1_ID = "00000000-0000-0000-0000-000000004011";
const SHP_B2_ID = "00000000-0000-0000-0000-000000004012";
const SHP_LINE_1_ID = "00000000-0000-0000-0000-000000004101";
const SHP_B1_LINE_ID = "00000000-0000-0000-0000-000000004111";
const SHP_B2_LINE_ID = "00000000-0000-0000-0000-000000004112";
const PKG_1_ID = "00000000-0000-0000-0000-000000004201";

const FULL_PERMISSIONS = [
  "dashboard:view",
  "sales:order:view",
  "sales:order:create",
  "sales:order:edit",
  "sales:order:acknowledge",
  "sales:order:cancel",
  "sales:order:close",
  "sales:credit:override",
  "partners:customer:hold",
  "charges:override",
  "accounting:vat:view",
  "sales:allocation:view",
  "sales:allocation:allocate",
  "sales:allocation:release",
  "sales:shipment:create",
  "sales:shipment:view",
  "warehouse:pick:view",
  "warehouse:pick:execute",
  "warehouse:ship:dispatch",
];

const VIEW_ONLY_PERMISSIONS = [
  "dashboard:view",
  "sales:order:view",
  "sales:allocation:view",
  "sales:shipment:view",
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
    pagination: { page: 1, page_size: 100, total: data.length, pages: 1 },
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

type MockRecord = Record<string, unknown>;

interface FulfilmentState {
  orders: MockRecord[];
  allocations: MockRecord[];
  shipments: MockRecord[];
  allocateBodies: MockRecord[];
  releaseIds: string[];
  pickBodies: MockRecord[];
  packageBodies: MockRecord[];
  dispatchBodies: MockRecord[];
  pdfPackageIds: string[];
  createdCount: number;
  packageCounter: number;
  shipmentLineCounter: number;
}

const WAREHOUSES = [
  {
    id: WAREHOUSE_MAIN_ID,
    code: "MAIN",
    name: "Main Warehouse",
    address: null,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: WAREHOUSE_NORTH_ID,
    code: "NORTH",
    name: "North Warehouse",
    address: null,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

function warehouseCode(warehouseId: string): string {
  return warehouseId === WAREHOUSE_NORTH_ID ? "NORTH" : "MAIN";
}

const CUSTOMER = {
  id: CUSTOMER_ID,
  code: "ACM-001",
  name: "Acme Manufacturing",
  is_active: true,
  payment_term_id: TERM_30_ID,
  credit_limit: "10000.00",
  credit_hold: false,
  credit_warn_only: false,
  currency: "GBP",
  vat_registration_number: null,
  tax_status: null,
  vat_code_id: VAT_ID,
  customer_group_id: null,
  email: "orders@acme.example",
  phone: "0113 496 1000",
  has_bank_details: false,
  account_number_masked: null,
  address_line1: "Unit 4, Canal Works",
  address_line2: "Armley",
  city: "Leeds",
  county: "West Yorkshire",
  postcode: "LS1 1AA",
  country_code: "GB",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const PRODUCT = {
  id: P_STOCK_ID,
  sku: "STK-001",
  description: "Stock Widget",
  category_id: "00000000-0000-0000-0000-000000000601",
  category_code: "GEN",
  category_name: "General",
  type_id: "00000000-0000-0000-0000-000000000701",
  type_code: "STOCK",
  type_name: "Stock",
  uom_id: UOM_EA_ID,
  retail_price: "9.5000",
  wac: "5.0000",
  lead_time_days: 3,
  net_weight_kg: "0.100",
  gross_weight_kg: "0.120",
  unit_volume_m3: "0.001",
  lot_tracked: true,
  lot_policy: "FEFO",
  serial_tracked: false,
  sales_uom_id: null,
  sales_uom_conversion: null,
  vat_code_id: VAT_ID,
  expiry_tracked: false,
  default_supplier_id: null,
  is_active: true,
  version: 1,
  created_by: "MSBUK1",
  updated_by: "MSBUK1",
  created_at: "2026-01-02T09:00:00Z",
  updated_at: "2026-01-02T09:00:00Z",
};

const VAT_CODE = {
  id: VAT_ID,
  code: "STD",
  name: "Standard",
  category: "standard",
  output_account_id: null,
  input_account_id: null,
  is_active: true,
  applies_to: "SALES",
  rates: [
    {
      id: "00000000-0000-0000-0000-000000000502",
      rate_pct: "20.0000",
      valid_from: null,
      valid_to: null,
    },
  ],
};

const STATUS_LABELS: Record<number, string> = {
  30: "Acknowledged",
  40: "Allocated",
  60: "Shipped",
};

function soLine(
  id: string,
  lineNumber: number,
  quantity: string,
  allocated: string,
  warehouseId: string,
): MockRecord {
  return {
    id,
    line_number: lineNumber,
    product_id: P_STOCK_ID,
    product_sku: "STK-001",
    product_description: "Stock Widget",
    product_type_code: "STOCK",
    uom_id: UOM_EA_ID,
    uom_code: "EA",
    stock_uom_id: UOM_EA_ID,
    stock_uom_code: "EA",
    sales_uom_conversion: "1.0000",
    gross_weight_kg: "0.120",
    unit_volume_m3: "0.001",
    warehouse_id: warehouseId,
    warehouse_code: warehouseCode(warehouseId),
    quantity,
    unit_price: "9.5000",
    discount_percent: "0.0000",
    price_source: "RETAIL_PRICE",
    is_price_override: false,
    vat_code_id: VAT_ID,
    vat_rate_pct: "20.0000",
    net_amount: "95.00",
    vat_amount: "19.00",
    gross_amount: "114.00",
    fulfilment_status: "unfulfilled",
    quantity_allocated: allocated,
    quantity_fulfilled: "0.0000",
    quantity_invoiced: "0.0000",
    quantity_closed: "0.0000",
    closed_by: null,
    closed_at: null,
    close_reason: null,
    dimensions: [],
    source_document_type: null,
    source_document_id: null,
    source_line_id: null,
  };
}

function soOrder(
  id: string,
  number: string,
  status: number,
  lines: MockRecord[],
): MockRecord {
  return {
    id,
    document_type: "SALES_ORDER",
    document_number: number,
    status,
    status_label: STATUS_LABELS[status],
    version: 4,
    currency_code: "GBP",
    customer_id: CUSTOMER_ID,
    customer_code: CUSTOMER.code,
    customer_name: CUSTOMER.name,
    customer_address_line1: CUSTOMER.address_line1,
    customer_address_line2: CUSTOMER.address_line2,
    customer_city: CUSTOMER.city,
    customer_county: CUSTOMER.county,
    customer_postcode: CUSTOMER.postcode,
    customer_country_code: CUSTOMER.country_code,
    delivery_address_line1: CUSTOMER.address_line1,
    delivery_address_line2: CUSTOMER.address_line2,
    delivery_city: CUSTOMER.city,
    delivery_county: CUSTOMER.county,
    delivery_postcode: CUSTOMER.postcode,
    delivery_country_code: CUSTOMER.country_code,
    warehouse_id: WAREHOUSE_MAIN_ID,
    warehouse_code: "MAIN",
    warehouse_name: "Main Warehouse",
    order_date: "2026-12-05",
    required_date: "2026-12-20",
    due_date: "2027-01-04",
    payment_term_id: TERM_30_ID,
    payment_term_code: "NET30",
    price_list_id: null,
    reference: null,
    line_net_total: "100.00",
    line_vat_total: "20.00",
    charge_net_total: "0.00",
    charge_vat_total: "0.00",
    grand_total: "120.00",
    acknowledged_by: "MSBUK1",
    acknowledged_at: "2026-12-06T09:00:00Z",
    credit_exposure_at_acknowledgement: "120.00",
    credit_override_reason: null,
    credit_override_by: null,
    credit_override_at: null,
    approval_id: null,
    cancelled_by: null,
    cancelled_at: null,
    cancel_reason: null,
    closed_by: null,
    closed_at: null,
    created_by: "MSBUK1",
    created_at: "2026-12-05T08:00:00Z",
    updated_at: "2026-12-06T09:00:00Z",
    lines,
    charges: [],
  };
}

function allocation(
  id: string,
  salesOrderId: string,
  lineId: string,
  lineNumber: number,
  quantity: string,
  state: string,
  locationId: string,
  locationCode: string,
  warehouseId: string,
  lotNumber: string | null,
  serialNumber: string | null,
  lineState: string,
): MockRecord {
  return {
    id,
    sales_order_id: salesOrderId,
    sales_order_line_id: lineId,
    line_number: lineNumber,
    product_id: P_STOCK_ID,
    warehouse_id: warehouseId,
    location_id: locationId,
    location_code: locationCode,
    lot_id: lotNumber ? `lot-${id}` : null,
    lot_number: lotNumber,
    serial_number: serialNumber,
    quantity,
    state,
    line_allocation_state: lineState,
    created_by: "MSBUK1",
    created_at: "2026-12-06T10:00:00Z",
    released_at: state === "RELEASED" ? "2026-12-06T11:00:00Z" : null,
    released_by: state === "RELEASED" ? "MSBUK1" : null,
    fulfilled_at: state === "FULFILLED" ? "2026-12-06T11:30:00Z" : null,
    fulfilled_by: state === "FULFILLED" ? "MSBUK1" : null,
  };
}

function shipmentLine(
  id: string,
  lineNumber: number,
  salesOrderLineId: string,
  allocationId: string,
  qtyAllocated: string,
): MockRecord {
  return {
    id,
    line_number: lineNumber,
    sales_order_id: "",
    sales_order_line_id: salesOrderLineId,
    sales_order_allocation_id: allocationId,
    product_id: P_STOCK_ID,
    product_sku: "STK-001",
    product_type_code: "STOCK",
    quantity_allocated: qtyAllocated,
    quantity_picked: null,
    quantity_shipped: null,
    short_pick_reason: null,
    scanned_barcode: null,
    stock_document_line_id: null,
  };
}

function shipment(
  id: string,
  number: string,
  salesOrderId: string,
  warehouseId: string,
  lines: MockRecord[],
  packages: MockRecord[],
): MockRecord {
  for (const line of lines) {
    line.sales_order_id = salesOrderId;
  }
  return {
    id,
    document_type: "SHIPMENT",
    document_number: number,
    status: "PACKED",
    version: 2,
    sales_order_id: salesOrderId,
    customer_id: CUSTOMER_ID,
    customer_name: CUSTOMER.name,
    warehouse_id: warehouseId,
    warehouse_code: warehouseCode(warehouseId),
    carrier: null,
    tracking_number: null,
    dispatch_date: null,
    delivery_address_line1: CUSTOMER.address_line1,
    delivery_address_line2: CUSTOMER.address_line2,
    delivery_city: CUSTOMER.city,
    delivery_county: CUSTOMER.county,
    delivery_postcode: CUSTOMER.postcode,
    delivery_country_code: CUSTOMER.country_code,
    stock_document_id: null,
    journal_entry_id: null,
    is_invoiceable: false,
    dispatched_at: null,
    dispatched_by: null,
    created_by: "MSBUK1",
    created_at: "2026-12-10T09:00:00Z",
    updated_at: "2026-12-10T09:00:00Z",
    lines,
    packages,
    charges: [],
  };
}

function newState(): FulfilmentState {
  const orders = [
    soOrder(SO_A_ID, "SO-20261205-001", 30, [
      soLine(LINE_1_ID, 1, "10.0000", "6.0000", WAREHOUSE_MAIN_ID),
      soLine(LINE_2_ID, 2, "4.0000", "0.0000", WAREHOUSE_MAIN_ID),
    ]),
    soOrder(SO_B_ID, "SO-20261204-002", 40, [
      soLine(LINE_3_ID, 1, "3.0000", "3.0000", WAREHOUSE_MAIN_ID),
      soLine(LINE_4_ID, 2, "2.0000", "2.0000", WAREHOUSE_NORTH_ID),
    ]),
    soOrder(SO_D_ID, "SO-20261203-004", 40, [
      soLine(LINE_5_ID, 1, "5.0000", "5.0000", WAREHOUSE_MAIN_ID),
      soLine(LINE_6_ID, 2, "2.0000", "2.0000", WAREHOUSE_NORTH_ID),
    ]),
  ];
  const allocations = [
    allocation(
      ALLOC_A1_ID, SO_A_ID, LINE_1_ID, 1, "6.0000", "ACTIVE",
      LOCATION_A1_ID, "A-01-01", WAREHOUSE_MAIN_ID, "LOT-1001", null,
      "partially allocated",
    ),
    allocation(
      ALLOC_A2_ID, SO_A_ID, LINE_1_ID, 1, "2.0000", "FULFILLED",
      LOCATION_A2_ID, "A-01-02", WAREHOUSE_MAIN_ID, null, "SER-9001",
      "partially allocated",
    ),
    allocation(
      ALLOC_A3_ID, SO_A_ID, LINE_2_ID, 2, "1.0000", "RELEASED",
      LOCATION_A1_ID, "A-01-01", WAREHOUSE_MAIN_ID, "LOT-2001", null,
      "unallocated",
    ),
    allocation(
      ALLOC_B1_ID, SO_B_ID, LINE_3_ID, 1, "3.0000", "ACTIVE",
      LOCATION_A1_ID, "A-01-01", WAREHOUSE_MAIN_ID, "LOT-1001", null,
      "fully allocated",
    ),
    allocation(
      ALLOC_B2_ID, SO_B_ID, LINE_4_ID, 2, "2.0000", "ACTIVE",
      LOCATION_N1_ID, "N-01-01", WAREHOUSE_NORTH_ID, null, null,
      "fully allocated",
    ),
    allocation(
      ALLOC_D1_ID, SO_D_ID, LINE_5_ID, 1, "5.0000", "ACTIVE",
      LOCATION_A1_ID, "A-01-01", WAREHOUSE_MAIN_ID, "LOT-1001", null,
      "fully allocated",
    ),
    allocation(
      ALLOC_D2_ID, SO_D_ID, LINE_6_ID, 2, "2.0000", "ACTIVE",
      LOCATION_N1_ID, "N-01-01", WAREHOUSE_NORTH_ID, null, null,
      "fully allocated",
    ),
  ];
  const shipments = [
    shipment(SHP_1_ID, "SHP-20261210-001", SO_A_ID, WAREHOUSE_MAIN_ID, [
      shipmentLine(SHP_LINE_1_ID, 1, LINE_1_ID, ALLOC_A1_ID, "6.0000"),
    ], [
      {
        id: PKG_1_ID,
        package_index: 1,
        weight_kg: "1.2000",
        length_m: "0.3000",
        width_m: "0.2000",
        height_m: "0.1000",
        dimensions_text: null,
      },
    ]),
    shipment(SHP_B1_ID, "SHP-20261210-011", SO_B_ID, WAREHOUSE_MAIN_ID, [
      shipmentLine(SHP_B1_LINE_ID, 1, LINE_3_ID, ALLOC_B1_ID, "3.0000"),
    ], []),
    shipment(SHP_B2_ID, "SHP-20261210-012", SO_B_ID, WAREHOUSE_NORTH_ID, [
      shipmentLine(SHP_B2_LINE_ID, 1, LINE_4_ID, ALLOC_B2_ID, "2.0000"),
    ], []),
  ];
  return {
    orders,
    allocations,
    shipments,
    allocateBodies: [],
    releaseIds: [],
    pickBodies: [],
    packageBodies: [],
    dispatchBodies: [],
    pdfPackageIds: [],
    createdCount: 0,
    packageCounter: 0,
    shipmentLineCounter: 0,
  };
}

function orderById(state: FulfilmentState, id: string) {
  return state.orders.find((row) => row.id === id);
}

function listRowOf(order: MockRecord): MockRecord {
  const { lines: _lines, charges: _charges, ...rest } = order;
  void _lines;
  void _charges;
  return rest;
}

function shipmentListRow(row: MockRecord): MockRecord {
  const {
    lines: _lines,
    packages: _packages,
    charges: _charges,
    customer_id: _c,
    delivery_address_line1: _a1,
    delivery_address_line2: _a2,
    delivery_city: _city,
    delivery_county: _county,
    delivery_postcode: _pc,
    delivery_country_code: _cc,
    dispatched_at: _da,
    dispatched_by: _db,
    created_by: _cb,
    ...rest
  } = row;
  void _lines;
  void _packages;
  void _charges;
  void _c;
  void _a1;
  void _a2;
  void _city;
  void _county;
  void _pc;
  void _cc;
  void _da;
  void _db;
  void _cb;
  return rest;
}

async function mockShared(page: Page, state: FulfilmentState) {
  await page.route("**/api/v1/customers**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET" && url.pathname === "/api/v1/customers") {
      return json(route, JSON.parse(pagePayload([CUSTOMER])));
    }
    const detail = url.pathname.match(/^\/api\/v1\/customers\/([^/]+)$/);
    if (route.request().method() === "GET" && detail) {
      return json(route, CUSTOMER, 200, '"2"');
    }
    return route.fallback();
  });
  await page.route("**/api/v1/payment-terms**", async (route) => {
    if (route.request().method() === "GET") {
      return json(
        route,
        JSON.parse(
          pagePayload([
            {
              id: TERM_30_ID,
              code: "NET30",
              name: "Net 30",
              days: 30,
              valid_from: null,
              valid_to: null,
              is_active: true,
              created_at: "2026-01-01T00:00:00Z",
              updated_at: "2026-01-01T00:00:00Z",
            },
          ]),
        ),
      );
    }
    return route.fallback();
  });
  await page.route("**/api/v1/warehouses**", async (route) => {
    if (route.request().method() === "GET") {
      return json(route, JSON.parse(pagePayload(WAREHOUSES)));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/products**", async (route) => {
    if (route.request().method() === "GET") {
      return json(route, JSON.parse(pagePayload([PRODUCT])));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/uoms**", async (route) => {
    if (route.request().method() === "GET") {
      return json(
        route,
        JSON.parse(
          pagePayload([
            {
              id: UOM_EA_ID,
              code: "EA",
              description: "Each",
              precision: 4,
              base_uom_id: null,
              conversion_factor: null,
              is_active: true,
              version: 1,
              created_by: "MSBUK1",
              updated_by: "MSBUK1",
              created_at: "2026-01-01T00:00:00Z",
              updated_at: "2026-01-01T00:00:00Z",
            },
          ]),
        ),
      );
    }
    return route.fallback();
  });
  await page.route("**/api/v1/price-lists**", async (route) => {
    if (route.request().method() === "GET") {
      return json(route, JSON.parse(pagePayload([])));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/pricing/preview", async (route) => {
    if (route.request().method() === "POST") {
      return json(route, {
        unit_price: "9.5000",
        discount_pct: "0.0000",
        line_total: "95.00",
        source: "RETAIL_PRICE",
        matched_min_qty: null,
        price_list_id: null,
        price_list_name: null,
      });
    }
    return route.fallback();
  });
  await page.route("**/api/v1/vat-codes**", async (route) => {
    if (route.request().method() === "GET") {
      return json(route, JSON.parse(pagePayload([VAT_CODE])));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/charge-definitions**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/charge-definitions") {
      return json(
        route,
        JSON.parse(
          pagePayload([
            {
              id: CHARGE_DEF_ID,
              code: "FR-OUT",
              description: "Outbound freight",
              side: "SALES",
              basis: "FLAT",
              applies_per: "FULFILMENT",
              rate: "12.5000",
              vat_code_id: VAT_ID,
              account_role: "SALES_REVENUE",
              valid_from: "2026-01-01",
              valid_to: null,
              is_active: true,
              version: 1,
              created_by: "MSBUK1",
              updated_by: "MSBUK1",
              created_at: "2026-01-01T00:00:00Z",
              updated_at: "2026-01-01T00:00:00Z",
            },
          ]),
        ),
      );
    }
    if (request.method() === "POST") {
      return json(route, {
        definition_id: CHARGE_DEF_ID,
        basis_quantity: "1.0000",
        amount: "12.50",
        vat_code_id: VAT_ID,
        vat_rate_pct: "20.0000",
        account_id: null,
        account_code: "4900",
        account_name: "Freight Out",
        account_role: "SALES_REVENUE",
        source: "RULE_CHARGE_DEFINITION",
        rule_id: null,
        trace: [],
      });
    }
    return route.fallback();
  });
  await page.route("**/api/v1/dimensions**", async (route) => {
    if (route.request().method() === "GET") {
      return json(route, JSON.parse(pagePayload([])));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/accounting-settings**", async (route) => {
    if (route.request().method() === "GET") {
      return json(route, {
        fiscal_year_start_month: 4,
        ap_cutoff_days: 5,
        grni_account_id: null,
        vat_clearing_account_id: null,
        year_end_clearing_account_id: null,
        payment_run_sun: null,
        originating_sort_code: null,
        originating_account_number: null,
        over_receipt_tolerance_percent: "0",
        over_receipt_tolerance_quantity: "0",
        invoice_price_tolerance_percent: "0",
        sales_leadtime_days: 7,
      });
    }
    return route.fallback();
  });
  await page.route("**/api/v1/records/**", async (route) => {
    if (route.request().method() === "GET") {
      return json(route, JSON.parse(pagePayload([])));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/stock/balances**", async (route) => {
    const url = new URL(route.request().url());
    const productId = url.searchParams.get("product_id");
    const warehouseId = url.searchParams.get("warehouse_id");
    const base = {
      product_id: productId ?? P_STOCK_ID,
      sku: "STK-001",
      product_name: "Stock Widget",
      warehouse_id: warehouseId ?? WAREHOUSE_MAIN_ID,
      warehouse_code:
        (warehouseId ?? WAREHOUSE_MAIN_ID) === WAREHOUSE_NORTH_ID
          ? "NORTH"
          : "MAIN",
      location_type: "STORAGE",
    };
    const rows =
      (warehouseId ?? WAREHOUSE_MAIN_ID) === WAREHOUSE_NORTH_ID
        ? [
            {
              ...base,
              location_id: LOCATION_N1_ID,
              location_code: "N-01-01",
              on_hand: "9.0000",
              allocated: "2.0000",
              available: "7.0000",
            },
          ]
        : [
            {
              ...base,
              location_id: LOCATION_A1_ID,
              location_code: "A-01-01",
              on_hand: "12.0000",
              allocated: "4.0000",
              available: "8.0000",
            },
            {
              ...base,
              location_id: LOCATION_A2_ID,
              location_code: "A-01-02",
              on_hand: "8.0000",
              allocated: "2.0000",
              available: "6.0000",
            },
          ];
    if (route.request().method() === "GET") {
      return json(route, JSON.parse(pagePayload(rows)));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/journals/*", async (route) => {
    const url = new URL(route.request().url());
    const match = url.pathname.match(/^\/api\/v1\/journals\/([^/]+)$/);
    if (route.request().method() === "GET" && match) {
      return json(route, {
        id: match[1],
        journal_number: JOURNAL_NUMBER,
        journal_date: "2026-12-14",
        reference: "COGS SHP-20261210-001",
        description: "COGS at shipment",
        reversal_of_journal_id: null,
        reversed_by_journal_id: null,
        lines: [],
        created_by: "MSBUK1",
        created_at: "2026-12-14T09:00:00Z",
      });
    }
    return route.fallback();
  });
  await page.route(
    "**/api/v1/documents/package-labels/**/document.pdf",
    async (route) => {
      const url = new URL(route.request().url());
      const match = url.pathname.match(
        /^\/api\/v1\/documents\/package-labels\/([^/]+)\/document\.pdf$/,
      );
      if (match) {
        state.pdfPackageIds.push(match[1]);
      }
      return route.fulfill({
        status: 200,
        contentType: "application/pdf",
        body: "%PDF-1.4 fake package label",
      });
    },
  );
}

async function mockSalesOrders(page: Page, state: FulfilmentState) {
  await page.route("**/api/v1/sales-orders**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/v1/sales-orders", "") || "";
    const method = request.method();

    if (method === "GET" && path === "") {
      const statusParam = url.searchParams.get("status");
      let rows = state.orders;
      if (statusParam) {
        rows = rows.filter((o) => Number(o.status) === Number(statusParam));
      }
      return json(route, {
        data: rows.map(listRowOf),
        pagination: { page: 1, page_size: 100, total: rows.length, pages: 1 },
        summary: {
          open_so_count: rows.length,
          open_customer_count: 1,
          value_on_order: "120.00",
          overdue_count: 0,
        },
      });
    }
    const detailMatch = path.match(/^\/([^/]+)$/);
    if (method === "GET" && detailMatch) {
      const order = orderById(state, detailMatch[1]);
      if (!order) {
        return json(route, errorBody("Sales order not found.", "not_found"), 404);
      }
      return json(route, order, 200, `"${String(order.version)}"`);
    }
    return route.fallback();
  });
}

async function mockAllocations(page: Page, state: FulfilmentState) {
  await page.route(
    "**/api/v1/sales-orders/*/allocations**",
    async (route) => {
      const url = new URL(route.request().url());
      const match = url.pathname.match(
        /^\/api\/v1\/sales-orders\/([^/]+)\/allocations$/,
      );
      if (route.request().method() === "GET" && match) {
        const rows = state.allocations.filter(
          (row) => row.sales_order_id === match[1],
        );
        return json(route, JSON.parse(pagePayload(rows)));
      }
      return route.fallback();
    },
  );
  await page.route(
    "**/api/v1/sales-orders/*/allocate**",
    async (route) => {
      const url = new URL(route.request().url());
      const match = url.pathname.match(
        /^\/api\/v1\/sales-orders\/([^/]+)\/allocate$/,
      );
      if (route.request().method() === "POST" && match) {
        const body = (route.request().postDataJSON() ?? {}) as MockRecord;
        state.allocateBodies.push(body);
        if (match[1] === SO_A_ID) {
          state.allocations.push(
            allocation(
              "00000000-0000-0000-0000-000000003031", SO_A_ID, LINE_1_ID, 1,
              "4.0000", "ACTIVE", LOCATION_A1_ID, "A-01-01",
              WAREHOUSE_MAIN_ID, "LOT-1001", null, "fully allocated",
            ),
            allocation(
              "00000000-0000-0000-0000-000000003032", SO_A_ID, LINE_2_ID, 2,
              "1.0000", "ACTIVE", LOCATION_A2_ID, "A-01-02",
              WAREHOUSE_MAIN_ID, null, null, "partially allocated",
            ),
          );
          const order = orderById(state, SO_A_ID);
          if (order) {
            order.status = 40;
            order.status_label = STATUS_LABELS[40];
            order.version = Number(order.version ?? 4) + 1;
            const lines = order.lines as MockRecord[];
            lines[0].quantity_allocated = "10.0000";
            lines[1].quantity_allocated = "1.0000";
          }
        }
        return json(route, {
          sales_order_id: match[1],
          version: 5,
          results: [
            {
              line_id: LINE_1_ID,
              line_number: 1,
              requested_quantity: "4.0000",
              allocated_quantity: "4.0000",
              shortfall_quantity: "0.0000",
            },
            {
              line_id: LINE_2_ID,
              line_number: 2,
              requested_quantity: "4.0000",
              allocated_quantity: "1.0000",
              shortfall_quantity: "3.0000",
            },
          ],
        });
      }
      return route.fallback();
    },
  );
  await page.route("**/api/v1/allocations/*/release**", async (route) => {
    const url = new URL(route.request().url());
    const match = url.pathname.match(
      /^\/api\/v1\/allocations\/([^/]+)\/release$/,
    );
    if (route.request().method() === "POST" && match) {
      const row = state.allocations.find((item) => item.id === match[1]);
      if (!row) {
        return json(route, errorBody("Allocation not found.", "not_found"), 404);
      }
      if (row.state === "FULFILLED") {
        return json(
          route,
          errorBody("A fulfilled allocation cannot be released.", "conflict"),
          409,
        );
      }
      row.state = "RELEASED";
      row.released_at = "2026-12-14T09:00:00Z";
      row.released_by = "MSBUK1";
      state.releaseIds.push(match[1]);
      const order = orderById(state, String(row.sales_order_id));
      const lines = (order?.lines as MockRecord[] | undefined) ?? [];
      const line = lines.find((item) => item.id === row.sales_order_line_id);
      if (line) {
        const remaining =
          Number(line.quantity_allocated ?? 0) - Number(row.quantity ?? 0);
        line.quantity_allocated = `${Math.max(remaining, 0).toFixed(4)}`;
      }
      return json(route, row);
    }
    return route.fallback();
  });
}

async function mockShipments(page: Page, state: FulfilmentState) {
  await page.route("**/api/v1/shipments**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/v1/shipments", "") || "";
    const method = request.method();

    if (method === "GET" && path === "") {
      const soParam = url.searchParams.get("sales_order_id");
      const statusParam = url.searchParams.get("status");
      const searchParam = url.searchParams.get("search")?.toLowerCase();
      let rows = state.shipments;
      if (soParam) rows = rows.filter((row) => row.sales_order_id === soParam);
      if (statusParam) rows = rows.filter((row) => row.status === statusParam);
      if (searchParam) {
        rows = rows.filter((row) =>
          `${row.document_number} ${row.carrier ?? ""} ${row.tracking_number ?? ""}`
            .toLowerCase()
            .includes(searchParam),
        );
      }
      return json(route, {
        data: rows.map(shipmentListRow),
        pagination: { page: 1, page_size: 100, total: rows.length, pages: 1 },
      });
    }

    if (method === "POST" && path === "") {
      const body = request.postDataJSON() as MockRecord;
      const soId = String(body.sales_order_id ?? "");
      const order = orderById(state, soId);
      const usedAllocations = new Set<string>();
      for (const existing of state.shipments) {
        for (const line of (existing.lines as MockRecord[]) ?? []) {
          usedAllocations.add(String(line.sales_order_allocation_id));
        }
      }
      const active = state.allocations.filter(
        (row) =>
          row.sales_order_id === soId &&
          row.state === "ACTIVE" &&
          !usedAllocations.has(String(row.id)),
      );
      if (active.length === 0) {
        return json(
          route,
          errorBody("This sales order has no active allocations to ship."),
          422,
        );
      }
      const groups = new Map<string, MockRecord[]>();
      for (const row of active) {
        const key = String(row.warehouse_id);
        groups.set(key, [...(groups.get(key) ?? []), row]);
      }
      const created: MockRecord[] = [];
      for (const [warehouseId, group] of groups) {
        state.createdCount += 1;
        state.shipmentLineCounter += 100;
        const number = `SHP-20261214-${String(100 + state.createdCount).padStart(3, "0")}`;
        const lines = group.map((row, index) => {
          const line = shipmentLine(
            `00000000-0000-0000-0000-0000000042${String(state.shipmentLineCounter + index).padStart(2, "0")}`,
            index + 1,
            String(row.sales_order_line_id),
            String(row.id),
            String(row.quantity),
          );
          line.sales_order_id = soId;
          return line;
        });
        const createdShipment = shipment(
          `00000000-0000-0000-0000-0000000040${String(20 + state.createdCount).padStart(2, "0")}`,
          number,
          soId,
          warehouseId,
          lines,
          [],
        );
        void order;
        state.shipments.push(createdShipment);
        created.push(createdShipment);
      }
      return json(route, { data: created }, 201);
    }

    const detailMatch = path.match(/^\/([^/]+)$/);
    if (method === "GET" && detailMatch) {
      const row = state.shipments.find((item) => item.id === detailMatch[1]);
      if (!row) {
        return json(route, errorBody("Shipment not found.", "not_found"), 404);
      }
      return json(route, row, 200, `"${String(row.version)}"`);
    }

    const actionMatch = path.match(/^\/([^/]+)\/(pick|packages|dispatch)$/);
    if (method === "POST" && actionMatch) {
      const row = state.shipments.find((item) => item.id === actionMatch[1]);
      if (!row) {
        return json(route, errorBody("Shipment not found.", "not_found"), 404);
      }
      const action = actionMatch[2];
      const body = (request.postDataJSON() ?? {}) as MockRecord;
      const lines = (row.lines as MockRecord[]) ?? [];
      if (action === "pick") {
        state.pickBodies.push(body);
        for (const input of (body.lines as MockRecord[]) ?? []) {
          const line = lines.find(
            (item) => item.id === input.shipment_line_id,
          );
          if (line) {
            line.quantity_picked = input.quantity_picked ?? null;
            line.short_pick_reason = input.short_pick_reason ?? null;
            line.scanned_barcode = input.barcode ?? null;
          }
        }
      } else if (action === "packages") {
        state.packageBodies.push(body);
        const packages = (row.packages as MockRecord[]) ?? [];
        for (const input of (body.packages as MockRecord[]) ?? []) {
          state.packageCounter += 1;
          packages.push({
            id: `00000000-0000-0000-0000-0000000043${String(state.packageCounter).padStart(2, "0")}`,
            package_index: packages.length + 1,
            weight_kg: input.weight_kg ?? null,
            length_m: input.length_m ?? null,
            width_m: input.width_m ?? null,
            height_m: input.height_m ?? null,
            dimensions_text: input.dimensions_text ?? null,
          });
        }
        row.packages = packages;
      } else if (action === "dispatch") {
        state.dispatchBodies.push(body);
        row.status = "DISPATCHED";
        row.is_invoiceable = true;
        row.carrier = body.carrier ?? null;
        row.tracking_number = body.tracking_number ?? null;
        row.dispatch_date = body.dispatch_date ?? null;
        row.journal_entry_id = JOURNAL_ID;
        row.stock_document_id = "00000000-0000-0000-0000-000000007002";
        row.dispatched_at = "2026-12-14T09:00:00Z";
        row.dispatched_by = "MSBUK1";
        for (const line of lines) {
          line.quantity_shipped =
            line.quantity_picked ?? line.quantity_allocated;
          const alloc = state.allocations.find(
            (item) => item.id === line.sales_order_allocation_id,
          );
          if (alloc) alloc.state = "FULFILLED";
        }
        row.charges = [
          {
            id: "00000000-0000-0000-0000-000000004301",
            line_number: 1,
            charge_definition_id: CHARGE_DEF_ID,
            definition_code: "FR-OUT",
            definition_name: "Outbound freight",
            side: "SALES",
            basis: "FLAT",
            applies_per: "FULFILMENT",
            rate: "12.5000",
            basis_quantity: "1.0000",
            amount: "12.50",
            vat_code_id: VAT_ID,
            vat_rate_pct: "20.0000",
            account_role: "SALES_REVENUE",
            source_charge_id: "charge-1",
            source_fulfilment_type: "SALES_ORDER",
            source_fulfilment_id: "SO-20261205-001",
          },
        ];
        const order = orderById(state, String(row.sales_order_id));
        const siblings = state.shipments.filter(
          (item) => item.sales_order_id === row.sales_order_id,
        );
        if (
          order &&
          siblings.length > 0 &&
          siblings.every((item) => item.status === "DISPATCHED")
        ) {
          order.status = 60;
          order.status_label = STATUS_LABELS[60];
          order.version = Number(order.version ?? 4) + 1;
        }
      }
      row.version = Number(row.version ?? 1) + 1;
      row.updated_at = "2026-12-14T09:00:00Z";
      return json(route, row, 200, `"${String(row.version)}"`);
    }

    return route.fallback();
  });
}

async function setup(
  page: Page,
  permissions: string[] = FULL_PERMISSIONS,
) {
  const state = newState();
  await mockSession(page, permissions);
  await mockShared(page, state);
  await mockSalesOrders(page, state);
  await mockAllocations(page, state);
  await mockShipments(page, state);
  void state;
  return state;
}

async function dispatchShipment(
  page: Page,
  shipmentId: string,
  carrier: string,
  tracking: string,
) {
  await page.goto(`/sales/shipments/${shipmentId}`);
  await page.getByLabel("Carrier", { exact: true }).fill(carrier);
  await page.getByLabel("Tracking number", { exact: true }).fill(tracking);
  await page.getByRole("button", { name: "[ DISPATCH ]" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "DISPATCH SHIPMENT" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "[ DISPATCH ]" }).click();
  await expect(
    page.getByTestId("shipment-status-display"),
  ).toHaveText("DISPATCHED");
}

test("allocation worklist shows shortfalls and allocate posts and refreshes", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto("/sales/allocations");
  await expect(
    page.getByRole("heading", { name: "ALLOCATIONS" }),
  ).toBeVisible();
  await expect(page.getByText("SO-20261205-001")).toBeVisible();
  await page
    .getByRole("link", { name: "Open allocations for SO-20261205-001" })
    .click();
  await expect(page).toHaveURL(new RegExp(`/sales/allocations/${SO_A_ID}$`));
  await page.getByTestId("allocations-reservations-toggle").click();
  await expect(page.getByText("A-01-01").first()).toBeVisible();
  await expect(page.getByText("LOT-1001").first()).toBeVisible();
  await expect(page.getByText("Partially allocated").first()).toBeVisible();
  await expect(page.getByTestId(`line-shortfall-2`)).toContainText("Short 4");
  await expect(
    page.getByTestId(`stock-figures-${LINE_1_ID}`),
  ).toContainText("On hand 20");
  await expect(
    page.getByTestId(`stock-figures-${LINE_1_ID}`),
  ).toContainText("Available 14");
  // A fulfilled allocation cannot be released: no button for its row.
  await expect(
    page.getByRole("button", {
      name: "Release allocation on line 1 at A-01-02",
    }),
  ).toHaveCount(0);

  await page.getByRole("button", { name: "Allocate", exact: true }).click();
  await expect(page.getByTestId("allocation-run-results")).toContainText(
    "shortfall 3 on line 2",
  );
  await expect.poll(() => state.allocateBodies.length).toBe(1);
  await expect.poll(() =>
    state.allocations.some(
      (row) =>
        row.sales_order_id === SO_A_ID &&
        row.line_number === 2 &&
        row.state === "ACTIVE" &&
        row.quantity === "1.0000",
    ),
  ).toBe(true);
});

test("ATP-01 order verdict strip counts fully allocated, partly and short lines and total short units", async ({
  page,
}) => {
  const state = await setup(page);
  const order = state.orders.find((row) => row.id === SO_A_ID);
  const lines = order?.lines as MockRecord[];
  lines.push(
    soLine(
      "00000000-0000-0000-0000-000000002099",
      3,
      "5.0000",
      "5.0000",
      WAREHOUSE_MAIN_ID,
    ),
  );
  await page.goto(`/sales/allocations/${SO_A_ID}`);
  await expect(page.getByTestId("allocation-verdict")).toBeVisible();
  await expect(page.getByTestId("allocation-verdict-counts")).toHaveText(
    "Fully allocated 1 · Partly 1 · Short 1 (short 8 units)",
  );
  await expect(page.getByTestId("allocation-required-date")).toHaveText(
    "Required date 2026-12-20",
  );
  // The verdict comes from the same line figures the table shows.
  await expect(page.getByTestId("line-state-1")).toContainText(
    "Partially allocated",
  );
  await expect(page.getByTestId("line-state-2")).toContainText("Unallocated");
  await expect(page.getByTestId("line-state-3")).toContainText(
    "Fully allocated",
  );
  await expect(page.getByTestId("line-shortfall-1")).toContainText("Short 4");
  await expect(page.getByTestId("line-shortfall-2")).toContainText("Short 4");
  await expect(page.getByTestId("line-shortfall-3")).toHaveCount(0);
  if (process.env.SCREENSHOT_DIR) {
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/01-allocation-screen.png`,
      fullPage: true,
    });
  }
});

test("ATP-02 a fully fulfilled line reads as fulfilled, never unallocated", async ({
  page,
}) => {
  const state = await setup(page);
  const order = state.orders.find((row) => row.id === SO_A_ID);
  const lines = order?.lines as MockRecord[];
  lines[0].quantity_allocated = "0.0000";
  lines[0].quantity_fulfilled = "10.0000";
  lines[1].quantity_allocated = "0.0000";
  lines[1].quantity_closed = "4.0000";
  await page.goto(`/sales/allocations/${SO_A_ID}`);
  const line1State = page.getByTestId("line-state-1");
  await expect(line1State.locator(".status-pill")).toContainText("Fulfilled");
  await expect(line1State.locator(".status-pill")).toHaveClass(/is-success/);
  // Closed short without fulfilment reads as closed, not unallocated.
  const line2State = page.getByTestId("line-state-2");
  await expect(line2State.locator(".status-pill")).toContainText("Closed");
  const lineSummary = page.getByTestId("allocation-line-summary");
  await expect(
    lineSummary.getByText("Unallocated", { exact: true }),
  ).toHaveCount(0);
});

test("allocation screen shows pills, red shortfall, progress bars, product names and renamed stock figures", async ({
  page,
}) => {
  await setup(page);
  await page.goto(`/sales/allocations/${SO_A_ID}`);
  const line1State = page.getByTestId("line-state-1");
  await expect(line1State.locator(".status-pill")).toHaveClass(/is-warning/);
  await expect(line1State.locator(".status-pill")).toContainText(
    "Partially allocated",
  );
  const line2State = page.getByTestId("line-state-2");
  await expect(line2State.locator(".status-pill")).toHaveClass(/is-muted/);
  await expect(line2State.locator(".status-pill")).toContainText("Unallocated");

  const shortfall = page.getByTestId("line-shortfall-1");
  await expect(shortfall.locator(".status-pill")).toHaveClass(/is-danger/);
  await expect(shortfall).toContainText("Short 4");

  await expect(page.getByTestId("line-progress-1")).toHaveAttribute(
    "role",
    "progressbar",
  );
  await expect(page.getByTestId("line-progress-1")).toHaveAttribute(
    "aria-valuenow",
    "60",
  );
  await expect(page.getByTestId("line-progress-2")).toHaveAttribute(
    "aria-valuenow",
    "0",
  );
  await expect(page.getByTestId(`line-product-${LINE_1_ID}`)).toContainText(
    "Stock Widget",
  );
  const stock = page.getByTestId(`stock-figures-${LINE_1_ID}`);
  await expect(stock).toContainText("On hand 20");
  await expect(stock).toContainText("Reserved (all orders) 6");
  await expect(stock).toContainText("Available 14");
  await expect(stock).not.toContainText("Allocated 6");
});

test("allocation screen leads with the line table and collapses reservations and shipments below", async ({
  page,
}) => {
  await setup(page);
  await page.goto(`/sales/allocations/${SO_A_ID}`);
  const lineSummary = page.getByTestId("allocation-line-summary");
  const reservations = page.getByTestId("allocations-reservations-section");
  const shipments = page.getByTestId("allocations-shipments-section");
  await expect(lineSummary).toBeVisible();
  await expect(reservations).toBeVisible();
  await expect(shipments).toBeVisible();
  await expect(reservations).toHaveJSProperty("open", false);
  await expect(shipments).toHaveJSProperty("open", false);
  await expect(page.getByText("A-01-01").first()).toBeHidden();
  await expect(
    page.getByRole("link", { name: "Open shipment SHP-20261210-001" }),
  ).toBeHidden();
  const lineBox = await lineSummary.boundingBox();
  const reservationsBox = await reservations.boundingBox();
  expect(lineBox).not.toBeNull();
  expect(reservationsBox).not.toBeNull();
  expect(lineBox!.y).toBeLessThan(reservationsBox!.y);

  await page.getByTestId("allocations-reservations-toggle").click();
  await expect(reservations).toHaveJSProperty("open", true);
  await expect(page.getByText("A-01-01").first()).toBeVisible();
  await page.getByTestId("allocations-shipments-toggle").click();
  await expect(shipments).toHaveJSProperty("open", true);
  await expect(
    page.getByRole("link", { name: "Open shipment SHP-20261210-001" }),
  ).toBeVisible();
});

test("allocation worklist shows a shortfall indicator per order without opening it", async ({
  page,
}) => {
  await setup(page);
  await page.goto("/sales/allocations");
  await expect(
    page.getByRole("heading", { name: "ALLOCATIONS" }),
  ).toBeVisible();
  await expect(page.getByText("SO-20261205-001")).toBeVisible();
  const shortPill = page.getByTestId(`worklist-shortfall-${SO_A_ID}`);
  await expect(shortPill).toBeVisible();
  await expect(shortPill.locator(".status-pill")).toHaveClass(/is-danger/);
  await expect(shortPill).toContainText("Short 8 units");
  // Fully covered orders show no shortfall pill.
  await expect(page.getByTestId(`worklist-shortfall-${SO_B_ID}`)).toHaveCount(
    0,
  );
  await expect(page.getByTestId(`worklist-shortfall-${SO_D_ID}`)).toHaveCount(
    0,
  );
  if (process.env.SCREENSHOT_DIR) {
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/02-allocation-worklist.png`,
      fullPage: true,
    });
  }
});

test("release flow releases an active allocation back to available", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/sales/allocations/${SO_A_ID}`);
  await page.getByTestId("allocations-reservations-toggle").click();
  const releaseButton = page.getByRole("button", {
    name: "Release allocation on line 1 at A-01-01",
  });
  await expect(releaseButton).toBeVisible();
  await releaseButton.click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "RELEASE ALLOCATION" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Release" }).click();
  await expect.poll(() => state.releaseIds).toContain(ALLOC_A1_ID);
  await expect(releaseButton).toHaveCount(0);
});

test("allocation, pick and dispatch actions are permission gated", async ({
  page,
}) => {
  await setup(page, VIEW_ONLY_PERMISSIONS);
  await page.goto(`/sales/allocations/${SO_A_ID}`);
  await page.getByTestId("allocations-reservations-toggle").click();
  await expect(page.getByText("A-01-01").first()).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Allocate", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Release" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Create shipment" }),
  ).toHaveCount(0);

  await page.goto(`/sales/shipments/${SHP_1_ID}`);
  await expect(page.getByText("SHP-20261210-001").first()).toBeVisible();
  await expect(
    page.getByRole("button", { name: "[ RECORD PICK ]" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "[ ADD PACKAGE ]" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "[ DISPATCH ]" }),
  ).toHaveCount(0);
  await expect(page.getByText("warehouse:pick:execute").first()).toBeVisible();
});

test("create shipment from allocations makes one shipment per warehouse", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/sales/allocations/${SO_D_ID}`);
  await page.getByRole("button", { name: "Create shipment" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "CREATE SHIPMENT" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Create shipment" }).click();
  const created = page.getByTestId("created-shipments");
  await expect(created).toBeVisible();
  await expect(created.getByRole("link")).toHaveCount(2);
  await expect(created).toContainText("SHP-20261214-101");
  await expect(created).toContainText("SHP-20261214-102");
  await expect.poll(() =>
    state.shipments.filter((row) => row.sales_order_id === SO_D_ID).length,
  ).toBe(2);
});

test("pick with a short pick needs a reason and records the barcode", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/sales/shipments/${SHP_1_ID}`);
  await expect(
    page.getByTestId(`pick-group-${SHP_LINE_1_ID}`),
  ).toContainText("A-01-01");
  await expect(
    page.getByTestId(`pick-group-${SHP_LINE_1_ID}`),
  ).toContainText("LOT-1001");
  await page
    .getByLabel("Picked quantity for STK-001 line 1")
    .fill("4");
  await page.getByLabel("Barcode for STK-001 line 1").fill("BC-9001");
  await page.getByRole("button", { name: "[ RECORD PICK ]" }).click();
  await expect(page.getByText("SHORT-PICK REASON REQUIRED")).toBeVisible();
  expect(state.pickBodies).toHaveLength(0);

  await page
    .getByLabel("Short-pick reason for STK-001 line 1")
    .fill("BIN EMPTY");
  await page.getByRole("button", { name: "[ RECORD PICK ]" }).click();
  await expect.poll(() => state.pickBodies.length).toBe(1);
  const body = state.pickBodies[0];
  const lines = body.lines as MockRecord[];
  expect(lines[0].quantity_picked).toBe("4");
  expect(lines[0].short_pick_reason).toBe("BIN EMPTY");
  expect(lines[0].barcode).toBe("BC-9001");
  await expect(page.getByText("BIN EMPTY").first()).toBeVisible();
});

test("pack station adds a package and offers the label download", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/sales/shipments/${SHP_1_ID}`);
  await expect(
    page.getByRole("button", {
      name: "Download package label for package 1",
    }),
  ).toBeVisible();
  await page.getByLabel("Package weight kg").fill("2.5000");
  await page.getByLabel("Package length m").fill("0.4000");
  await page.getByLabel("Package width m").fill("0.3000");
  await page.getByLabel("Package height m").fill("0.2000");
  await page.getByRole("button", { name: "[ ADD PACKAGE ]" }).click();
  await expect.poll(() => state.packageBodies.length).toBe(1);
  await expect(
    page.getByRole("button", {
      name: "Download package label for package 2",
    }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Download package label for package 2" })
    .click();
  await expect.poll(() => state.pdfPackageIds.length).toBe(1);
  expect(state.pdfPackageIds[0]).not.toBe(PKG_1_ID);
});

test("dispatch records carrier and tracking and flips invoiceable with the COGS journal", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/sales/shipments/${SHP_1_ID}`);
  await expect(page.getByTestId("shipment-invoiceable-display")).toHaveText(
    "NO",
  );
  await page.getByLabel("Carrier", { exact: true }).fill("DPD");
  await page.getByLabel("Tracking number", { exact: true }).fill("TRK-999");
  await page.getByRole("button", { name: "[ DISPATCH ]" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "DISPATCH SHIPMENT" }),
  ).toBeVisible();
  await expect(dialog).toContainText("TRK-999");
  await dialog.getByRole("button", { name: "[ DISPATCH ]" }).click();

  await expect(page.getByTestId("shipment-status-display")).toHaveText(
    "DISPATCHED",
  );
  await expect.poll(() => state.dispatchBodies.length).toBe(1);
  expect(state.dispatchBodies[0].carrier).toBe("DPD");
  expect(state.dispatchBodies[0].tracking_number).toBe("TRK-999");
  expect(String(state.dispatchBodies[0].dispatch_date)).toMatch(
    /^\d{4}-\d{2}-\d{2}$/,
  );
  await expect(page.getByTestId("shipment-carrier-display")).toHaveText("DPD");
  await expect(page.getByTestId("shipment-tracking-display")).toHaveText(
    "TRK-999",
  );
  await expect(page.getByTestId("shipment-invoiceable-display")).toHaveText(
    "YES",
  );
  await expect(page.getByTestId("shipment-cogs-journal")).toContainText(
    JOURNAL_NUMBER,
  );
  await expect(page.getByText("Outbound freight")).toBeVisible();
  await expect(page.getByText("£12.50").first()).toBeVisible();
  await expect(
    page.getByRole("button", { name: "[ DISPATCH ]" }),
  ).toHaveCount(0);
});

test("the sales order reaches Shipped only when every shipment is dispatched", async ({
  page,
}) => {
  await setup(page);
  await dispatchShipment(page, SHP_B1_ID, "TNT", "TRK-B1");
  await page.goto(`/sales/allocations/${SO_B_ID}`);
  await expect(page.locator(".page-sub")).toContainText("Allocated");

  await dispatchShipment(page, SHP_B2_ID, "TNT", "TRK-B2");
  await page.goto(`/sales/allocations/${SO_B_ID}`);
  await expect(page.locator(".page-sub")).toContainText("Shipped");
});

test("shipments list shows invoiceable state and opens a shipment", async ({
  page,
}) => {
  await setup(page);
  await page.goto("/sales/shipments");
  await expect(page.getByText("SHP-20261210-001")).toBeVisible();
  await expect(page.getByText("SO-20261205-001")).toBeVisible();
  await expect(
    page.getByTestId(`shipment-invoiceable-${SHP_1_ID}`),
  ).toContainText("Not invoiceable");
  await page
    .getByRole("link", { name: "Open shipment SHP-20261210-001" })
    .click();
  await expect(page).toHaveURL(
    new RegExp(`/sales/shipments/${SHP_1_ID}$`),
  );
  await expect(
    page.getByRole("heading", { name: "SHIPMENT LINES" }),
  ).toBeVisible();
});

test("sales order detail shows allocations and linked shipments", async ({
  page,
}) => {
  await setup(page);
  await page.goto(`/sales/sales-orders/${SO_A_ID}`);
  await expect(
    page.getByRole("heading", { name: "Allocations" }),
  ).toBeVisible();
  await page.getByTestId("allocations-reservations-toggle").click();
  await expect(page.getByText("A-01-01").first()).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Allocate", exact: true }),
  ).toBeVisible();
  await page.getByTestId("allocations-shipments-toggle").click();
  await expect(
    page.getByRole("link", { name: "Open shipment SHP-20261210-001" }),
  ).toBeVisible();
});

test("allocation and shipment routes are guarded by their scopes", async ({
  page,
}) => {
  await setup(page, ["dashboard:view"]);
  await page.goto("/sales/allocations");
  await page.waitForURL(/\/denied/);
  await expect(
    page.getByRole("heading", { name: "ACCESS DENIED" }),
  ).toBeVisible();
  await expect(page.getByText("sales:allocation:view")).toBeVisible();

  await page.goto("/sales/shipments");
  await page.waitForURL(/\/denied/);
  await expect(page.getByText("sales:shipment:view")).toBeVisible();
});
