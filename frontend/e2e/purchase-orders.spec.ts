import { expect, test, type Page, type Route } from "@playwright/test";

import { mockIncoterms } from "./incoterms";

import type { AuthUser } from "../src/features/auth/auth-adapter";
import { overlappingCells } from "./column-overlap";

const SUPPLIER_NORTH_ID = "00000000-0000-0000-0000-000000000101";
const SUPPLIER_HYDRA_ID = "00000000-0000-0000-0000-000000000102";
const SUPPLIER_STEEL_ID = "00000000-0000-0000-0000-000000000103";
const SUPPLIER_BEAR_ID = "00000000-0000-0000-0000-000000000104";
const SUPPLIER_PACK_ID = "00000000-0000-0000-0000-000000000105";
const TERM_30_ID = "00000000-0000-0000-0000-000000000201";
const TERM_14_ID = "00000000-0000-0000-0000-000000000202";
const PRODUCT_ID = "00000000-0000-0000-0000-000000000301";
const LONG_PRODUCT_ID = "00000000-0000-0000-0000-000000000399";
const LONG_SKU = "STK-LONG-20CHARS-X99";
const VAT_ID = "00000000-0000-0000-0000-000000000501";
const CHARGE_DEF_ID = "00000000-0000-0000-0000-000000000403";
const WAREHOUSE_MAIN_ID = "00000000-0000-0000-0000-000000005001";
const WAREHOUSE_NORTH_ID = "00000000-0000-0000-0000-000000005002";
const WAREHOUSE_SOUTH_ID = "00000000-0000-0000-0000-000000005003";
const UOM_EA_ID = "00000000-0000-0000-0000-000000000801";
const DIMENSION_ID = "00000000-0000-0000-0000-000000000901";
const DIMENSION_VALUE_OPS_ID = "00000000-0000-0000-0000-000000000902";
const DIMENSION_VALUE_FIN_ID = "00000000-0000-0000-0000-000000000903";

const ORDER_A_ID = "00000000-0000-0000-0000-000000001001";
const ORDER_B_ID = "00000000-0000-0000-0000-000000001002";
const ORDER_C_ID = "00000000-0000-0000-0000-000000001003";
const ORDER_D_ID = "00000000-0000-0000-0000-000000001004";
const ORDER_E_ID = "00000000-0000-0000-0000-000000001005";
const ORDER_F_ID = "00000000-0000-0000-0000-000000001006";
const ORDER_G_ID = "00000000-0000-0000-0000-000000001007";
const ORDER_H_ID = "00000000-0000-0000-0000-000000001008";
const ORDER_I_ID = "00000000-0000-0000-0000-000000001009";
const ORDER_J_ID = "00000000-0000-0000-0000-000000001010";

const FULL_PERMISSIONS = [
  "dashboard:view",
  "purchasing:order:view",
  "purchasing:order:create",
  "purchasing:order:edit",
  "purchasing:order:confirm",
  "purchasing:order:cancel",
  "purchasing:order:close",
  "charges:override",
  "accounting:dimension:override",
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
    density: user.density,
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
  return {
    error: { code, message, details: null, request_id: "test-req" },
  };
}

// ---------------------------------------------------------------------------
// Master rows
// ---------------------------------------------------------------------------

const SUPPLIERS = [
  {
    id: SUPPLIER_NORTH_ID,
    code: "NW-001",
    name: "Northwind Components",
    is_active: true,
    payment_term_id: TERM_30_ID,
    vat_registration_number: "GB100200300",
    incoterm_code: "DAP",
    incoterm_version: "2020",
    incoterm_location: "Crewe",
    tax_status: null,
    vat_code_id: VAT_ID,
    currency: "GBP",
    email: "orders@northwind.example",
    phone: "0113 496 0000",
    lead_time_days: 7,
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
  },
  {
    id: SUPPLIER_HYDRA_ID,
    code: "HYD-002",
    name: "HydraFlow Ltd",
    is_active: true,
    payment_term_id: TERM_14_ID,
    vat_registration_number: null,
    tax_status: null,
    vat_code_id: VAT_ID,
    currency: "GBP",
    email: "sales@hydraflow.example",
    phone: "0161 496 0000",
    lead_time_days: 5,
    has_bank_details: false,
    account_number_masked: null,
    address_line1: "Pier 9",
    address_line2: null,
    city: "Manchester",
    county: null,
    postcode: "M1 1AA",
    country_code: "GB",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: SUPPLIER_STEEL_ID,
    code: "STL-003",
    name: "SteelCore Metals",
    is_active: true,
    payment_term_id: null,
    vat_registration_number: null,
    tax_status: null,
    vat_code_id: VAT_ID,
    currency: "GBP",
    email: null,
    phone: null,
    lead_time_days: 9,
    has_bank_details: false,
    account_number_masked: null,
    address_line1: null,
    address_line2: null,
    city: "Sheffield",
    county: null,
    postcode: "S1 1AA",
    country_code: "GB",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: SUPPLIER_BEAR_ID,
    code: "BEA-004",
    name: "BearingWorks",
    is_active: true,
    payment_term_id: TERM_30_ID,
    vat_registration_number: null,
    tax_status: null,
    vat_code_id: VAT_ID,
    currency: "GBP",
    email: null,
    phone: null,
    lead_time_days: 3,
    has_bank_details: false,
    account_number_masked: null,
    address_line1: null,
    address_line2: null,
    city: "Birmingham",
    county: null,
    postcode: "B1 1AA",
    country_code: "GB",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: SUPPLIER_PACK_ID,
    code: "PAK-005",
    name: "PackRight Supplies",
    is_active: true,
    payment_term_id: null,
    vat_registration_number: null,
    tax_status: null,
    vat_code_id: VAT_ID,
    currency: "GBP",
    email: null,
    phone: null,
    lead_time_days: 2,
    has_bank_details: false,
    account_number_masked: null,
    address_line1: null,
    address_line2: null,
    city: "Leicester",
    county: null,
    postcode: "LE1 1AA",
    country_code: "GB",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const WAREHOUSES = [
  {
    id: WAREHOUSE_MAIN_ID,
    code: "MAIN",
    name: "Main Warehouse",
    address: null,
    goods_in_instructions: "Deliveries 08:00 to 15:00, book a slot",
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
  {
    id: WAREHOUSE_SOUTH_ID,
    code: "SOUTH",
    name: "South Warehouse",
    address: null,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const PRODUCT = {
  id: PRODUCT_ID,
  sku: "FG-001-01",
  description: "Industrial Bearing 6204",
  category_code: "BEA",
  category_name: "Bearings",
  type_code: "FIN",
  type_name: "Finished",
  uom_id: UOM_EA_ID,
  retail_price: "6.95",
  wac: "4.8200",
  lead_time_days: 7,
  net_weight_kg: "0.120",
  gross_weight_kg: "0.150",
  unit_volume_m3: "0.001",
  lot_tracked: false,
  lot_policy: null,
  serial_tracked: false,
  sales_uom_id: null,
  sales_uom_conversion: null,
  vat_code_id: VAT_ID,
  expiry_tracked: false,
  default_supplier_id: SUPPLIER_NORTH_ID,
  is_active: true,
  version: 3,
  created_by: "MSBUK1",
  updated_by: "MSBUK1",
  created_at: "2026-01-02T09:00:00Z",
  updated_at: "2026-01-03T14:22:00Z",
};

const LONG_PRODUCT = {
  ...PRODUCT,
  id: LONG_PRODUCT_ID,
  sku: LONG_SKU,
  description: "Long SKU Bearing",
};

const VAT_CODE = {
  id: VAT_ID,
  code: "STD",
  name: "Standard",
  category: "standard",
  output_account_id: null,
  input_account_id: null,
  is_active: true,
  applies_to: "BOTH",
  rates: [
    {
      id: "00000000-0000-0000-0000-000000000502",
      rate_pct: "20.0000",
      valid_from: null,
      valid_to: null,
    },
  ],
};

const LONG_VAT_CODE = {
  ...VAT_CODE,
  id: "00000000-0000-0000-0000-000000000599",
  code: "STANDARD",
};

const CHARGE_DEF = {
  id: CHARGE_DEF_ID,
  code: "FR-IN",
  description: "Inbound freight",
  side: "PURCHASE",
  basis: "FLAT",
  applies_per: "ORDER",
  rate: "5.0000",
  vat_code_id: VAT_ID,
  account_role: "FREIGHT_IN",
  valid_from: "2026-01-01",
  valid_to: null,
  is_active: true,
  version: 1,
  created_by: "MSBUK1",
  updated_by: "MSBUK1",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

async function mockShared(page: Page) {
  await page.route("**/api/v1/suppliers**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET" && url.pathname === "/api/v1/suppliers") {
      return json(route, JSON.parse(pagePayload(SUPPLIERS)));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/payment-terms**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET" && url.pathname === "/api/v1/payment-terms") {
      return json(
        route,
        JSON.parse(
          pagePayload([
            { id: TERM_30_ID, code: "NET30", name: "Net 30", days: 30, valid_from: null, valid_to: null, is_active: true, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" },
            { id: TERM_14_ID, code: "NET14", name: "Net 14", days: 14, valid_from: null, valid_to: null, is_active: true, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" },
          ]),
        ),
      );
    }
    return route.fallback();
  });
  await page.route("**/api/v1/warehouses**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET" && url.pathname === "/api/v1/warehouses") {
      return json(route, JSON.parse(pagePayload(WAREHOUSES)));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/products**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/products") {
      return json(route, JSON.parse(pagePayload([PRODUCT, LONG_PRODUCT])));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/purchase-pricing/preview", async (route) => {
    const body = route.request().postDataJSON() as {
      supplier_id: string;
      product_ids: string[];
      order_date?: string;
    };
    const price = foundPrice(body.supplier_id);
    return json(
      route,
      body.product_ids.map((product_id) => ({
        product_id,
        unit_cost: price?.unit_cost ?? null,
        price_source: price?.price_source ?? null,
        source_order_number: price?.source_order_number ?? null,
        source_order_date: price?.source_order_number ? "2026-11-01" : null,
        ...supplierDetails(body.supplier_id),
        ...supplierMinimums(body.supplier_id),
        expected_date: leadTimeDate(body.order_date),
      })),
    );
  });
  await page.route("**/api/v1/uoms**", async (route) => {
    if (route.request().method() === "GET") {
      return json(
        route,
        JSON.parse(
          pagePayload([
            { id: UOM_EA_ID, code: "EA", description: "Each", precision: 4, base_uom_id: null, conversion_factor: null, is_active: true, version: 1, created_by: "MSBUK1", updated_by: "MSBUK1", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" },
          ]),
        ),
      );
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
      const side = url.searchParams.get("side");
      const rows = side ? [CHARGE_DEF].filter((row) => row.side === side) : [CHARGE_DEF];
      return json(route, JSON.parse(pagePayload(rows)));
    }
    if (request.method() === "POST" && url.pathname === "/api/v1/charge-definitions/calculate") {
      const body = request.postDataJSON() as Record<string, unknown>;
      return json(route, {
        definition_id: body.definition_id,
        basis_quantity: "1.0000",
        amount: "5.00",
        vat_code_id: VAT_ID,
        vat_rate_pct: "20.0000",
        account_id: "00000000-0000-0000-0000-000000001201",
        account_code: "6200",
        account_name: "Freight In",
        account_role: "FREIGHT_IN",
        source: "RULE_CHARGE_DEFINITION",
        rule_id: null,
        trace: [],
      });
    }
    return route.fallback();
  });
  await page.route("**/api/v1/dimensions**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/dimensions") {
      return json(
        route,
        JSON.parse(
          pagePayload([
            { id: DIMENSION_ID, code: "DEPT", name: "Department", required_for: "NONE", default_value_id: null, is_active: true },
          ]),
        ),
      );
    }
    const valuesMatch = url.pathname.match(
      /^\/api\/v1\/dimensions\/([^/]+)\/values$/,
    );
    if (request.method() === "GET" && valuesMatch) {
      return json(
        route,
        JSON.parse(
          pagePayload([
            { id: DIMENSION_VALUE_OPS_ID, dimension_id: DIMENSION_ID, code: "OPS", name: "Operations", is_active: true },
            { id: DIMENSION_VALUE_FIN_ID, dimension_id: DIMENSION_ID, code: "FIN", name: "Finance", is_active: true },
          ]),
        ),
      );
    }
    if (request.method() === "POST" && url.pathname === "/api/v1/dimensions/resolve") {
      return json(route, { value_id: null, value_code: null, source: "NONE" });
    }
    return route.fallback();
  });
  await page.route("**/api/v1/dimension-defaults**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET") {
      return json(route, {
        owner_type: url.searchParams.get("owner_type"),
        owner_id: url.searchParams.get("owner_id"),
        defaults: [],
      });
    }
    return route.fallback();
  });
  await page.route("**/api/v1/records/**", async (route) => {
    const url = new URL(route.request().url());
    if (
      route.request().method() === "GET" &&
      /^\/api\/v1\/records\/[^/]+\/[^/]+\/attachments$/.test(url.pathname)
    ) {
      return json(route, JSON.parse(pagePayload([])));
    }
    return route.fallback();
  });
}

// ---------------------------------------------------------------------------
// Stateful purchase-order mock (shapes mirror backend schemas.py)
// ---------------------------------------------------------------------------

type MockRecord = Record<string, unknown>;

const STATUS_LABELS: Record<number, string> = {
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

function supplierById(id: string) {
  return SUPPLIERS.find((row) => row.id === id);
}

function warehouseById(id: string) {
  return WAREHOUSES.find((row) => row.id === id);
}

interface LineInput {
  id?: string | null;
  product_id: string;
  quantity: string;
  unit_cost?: string | null;
  price_source?: string | null;
  supplier_id?: unknown;
  discount_percent?: string;
  expected_date?: string | null;
  dimensions?: Record<string, string> | null;
}

let mockLineCounter = 0;

/** What the server finds: an agreed price, a last purchase, or nothing. */
function foundPrice(supplierId: unknown) {
  if (supplierId === SUPPLIER_NORTH_ID) {
    return { unit_cost: "4.8200", price_source: "SUPPLIER_ITEM", source_order_number: null };
  }
  if (supplierId === SUPPLIER_HYDRA_ID) {
    return {
      unit_cost: "5.1000",
      price_source: "LAST_PURCHASE",
      source_order_number: "PO-20261101-004",
    };
  }
  return null;
}

/** What the supplier item gives a line besides its price (SIT-05). */
function supplierDetails(supplierId: unknown) {
  const known = supplierId === SUPPLIER_NORTH_ID;
  return {
    supplier_part_number: known ? "NW-6204" : null,
    incoterm_code: known ? "FCA" : null,
    incoterm_version: known ? "2020" : null,
    incoterm_location: known ? "Shanghai" : null,
  };
}

function supplierMinimums(supplierId: unknown) {
  const known = supplierId === SUPPLIER_NORTH_ID;
  return { moq: known ? "50.0000" : null, order_multiple: known ? "20.0000" : null };
}

/** Every supplier here takes ten days. */
function leadTimeDate(orderDate: unknown): string {
  const due = new Date(`${String(orderDate ?? todayISO())}T00:00:00Z`);
  due.setUTCDate(due.getUTCDate() + 10);
  return due.toISOString().slice(0, 10);
}

/** Settles a sent line's price as the server does: typed, kept or found. */
function pricedLine(input: LineInput, supplierId: unknown, saved: MockRecord[] = []): LineInput {
  const old = saved.find((line) => line.id === input.id);
  input = {
    ...input,
    supplier_id: supplierId,
    expected_date: input.expected_date ?? leadTimeDate(null),
  };
  if (input.unit_cost) {
    const same = old && Number(old.unit_cost) === Number(input.unit_cost);
    return { ...input, price_source: same ? (old.price_source as string | null) : "TYPED" };
  }
  if (old && input.unit_cost === undefined) {
    return {
      ...input,
      unit_cost: String(old.unit_cost),
      price_source: old.price_source as string | null,
    };
  }
  const found = foundPrice(supplierId);
  return { ...input, unit_cost: found?.unit_cost ?? null, price_source: found?.price_source };
}

function computeLine(input: LineInput, lineNumber: number): MockRecord {
  mockLineCounter += 1;
  const qty = Number(input.quantity);
  const cost = Number(input.unit_cost);
  const disc = Number(input.discount_percent ?? "0");
  const net = round2(qty * cost * (1 - disc / 100));
  const vat = round2(net * 0.2);
  const dimensions = input.dimensions ?? {};
  const dimensionList = Object.entries(dimensions).map(([dimension_id, value_id]) => ({
    dimension_id,
    value_id,
    dimension_code: "DEPT",
    value_code: "OPS",
  }));
  return {
    ...supplierDetails(input.supplier_id),
    id:
      input.id ??
      `00000000-0000-0000-0000-0000000020${String(mockLineCounter).padStart(2, "0")}`,
    line_number: lineNumber,
    product_id: PRODUCT_ID,
    product_sku: PRODUCT.sku,
    product_description: PRODUCT.description,
    product_type_code: PRODUCT.type_code,
    uom_id: UOM_EA_ID,
    uom_code: "EA",
    gross_weight_kg: "0.150",
    unit_volume_m3: "0.001",
    quantity: qty.toFixed(4),
    unit_cost: cost.toFixed(4),
    price_source: input.price_source ?? null,
    discount_percent: disc.toFixed(4),
    expected_date: input.expected_date ?? null,
    vat_code_id: VAT_ID,
    vat_rate_pct: "20.0000",
    net_amount: money(net),
    vat_amount: money(vat),
    gross_amount: money(net + vat),
    quantity_received: "0.0000",
    quantity_closed: "0.0000",
    closed_by: null,
    closed_at: null,
    close_reason: null,
    dimensions: dimensionList.length > 0 ? dimensionList : [],
    source_document_type: null,
    source_document_id: null,
    source_line_id: null,
  };
}

function computeCharge(input: {
  charge_definition_id: string;
  override_amount?: string | null;
  override_reason?: string | null;
  is_overridden?: boolean | null;
}, lineNumber: number): MockRecord {
  const amount = 5;
  const effective = input.override_amount ? Number(input.override_amount) : amount;
  const vat = round2(effective * 0.2);
  return {
    id: `00000000-0000-0000-0000-0000000030${String(lineNumber).padStart(2, "0")}`,
    line_number: lineNumber,
    charge_definition_id: CHARGE_DEF_ID,
    definition_code: CHARGE_DEF.code,
    definition_name: CHARGE_DEF.description,
    side: "PURCHASE",
    basis: "FLAT",
    applies_per: "ORDER",
    rate: "5.0000",
    basis_quantity: "1.0000",
    amount: money(amount),
    vat_code_id: VAT_ID,
    vat_rate_pct: "20.0000",
    account_role: "FREIGHT_IN",
    resolved_account_id: "00000000-0000-0000-0000-000000001201",
    determination_rule_id: null,
    override_amount: input.override_amount ?? null,
    override_reason: input.override_reason ?? null,
    override_by: input.is_overridden ? "MSBUK1" : null,
    override_at: input.is_overridden ? "2026-12-10T09:00:00Z" : null,
    is_overridden: Boolean(input.is_overridden),
    effective_amount: money(effective),
    vat_amount: money(vat),
    gross_amount: money(effective + vat),
  };
}

function totalsOf(lines: MockRecord[], charges: MockRecord[]) {
  const sum = (rows: MockRecord[], key: string) =>
    money(rows.reduce((acc, row) => acc + Number(row[key] ?? 0), 0));
  const lineNet = sum(lines, "net_amount");
  const lineVat = sum(lines, "vat_amount");
  const chargeNet = sum(charges, "effective_amount");
  const chargeVat = sum(charges, "vat_amount");
  return {
    line_net_total: lineNet,
    line_vat_total: lineVat,
    charge_net_total: chargeNet,
    charge_vat_total: chargeVat,
    grand_total: money(
      Number(lineNet) + Number(lineVat) + Number(chargeNet) + Number(chargeVat),
    ),
  };
}

interface SeedOptions {
  id: string;
  number: string;
  status: number;
  supplierId: string;
  warehouseId: string;
  orderDate: string;
  expected: string;
  qty: string;
  cost: string;
  receivedPct?: string;
  reference?: string;
}

function seedOrder(opts: SeedOptions): MockRecord {
  const supplier = supplierById(opts.supplierId);
  const warehouse = warehouseById(opts.warehouseId);
  const line = computeLine(
    {
      product_id: PRODUCT_ID,
      quantity: opts.qty,
      unit_cost: opts.cost,
      discount_percent: "0",
      expected_date: opts.expected,
    },
    1,
  );
  const totals = totalsOf([line], []);
  return {
    id: opts.id,
    document_type: "PURCHASE_ORDER",
    document_number: opts.number,
    status: opts.status,
    status_label: STATUS_LABELS[opts.status],
    version: 3,
    currency_code: "GBP",
    supplier_id: supplier?.id ?? null,
    supplier_code: supplier?.code ?? null,
    supplier_name: supplier?.name ?? null,
    supplier_address_line1: supplier?.address_line1 ?? null,
    supplier_address_line2: supplier?.address_line2 ?? null,
    supplier_city: supplier?.city ?? null,
    supplier_county: supplier?.county ?? null,
    supplier_postcode: supplier?.postcode ?? null,
    supplier_country_code: supplier?.country_code ?? null,
    warehouse_id: warehouse?.id ?? null,
    warehouse_code: warehouse?.code ?? null,
    warehouse_name: warehouse?.name ?? null,
    order_date: opts.orderDate,
    payment_term_id: supplier?.payment_term_id ?? null,
    payment_term_code: supplier?.payment_term_id === TERM_30_ID ? "NET30" : null,
    reference: opts.reference ?? null,
    ...totals,
    received_pct: opts.receivedPct ?? "0.00",
    earliest_expected_date: opts.expected,
    confirmed_by: opts.status >= 30 && opts.status !== 99 ? "MSBUK1" : null,
    confirmed_at:
      opts.status >= 30 && opts.status !== 99 ? "2026-12-06T09:00:00Z" : null,
    cancelled_by: opts.status === 99 ? "MSBUK1" : null,
    cancelled_at: opts.status === 99 ? "2026-12-06T10:00:00Z" : null,
    cancel_reason: opts.status === 99 ? "Duplicate order" : null,
    closed_by: opts.status === 90 ? "MSBUK1" : null,
    closed_at: opts.status === 90 ? "2026-12-06T11:00:00Z" : null,
    created_by: "MSBUK1",
    created_at: "2026-12-05T08:00:00Z",
    updated_at: "2026-12-06T09:00:00Z",
    lines: [line],
    charges: [] as MockRecord[],
  };
}

interface PoMockState {
  orders: MockRecord[];
  createdCount: number;
  createBodies: Array<Record<string, unknown>>;
  patchRequests: Array<{ body: Record<string, unknown>; ifMatch: string | undefined }>;
  exportBodies: Array<Record<string, unknown>>;
  cancelBodies: Array<Record<string, unknown>>;
  copyRequests: string[];
  requestLog: string[];
}

function newPoState(): PoMockState {
  return {
    orders: [
      seedOrder({ id: ORDER_A_ID, number: "PO-20261205-001", status: 30, supplierId: SUPPLIER_NORTH_ID, warehouseId: WAREHOUSE_MAIN_ID, orderDate: "2026-12-05", expected: "2026-12-20", qty: "10", cost: "10" }),
      seedOrder({ id: ORDER_B_ID, number: "PO-20261204-003", status: 40, supplierId: SUPPLIER_NORTH_ID, warehouseId: WAREHOUSE_MAIN_ID, orderDate: "2026-12-04", expected: "2026-12-01", qty: "10", cost: "20", receivedPct: "62.00" }),
      seedOrder({ id: ORDER_C_ID, number: "PO-20261204-002", status: 30, supplierId: SUPPLIER_HYDRA_ID, warehouseId: WAREHOUSE_NORTH_ID, orderDate: "2026-12-04", expected: "2026-12-20", qty: "5", cost: "10" }),
      seedOrder({ id: ORDER_D_ID, number: "PO-20261203-001", status: 50, supplierId: SUPPLIER_HYDRA_ID, warehouseId: WAREHOUSE_MAIN_ID, orderDate: "2026-12-03", expected: "2026-12-20", qty: "10", cost: "10", receivedPct: "100.00" }),
      seedOrder({ id: ORDER_E_ID, number: "PO-20261202-001", status: 20, supplierId: SUPPLIER_STEEL_ID, warehouseId: WAREHOUSE_SOUTH_ID, orderDate: "2026-12-02", expected: "2026-12-20", qty: "2", cost: "10", reference: "REQ-2026-0412" }),
      seedOrder({ id: ORDER_F_ID, number: "PO-20261202-002", status: 10, supplierId: SUPPLIER_STEEL_ID, warehouseId: WAREHOUSE_MAIN_ID, orderDate: "2026-12-02", expected: "2026-12-20", qty: "1", cost: "10" }),
      seedOrder({ id: ORDER_G_ID, number: "PO-20261203-004", status: 30, supplierId: SUPPLIER_BEAR_ID, warehouseId: WAREHOUSE_SOUTH_ID, orderDate: "2026-12-03", expected: "2026-12-25", qty: "10", cost: "30" }),
      seedOrder({ id: ORDER_H_ID, number: "PO-20261204-004", status: 40, supplierId: SUPPLIER_BEAR_ID, warehouseId: WAREHOUSE_MAIN_ID, orderDate: "2026-12-04", expected: "2026-12-20", qty: "4", cost: "10", receivedPct: "45.00" }),
      seedOrder({ id: ORDER_I_ID, number: "PO-20261130-002", status: 99, supplierId: SUPPLIER_PACK_ID, warehouseId: WAREHOUSE_NORTH_ID, orderDate: "2026-11-30", expected: "2026-12-20", qty: "3", cost: "10" }),
      seedOrder({ id: ORDER_J_ID, number: "PO-20261129-001", status: 90, supplierId: SUPPLIER_PACK_ID, warehouseId: WAREHOUSE_MAIN_ID, orderDate: "2026-11-29", expected: "2026-12-20", qty: "10", cost: "10", receivedPct: "100.00" }),
    ],
    createdCount: 0,
    createBodies: [],
    patchRequests: [],
    exportBodies: [],
    cancelBodies: [],
    copyRequests: [],
    requestLog: [],
  };
}

function strictValidationError(body: Record<string, unknown>): string | null {
  if (!body.supplier_id) return "A supplier is required.";
  if (!body.warehouse_id) return "A warehouse is required.";
  const lines = (body.lines as LineInput[] | undefined) ?? [];
  if (lines.length === 0) return "At least one line is required.";
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line || Number(line.quantity) <= 0) {
      return `Line ${index}: quantity must be greater than zero.`;
    }
    const priced = line.unit_cost === undefined && line.id ? "kept" : pricedLine(line, body.supplier_id).unit_cost;
    if (!priced) {
      return `Line ${index + 1}: no price was found. Enter a unit cost.`;
    }
  }
  return null;
}

/** The order's own terms and goods-in text: those sent, or the masters' (SIT-05). */
function takeDetails(order: MockRecord, body: Record<string, unknown>) {
  const from = "incoterm_code" in body ? body : supplierById(String(order.supplier_id));
  Object.assign(order, {
    incoterm_code: from?.incoterm_code ?? null,
    incoterm_version: from?.incoterm_version ?? null,
    incoterm_location: from?.incoterm_location ?? null,
    goods_in_instructions:
      warehouseById(String(order.warehouse_id))?.goods_in_instructions ?? null,
  });
}

function applyBodyToOrder(order: MockRecord, body: Record<string, unknown>) {
  const supplier = body.supplier_id ? supplierById(String(body.supplier_id)) : undefined;
  const warehouse = body.warehouse_id ? warehouseById(String(body.warehouse_id)) : undefined;
  if ("supplier_id" in body) {
    order.supplier_id = (body.supplier_id as string | null) ?? null;
    order.supplier_code = supplier?.code ?? null;
    order.supplier_name = supplier?.name ?? null;
    order.supplier_address_line1 = supplier?.address_line1 ?? null;
    order.supplier_address_line2 = supplier?.address_line2 ?? null;
    order.supplier_city = supplier?.city ?? null;
    order.supplier_county = supplier?.county ?? null;
    order.supplier_postcode = supplier?.postcode ?? null;
    order.supplier_country_code = supplier?.country_code ?? null;
  }
  if ("warehouse_id" in body) {
    order.warehouse_id = (body.warehouse_id as string | null) ?? null;
    order.warehouse_code = warehouse?.code ?? null;
    order.warehouse_name = warehouse?.name ?? null;
  }
  if ("order_date" in body && body.order_date) order.order_date = body.order_date;
  if ("payment_term_id" in body) {
    order.payment_term_id = (body.payment_term_id as string | null) ?? null;
    order.payment_term_code =
      body.payment_term_id === TERM_30_ID
        ? "NET30"
        : body.payment_term_id === TERM_14_ID
          ? "NET14"
          : null;
  }
  if ("reference" in body) order.reference = (body.reference as string | null) ?? null;
  takeDetails(order, body);

  let lines: MockRecord[] = [];
  if (Array.isArray(body.lines)) {
    lines = (body.lines as LineInput[]).map((line, index) =>
      computeLine(
        pricedLine(line, order.supplier_id, order.lines as MockRecord[] | undefined),
        index + 1,
      ),
    );
  } else if (Array.isArray(order.lines)) {
    lines = order.lines as MockRecord[];
  }
  let charges: MockRecord[] = [];
  if (Array.isArray(body.charges)) {
    charges = (body.charges as Array<Parameters<typeof computeCharge>[0]>).map(
      (charge, index) => computeCharge(charge, index + 1),
    );
  } else if (Array.isArray(order.charges)) {
    charges = order.charges as MockRecord[];
  }
  order.lines = lines;
  order.charges = charges;
  Object.assign(order, totalsOf(lines, charges));
  const expectedDates = lines
    .map((line) => line.expected_date as string | null)
    .filter((value): value is string => Boolean(value))
    .sort();
  order.earliest_expected_date = expectedDates[0] ?? null;
  order.version = Number(order.version ?? 1) + 1;
  order.updated_at = "2026-12-10T09:00:00Z";
}

function listRowOf(order: MockRecord): MockRecord {
  const { lines: _lines, charges: _charges, ...rest } = order;
  void _lines;
  void _charges;
  return rest;
}

function csvFor(orders: MockRecord[]): string {
  const header =
    "PO number,Supplier code,Supplier name,Warehouse code,Warehouse name,Order date,Earliest expected,Status code,Status,Payment term,Line net,Line VAT,Charges net,Charges VAT,Grand total,Received %";
  const rows = orders.map((order) =>
    [
      order.document_number,
      order.supplier_code ?? "",
      order.supplier_name ?? "",
      order.warehouse_code ?? "",
      order.warehouse_name ?? "",
      order.order_date,
      order.earliest_expected_date ?? "",
      order.status,
      STATUS_LABELS[Number(order.status)] ?? "",
      order.payment_term_code ?? "",
      order.line_net_total,
      order.line_vat_total,
      order.charge_net_total,
      order.charge_vat_total,
      order.grand_total,
      order.received_pct,
    ].join(","),
  );
  return [header, ...rows].join("\n") + "\n";
}

async function mockPurchaseOrders(page: Page, state: PoMockState) {
  await page.route("**/api/v1/purchase-orders**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/v1/purchase-orders", "") || "";
    const method = request.method();

    if (method === "POST" && path === "/export") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.exportBodies.push(body);
      state.requestLog.push("EXPORT");
      let rows = state.orders;
      if (Array.isArray(body.ids) && body.ids.length > 0) {
        const ids = new Set(body.ids.map(String));
        rows = rows.filter((order) => ids.has(String(order.id)));
      } else {
        if (body.status) rows = rows.filter((o) => Number(o.status) === Number(body.status));
        if (body.supplier_id) rows = rows.filter((o) => o.supplier_id === body.supplier_id);
        if (body.warehouse_id) rows = rows.filter((o) => o.warehouse_id === body.warehouse_id);
        if (body.search) {
          const needle = String(body.search).toLowerCase();
          rows = rows.filter((o) =>
            `${o.document_number} ${o.supplier_name ?? ""} ${o.reference ?? ""}`
              .toLowerCase()
              .includes(needle),
          );
        }
      }
      return route.fulfill({
        status: 200,
        contentType: "text/csv",
        headers: { "Content-Disposition": 'attachment; filename="purchase-orders.csv"' },
        body: csvFor(rows),
      });
    }

    if (method === "GET" && path === "") {
      const statusParam = url.searchParams.get("status");
      const supplierParam = url.searchParams.get("supplier_id");
      const warehouseParam = url.searchParams.get("warehouse_id");
      const searchParam = url.searchParams.get("search")?.toLowerCase();
      let rows = state.orders;
      if (statusParam) rows = rows.filter((o) => Number(o.status) === Number(statusParam));
      if (supplierParam) rows = rows.filter((o) => o.supplier_id === supplierParam);
      if (warehouseParam) rows = rows.filter((o) => o.warehouse_id === warehouseParam);
      if (searchParam) {
        rows = rows.filter((o) =>
          `${o.document_number} ${o.supplier_name ?? ""} ${o.reference ?? ""}`
            .toLowerCase()
            .includes(searchParam),
        );
      }
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("page_size") ?? "8");
      const total = rows.length;
      const paged = rows.slice((pageNumber - 1) * pageSize, pageNumber * pageSize);
      const open = state.orders.filter((o) => [30, 40, 50].includes(Number(o.status)));
      const summary = {
        open_po_count: open.length,
        open_warehouse_count: new Set(open.map((o) => o.warehouse_id)).size,
        value_on_order: money(
          open.reduce((acc, o) => acc + Number(o.grand_total ?? 0), 0),
        ),
        late_count: open.filter(
          (o) =>
            o.earliest_expected_date &&
            String(o.earliest_expected_date) < "2026-12-10",
        ).length,
        received_this_month_total: "0.00",
        received_this_month_count: 0,
      };
      return json(route, {
        data: paged.map(listRowOf),
        pagination: {
          page: pageNumber,
          page_size: pageSize,
          total,
          pages: Math.max(1, Math.ceil(total / pageSize)),
        },
        summary,
      });
    }

    if (method === "POST" && path === "") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.createBodies.push(body);
      state.requestLog.push("CREATE");
      const initialStatus = Number(body.initial_status ?? 20);
      if (initialStatus === 20) {
        const strictError = strictValidationError(body);
        if (strictError) {
          return json(route, errorBody(strictError), 422);
        }
      }
      state.createdCount += 1;
      const supplier = body.supplier_id ? supplierById(String(body.supplier_id)) : undefined;
      const warehouse = body.warehouse_id ? warehouseById(String(body.warehouse_id)) : undefined;
      const linesInput = (body.lines as LineInput[] | undefined) ?? [];
      const lines = linesInput.map((line, index) =>
        computeLine(pricedLine(line, body.supplier_id), index + 1),
      );
      const chargesInput =
        (body.charges as Array<Parameters<typeof computeCharge>[0]> | undefined) ?? [];
      const charges = chargesInput.map((charge, index) =>
        computeCharge(charge, index + 1),
      );
      const order: MockRecord = {
        id: `00000000-0000-0000-0000-0000000010${String(10 + state.createdCount).padStart(2, "0")}`,
        document_type: "PURCHASE_ORDER",
        document_number: `PO-20261210-${String(10 + state.createdCount).padStart(3, "0")}`,
        status: initialStatus,
        status_label: STATUS_LABELS[initialStatus],
        version: 1,
        currency_code: "GBP",
        supplier_id: supplier?.id ?? body.supplier_id ?? null,
        supplier_code: supplier?.code ?? null,
        supplier_name: supplier?.name ?? null,
        supplier_address_line1: supplier?.address_line1 ?? null,
        supplier_address_line2: supplier?.address_line2 ?? null,
        supplier_city: supplier?.city ?? null,
        supplier_county: supplier?.county ?? null,
        supplier_postcode: supplier?.postcode ?? null,
        supplier_country_code: supplier?.country_code ?? null,
        warehouse_id: warehouse?.id ?? body.warehouse_id ?? null,
        warehouse_code: warehouse?.code ?? null,
        warehouse_name: warehouse?.name ?? null,
        order_date: (body.order_date as string | null) ?? "2026-12-10",
        payment_term_id: (body.payment_term_id as string | null) ?? null,
        payment_term_code:
          body.payment_term_id === TERM_30_ID
            ? "NET30"
            : body.payment_term_id === TERM_14_ID
              ? "NET14"
              : null,
        reference: (body.reference as string | null) ?? null,
        ...totalsOf(lines, charges),
        received_pct: "0.00",
        earliest_expected_date: lines[0]?.expected_date ?? null,
        confirmed_by: null,
        confirmed_at: null,
        cancelled_by: null,
        cancelled_at: null,
        cancel_reason: null,
        closed_by: null,
        closed_at: null,
        created_by: "MSBUK1",
        created_at: "2026-12-10T09:00:00Z",
        updated_at: "2026-12-10T09:00:00Z",
        lines,
        charges,
      };
      takeDetails(order, body);
      state.orders = [order, ...state.orders];
      return json(route, order, 201, '"1"');
    }

    const copyMatch = path.match(/^\/([^/]+)\/copy$/);
    if (method === "POST" && copyMatch) {
      const source = state.orders.find((row) => row.id === copyMatch[1]);
      if (!source) {
        return json(route, errorBody("Purchase order not found.", "not_found"), 404);
      }
      state.copyRequests.push(source.id as string);
      state.requestLog.push("COPY");
      state.createdCount += 1;
      const lines = ((source.lines as MockRecord[]) ?? []).map((line, index) =>
        computeLine(
          {
            product_id: PRODUCT_ID,
            quantity: String(line.quantity),
            unit_cost: String(line.unit_cost),
            price_source: line.price_source as string | null,
            discount_percent: String(line.discount_percent),
            expected_date: (line.expected_date as string | null) ?? null,
          },
          index + 1,
        ),
      );
      const charges = ((source.charges as MockRecord[]) ?? []).map(
        (charge, index) =>
          computeCharge(
            {
              charge_definition_id: String(
                charge.charge_definition_id ?? CHARGE_DEF_ID,
              ),
              override_amount: (charge.override_amount as string | null) ?? null,
              override_reason: (charge.override_reason as string | null) ?? null,
              is_overridden: Boolean(charge.is_overridden),
            },
            index + 1,
          ),
      );
      const copied: MockRecord = {
        ...source,
        id: `00000000-0000-0000-0000-0000000010${String(50 + state.createdCount).padStart(2, "0")}`,
        document_number: `PO-20261210-${String(900 + state.createdCount).padStart(3, "0")}`,
        status: 10,
        status_label: STATUS_LABELS[10],
        version: 1,
        order_date: new Date().toISOString().slice(0, 10),
        received_pct: "0.00",
        earliest_expected_date: lines[0]?.expected_date ?? null,
        confirmed_by: null,
        confirmed_at: null,
        cancelled_by: null,
        cancelled_at: null,
        cancel_reason: null,
        closed_by: null,
        closed_at: null,
        created_at: "2026-12-10T09:00:00Z",
        updated_at: "2026-12-10T09:00:00Z",
        lines,
        charges,
        ...totalsOf(lines, charges),
      };
      state.orders = [copied, ...state.orders];
      return json(route, copied, 201, '"1"');
    }

    const detailMatch = path.match(/^\/([^/]+)$/);
    const commandMatch = path.match(
      /^\/([^/]+)\/(enter|plan|confirm|cancel)$/,
    );

    if (method === "GET" && detailMatch) {
      const order = state.orders.find((row) => row.id === detailMatch[1]);
      if (!order) {
        return json(route, errorBody("Purchase order not found.", "not_found"), 404);
      }
      return json(route, order, 200, `"${String(order.version)}"`);
    }

    if (method === "PATCH" && detailMatch) {
      const order = state.orders.find((row) => row.id === detailMatch[1]);
      if (!order) {
        return json(route, errorBody("Purchase order not found.", "not_found"), 404);
      }
      const body = request.postDataJSON() as Record<string, unknown>;
      const ifMatch = request.headers()["if-match"];
      state.patchRequests.push({ body, ifMatch });
      state.requestLog.push("PATCH");
      const currentStatus = Number(order.status);
      if (currentStatus === 20 || currentStatus === 30) {
        const strictError = strictValidationError(body);
        if (strictError) {
          return json(route, errorBody(strictError), 422);
        }
      }
      applyBodyToOrder(order, body);
      return json(route, order, 200, `"${String(order.version)}"`);
    }

    if (method === "POST" && commandMatch) {
      const order = state.orders.find((row) => row.id === commandMatch[1]);
      if (!order) {
        return json(route, errorBody("Purchase order not found.", "not_found"), 404);
      }
      const action = commandMatch[2];
      state.requestLog.push(action.toUpperCase());
      const currentStatus = Number(order.status);
      if (action === "enter") {
        if (currentStatus !== 10) {
          return json(route, errorBody("Only a Planned (10) purchase order can be entered.", "conflict"), 409);
        }
        const lines = (order.lines as MockRecord[]) ?? [];
        const strictError =
          !order.supplier_id
            ? "A supplier is required."
            : !order.warehouse_id
              ? "A warehouse is required."
              : lines.length === 0
                ? "At least one line is required."
                : lines.some((line) => !line.expected_date)
                  ? "Line 0: an expected date is required."
                  : null;
        if (strictError) {
          return json(route, errorBody(strictError), 422);
        }
        order.status = 20;
        order.status_label = STATUS_LABELS[20];
      } else if (action === "plan") {
        if (currentStatus !== 20) {
          return json(route, errorBody("Only an Entered (20) purchase order can be returned to Planned.", "conflict"), 409);
        }
        order.status = 10;
        order.status_label = STATUS_LABELS[10];
      } else if (action === "confirm") {
        if (currentStatus !== 20) {
          return json(route, errorBody("Only an Entered (20) purchase order can be confirmed.", "conflict"), 409);
        }
        order.status = 30;
        order.status_label = STATUS_LABELS[30];
        order.confirmed_by = "MSBUK1";
        order.confirmed_at = "2026-12-10T09:30:00Z";
      } else if (action === "cancel") {
        const body = request.postDataJSON() as Record<string, unknown>;
        state.cancelBodies.push(body);
        const reason = String(body.reason ?? "").trim();
        if (!reason) {
          return json(route, errorBody("A reason is required."), 422);
        }
        order.status = 99;
        order.status_label = STATUS_LABELS[99];
        order.cancelled_by = "MSBUK1";
        order.cancelled_at = "2026-12-10T09:30:00Z";
        order.cancel_reason = reason;
      }
      order.version = Number(order.version ?? 1) + 1;
      order.updated_at = "2026-12-10T09:30:00Z";
      return json(route, order, 200, `"${String(order.version)}"`);
    }

    return route.fallback();
  });
}

async function setup(page: Page, permissions: string[] = FULL_PERMISSIONS) {
  const state = newPoState();
  await mockSession(page, permissions);
  await mockShared(page);
  await mockIncoterms(page);
  await mockPurchaseOrders(page, state);
  return state;
}

async function pickSupplier(page: Page, name: string) {
  await page.getByRole("button", { name: "Browse supplier" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Select supplier" }),
  ).toBeVisible();
  await dialog.getByRole("row").filter({ hasText: name }).click();
}

async function pickProduct(page: Page, lineNumber: number, sku: string) {
  await page
    .getByRole("button", { name: `Browse product for line ${lineNumber}` })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Select product" }),
  ).toBeVisible();
  await dialog.getByRole("row").filter({ hasText: sku }).click();
}

test("list renders KPIs, status labels and received %, applies filters and paginates", async ({
  page,
}) => {
  await setup(page);
  await page.goto("/purchasing/purchase-orders");

  await expect(
    page.getByRole("heading", { name: "Purchase orders", exact: true }),
  ).toBeVisible();
  // KPI strip (server summary over ALL orders): 6 open (30/40/50) across
  // 3 warehouses, £948.00 on order, 1 late, £0.00 received this month.
  await expect(page.getByText("Open POs")).toBeVisible();
  await expect(page.getByText("Across 03 warehouses")).toBeVisible();
  await expect(page.getByText("Value on order")).toBeVisible();
  await expect(page.getByText("£948.00")).toBeVisible();
  await expect(page.getByText("None overdue")).toHaveCount(0);
  await expect(page.getByText("1 overdue")).toBeVisible();
  await expect(page.getByText("Received this month")).toBeVisible();
  await expect(page.getByText("00 orders")).toBeVisible();

  const table = page.locator(".data-table");
  await expect(table.getByText("Confirmed").first()).toBeVisible();
  await expect(table.getByText("Partly received").first()).toBeVisible();
  await expect(table.getByText("62%")).toBeVisible();
  await expect(page.getByText("Showing 01–08 of 10 purchase orders")).toBeVisible();
  await expect(page.getByText("Page 01 / 02")).toBeVisible();
  await expect(table.locator("tbody tr")).toHaveCount(8);

  // Search filter (applied only on APPLY).
  await page.locator("#po-list-search").fill("BearingWorks");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(table.getByText("PO-20261203-004")).toBeVisible();
  await expect(table.getByText("PO-20261204-004")).toBeVisible();
  await expect(table.getByText("PO-20261205-001")).toHaveCount(0);

  // Reset, then status filter for Entered orders.
  await page.getByRole("button", { name: "Reset" }).click();
  await page.getByRole("button", { name: "Entered", exact: true }).click();
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(table.getByText("PO-20261202-001")).toBeVisible();
  await expect(table.getByText("Entered")).toBeVisible();
  await expect(table.getByText("PO-20261205-001")).toHaveCount(0);

  // Warehouse filter.
  await page.getByRole("button", { name: "Reset" }).click();
  await page.locator("#po-list-warehouse").selectOption(WAREHOUSE_SOUTH_ID);
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(table.getByText("PO-20261203-004")).toBeVisible();
  await expect(table.getByText("PO-20261202-001")).toBeVisible();

  await page.getByRole("button", { name: "Reset" }).click();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("Page 02 / 02")).toBeVisible();
  await expect(table.getByText("PO-20261130-002")).toBeVisible();
  await expect(table.getByText("PO-20261129-001")).toBeVisible();
});

test("route guard sends a session without the view scope to /denied", async ({
  page,
}) => {
  await setup(page, ["dashboard:view"]);
  await page.goto("/purchasing/purchase-orders");
  await expect(page).toHaveURL(/\/denied\?scope=purchasing%3Aorder%3Aview/);
  await expect(
    page.getByRole("heading", { name: "Access denied" }),
  ).toBeVisible();
  await expect(page.getByText("purchasing:order:view").first()).toBeVisible();
});

test("new Planned purchase order saves incomplete and lands on the order form", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto("/purchasing/purchase-orders/new");
  await expect(
    page.getByRole("heading", { name: "New purchase order" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Planned", exact: true }).click();
  await pickSupplier(page, "Northwind Components");
  await page.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => state.createBodies[0]?.initial_status).toBe(10);
  expect(state.createBodies[0]).toMatchObject({
    initial_status: 10,
    supplier_id: SUPPLIER_NORTH_ID,
    lines: [],
  });
  await expect(page).toHaveURL(/\/purchasing\/purchase-orders\/[0-9a-f-]+$/);
  await expect(
    page.getByRole("heading", { name: "PO-20261210-011" }),
  ).toBeVisible();
  await expect(page.locator(".status-pill", { hasText: "Planned" }).first()).toBeVisible();
});

test("new Entered purchase order with charge saves with decimal strings and server totals", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto("/purchasing/purchase-orders/new");
  await expect(
    page.getByRole("heading", { name: "New purchase order" }),
  ).toBeVisible();
  // Toggle defaults to Entered.
  await expect(
    page.getByRole("button", { name: "Entered", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");

  await pickSupplier(page, "Northwind Components");
  await page.locator("#po-warehouse").selectOption(WAREHOUSE_MAIN_ID);
  await page.locator("#po-expected").fill("2026-12-20");

  await pickProduct(page, 1, "FG-001-01");
  await page.locator("#po-line-0-quantity").fill("10");
  await page.locator("#po-line-0-unit-cost").fill("4.82");
  await page.locator("#po-line-0-discount").fill("10");
  await expect(page.getByTestId("po-line-total-0")).toHaveText("£43.38");
  await page.locator("#po-line-0-expected").fill("2026-12-20");

  await page.getByRole("button", { name: "Add charge" }).click();
  const chargeDialog = page.getByRole("dialog");
  await expect(
    chargeDialog.getByRole("heading", { name: "Select charge definition" }),
  ).toBeVisible();
  await chargeDialog.getByRole("row").filter({ hasText: "FR-IN" }).click();
  await expect(page.getByTestId("charges-panel-total")).toContainText("£5.00");

  await page.getByRole("button", { name: "Save" }).click();
  await expect(
    page.getByRole("heading", { name: "PO-20261210-011" }),
  ).toBeVisible();

  const body = state.createBodies[0];
  expect(body).toMatchObject({
    initial_status: 20,
    supplier_id: SUPPLIER_NORTH_ID,
    warehouse_id: WAREHOUSE_MAIN_ID,
    charges: [{ charge_definition_id: CHARGE_DEF_ID }],
  });
  const createdLines = body?.lines as Array<Record<string, unknown>>;
  expect(createdLines[0]).toMatchObject({
    product_id: PRODUCT_ID,
    quantity: "10",
    unit_cost: "4.82",
    discount_percent: "10",
    expected_date: "2026-12-20",
  });
  expect(createdLines[0]).not.toHaveProperty("vat_code_id");

  // Server totals incl. charge VAT: net 43.38 + VAT 8.68 + charge 5 + 1.
  await expect(page.getByTestId("po-subtotal")).toHaveText("£43.38");
  await expect(page.getByTestId("po-vat")).toHaveText("£8.68");
  await expect(page.getByTestId("po-charges-net")).toHaveText("£5.00");
  await expect(page.getByTestId("po-charges-vat")).toHaveText("£1.00");
  await expect(page.getByTestId("po-grand-total")).toHaveText("£58.06");
  await expect(page.locator(".status-pill", { hasText: "Entered" }).first()).toBeVisible();
});

test("quantity zero shows the row error and the Planned hint, then saves as Planned", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/purchasing/purchase-orders/${ORDER_E_ID}`);
  await expect(
    page.getByRole("heading", { name: "PO-20261202-001" }),
  ).toBeVisible();

  await page.locator("#po-line-0-quantity").fill("0");
  await expect(page.getByText("Qty must be > 0")).toBeVisible();

  const logBefore = state.requestLog.length;
  await page.getByRole("button", { name: "Save" }).click();
  await expect(
    page.getByText("Line 0: quantity must be greater than zero."),
  ).toBeVisible();
  await expect(
    page.getByText("Switch to Planned to save incomplete work."),
  ).toBeVisible();
  expect(state.requestLog.slice(logBefore)).toContain("PATCH");

  await page.getByRole("button", { name: "Planned", exact: true }).click();
  const logBeforePlannedSave = state.requestLog.length;
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".status-pill", { hasText: "Planned" }).first()).toBeVisible();
  expect(state.requestLog.slice(logBeforePlannedSave)).toEqual([
    "PLAN",
    "PATCH",
  ]);
});

test("enter flow patches first then enters a planned order", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/purchasing/purchase-orders/${ORDER_F_ID}`);
  await expect(
    page.getByRole("heading", { name: "PO-20261202-002" }),
  ).toBeVisible();
  await expect(page.locator(".status-pill", { hasText: "Planned" }).first()).toBeVisible();

  await page.getByRole("button", { name: "Entered", exact: true }).click();
  await page.locator("#po-reference").fill("REQ-ENTER-1");

  const logBefore = state.requestLog.length;
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".status-pill", { hasText: "Entered" }).first()).toBeVisible();
  expect(state.requestLog.slice(logBefore)).toEqual(["PATCH", "ENTER"]);
});

test("demote flow plans before patching an entered order", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/purchasing/purchase-orders/${ORDER_E_ID}`);
  await expect(
    page.getByRole("heading", { name: "PO-20261202-001" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Planned", exact: true }).click();
  await page.locator("#po-line-0-quantity").fill("0");

  const logBefore = state.requestLog.length;
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".status-pill", { hasText: "Planned" }).first()).toBeVisible();
  expect(state.requestLog.slice(logBefore)).toEqual(["PLAN", "PATCH"]);
});

test("confirm saves dirty edits first, then confirms and stays editable with PRINT", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/purchasing/purchase-orders/${ORDER_E_ID}`);
  await expect(
    page.getByRole("heading", { name: "PO-20261202-001" }),
  ).toBeVisible();
  const confirm = page.getByRole("button", { name: "Confirm", exact: true });
  await expect(confirm).toBeEnabled();

  await page.locator("#po-reference").fill("CONFIRM-1");
  const logBefore = state.requestLog.length;
  await confirm.click();
  await expect(page.locator(".status-pill", { hasText: "Confirmed" }).first()).toBeVisible();
  expect(state.requestLog.slice(logBefore)).toEqual(["PATCH", "CONFIRM"]);

  await expect(
    page.getByRole("button", { name: "Print" }),
  ).toBeVisible();
  const quantity = page.locator("#po-line-0-quantity");
  await expect(quantity).toBeEnabled();
  await quantity.fill("3");
  await expect(quantity).toHaveValue("3");
});

test("editing a confirmed order sends If-Match and stays CONFIRMED", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/purchasing/purchase-orders/${ORDER_A_ID}`);
  await expect(
    page.getByRole("heading", { name: "PO-20261205-001" }),
  ).toBeVisible();
  await expect(page.locator(".status-pill", { hasText: "Confirmed" }).first()).toBeVisible();

  await page.locator("#po-line-0-quantity").fill("12");
  await page.getByRole("button", { name: "Save" }).click();

  await expect
    .poll(() => state.patchRequests.length)
    .toBeGreaterThan(0);
  const lastPatch = state.patchRequests[state.patchRequests.length - 1];
  expect(lastPatch?.ifMatch).toBe('"3"');
  await expect(page.locator(".status-pill", { hasText: "Confirmed" }).first()).toBeVisible();
  await expect(page.getByText("Unsaved")).toHaveCount(0);
});

test("cancel requires a reason, then renders read-only CANCELLED", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/purchasing/purchase-orders/${ORDER_E_ID}`);
  await expect(
    page.getByRole("heading", { name: "PO-20261202-001" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Cancel" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Cancel purchase order" }),
  ).toBeVisible();
  const confirmCancel = dialog.getByRole("button", {
    name: "Cancel order",
  });
  await expect(confirmCancel).toBeDisabled();

  await dialog
    .getByPlaceholder("e.g. Duplicate of another run")
    .fill("Duplicate order");
  await expect(confirmCancel).toBeEnabled();
  await confirmCancel.click();

  await expect.poll(() => state.cancelBodies[0]?.reason).toBe("Duplicate order");
  await expect(page.locator(".status-pill", { hasText: "Cancelled" }).first()).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Save" }),
  ).toHaveCount(0);
  await expect(page.locator("#po-line-0-quantity")).toHaveCount(0);
});

test("changing a dimension in the pop-out modal sends the dimensions map", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/purchasing/purchase-orders/${ORDER_E_ID}`);
  await expect(
    page.getByRole("heading", { name: "PO-20261202-001" }),
  ).toBeVisible();

  // Issue 46: the dimension is edited behind the summary button, not
  // laid out inline on the line.
  await expect(
    page.locator("select[id^='po-line-'][id*='-dimension-']"),
  ).toHaveCount(0);
  await page.getByTestId("po-line-0-dimensions-button").click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Dimensions" }),
  ).toBeVisible();
  await dialog
    .locator("#po-line-0-dimension-DEPT")
    .selectOption(DIMENSION_VALUE_OPS_ID);
  await page.getByTestId("po-line-dimensions-confirm").click();
  await page.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => state.patchRequests.length).toBeGreaterThan(0);
  const lastPatch = state.patchRequests[state.patchRequests.length - 1];
  const patchLines = lastPatch?.body.lines as Array<Record<string, unknown>>;
  expect(patchLines[0]?.dimensions).toMatchObject({
    [DIMENSION_ID]: DIMENSION_VALUE_OPS_ID,
  });
  await expect(page.getByTestId("po-line-0-dimension-chip-DEPT")).toHaveText(
    "DEPT=OPS",
  );
});

test("purchase order line dimensions open in a modal that applies on confirm and discards on cancel (issue 46)", async ({
  page,
}) => {
  await setup(page);
  await page.goto(`/purchasing/purchase-orders/${ORDER_E_ID}`);
  await expect(
    page.getByRole("heading", { name: "PO-20261202-001" }),
  ).toBeVisible();

  const summary = page.getByTestId("po-line-0-dimensions-button");
  await expect(summary).toBeVisible();
  await summary.click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Dimensions" }),
  ).toBeVisible();
  const deptSelect = dialog.locator("#po-line-0-dimension-DEPT");
  const current = await deptSelect.inputValue();
  const optionValues = await deptSelect
    .locator("option")
    .evaluateAll((elements) =>
      elements.map((element) => (element as HTMLOptionElement).value),
    );
  const other = optionValues.find((value) => value && value !== current) ?? "";
  await deptSelect.selectOption(other);

  // Cancel discards the modal edit: reopening shows the original choice.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await summary.click();
  await expect(dialog.locator("#po-line-0-dimension-DEPT")).toHaveValue(
    current,
  );

  // Confirm applies it: the chip appears on the line and the modal
  // reopens on the confirmed choice.
  await dialog.locator("#po-line-0-dimension-DEPT").selectOption(other);
  await page.getByTestId("po-line-dimensions-confirm").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("po-line-0-dimension-chip-DEPT")).toBeVisible();
  await summary.click();
  await expect(dialog.locator("#po-line-0-dimension-DEPT")).toHaveValue(other);
  await dialog.getByRole("button", { name: "Cancel" }).click();
});

test("export selected downloads the CSV for the ticked rows", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/purchasing/purchase-orders");
  await expect(page.getByText("PO-20261205-001")).toBeVisible();

  await page
    .locator(".data-table tbody tr")
    .first()
    .locator('input[type="checkbox"]')
    .check();
  await expect(page.getByText("Selected 1")).toBeVisible();

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export selected" }).click();
  const download = await downloadPromise;
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk as Buffer));
  }
  const csv = Buffer.concat(chunks).toString("utf-8");

  expect(state.exportBodies[state.exportBodies.length - 1]).toEqual({
    ids: [ORDER_A_ID],
  });
  expect(csv).toContain("PO number");
  expect(csv).toContain("PO-20261205-001");
  expect(csv).not.toContain("PO-20261204-003");
});

test("PRINT opens the designed print route instead of window.print", async ({
  page,
}) => {
  await setup(page);
  await page.goto(`/purchasing/purchase-orders/${ORDER_A_ID}`);
  await expect(
    page.getByRole("heading", { name: "PO-20261205-001" }),
  ).toBeVisible();

  // Feature 28: printing goes through /print (designed template), not the
  // browser form print. The document-data coverage lives in
  // e2e/document-designer.spec.ts; here we assert the navigation contract.
  await page.getByRole("button", { name: "Print" }).click();
  await expect(page).toHaveURL(
    new RegExp(`/purchasing/purchase-orders/${ORDER_A_ID}/print`),
  );
  await expect(
    page.getByRole("heading", { name: "Purchase order" }),
  ).toBeVisible();
});

function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

test("copy from the detail page opens a new draft with the same supplier and lines", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/purchasing/purchase-orders/${ORDER_A_ID}`);
  await expect(
    page.getByRole("heading", { name: "PO-20261205-001" }),
  ).toBeVisible();

  const copyButton = page.getByRole("button", { name: "Copy", exact: true });
  await expect(copyButton).toBeVisible();
  await expect(copyButton).toBeEnabled();
  await copyButton.click();

  await expect(
    page.getByText("Order copied. New draft PO-20261210-901 opened."),
  ).toBeVisible();
  await expect(page).toHaveURL(
    /\/purchasing\/purchase-orders\/00000000-0000-0000-0000-000000001051$/,
  );
  await expect(
    page.getByRole("heading", { name: "PO-20261210-901" }),
  ).toBeVisible();
  await expect(page.locator(".status-pill", { hasText: "Planned" }).first()).toBeVisible();
  await expect(page.locator("#po-supplier")).toHaveValue(
    "NW-001 · Northwind Components",
  );
  await expect(page.locator("#po-line-0-quantity")).toHaveValue("10.0000");
  await expect(page.locator("#po-line-0-unit-cost")).toHaveValue("10.0000");
  await expect(page.locator("#po-order-date")).toHaveValue(todayISO());

  expect(state.copyRequests).toEqual([ORDER_A_ID]);
  // Navigation must not re-fire copy against the source order.
  await expect.poll(() => state.copyRequests.length).toBe(1);
  expect(state.requestLog.filter((entry) => entry === "COPY")).toEqual([
    "COPY",
  ]);
});

test("copy from the list row opens a new draft with the same supplier and lines", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto("/purchasing/purchase-orders");
  await expect(
    page.getByRole("heading", { name: "Purchase orders", exact: true }),
  ).toBeVisible();

  const row = page
    .locator(".data-table tbody tr")
    .filter({ hasText: "PO-20261205-001" });
  const copyButton = row.getByRole("button", {
    name: "Copy PO-20261205-001",
  });
  await expect(copyButton).toBeVisible();
  await expect(copyButton).toBeEnabled();
  await copyButton.click();

  await expect(
    page.getByText("Order copied. New draft PO-20261210-901 opened."),
  ).toBeVisible();
  await expect(page).toHaveURL(
    /\/purchasing\/purchase-orders\/00000000-0000-0000-0000-000000001051$/,
  );
  await expect(
    page.getByRole("heading", { name: "PO-20261210-901" }),
  ).toBeVisible();
  await expect(page.locator("#po-supplier")).toHaveValue(
    "NW-001 · Northwind Components",
  );
  await expect(page.locator("#po-line-0-quantity")).toHaveValue("10.0000");
  await expect(page.locator("#po-order-date")).toHaveValue(todayISO());

  expect(state.copyRequests).toEqual([ORDER_A_ID]);
  await expect.poll(() => state.copyRequests.length).toBe(1);
});

test("copy is absent without the create permission on the list and the detail page", async ({
  page,
}) => {
  const permissions = FULL_PERMISSIONS.filter(
    (scope) => scope !== "purchasing:order:create",
  );
  await setup(page, permissions);

  await page.goto("/purchasing/purchase-orders");
  await expect(
    page.getByRole("heading", { name: "Purchase orders", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy", exact: true })).toHaveCount(0);
  // Sibling convention: [ NEW PO ] is hidden without create too.
  await expect(page.getByText("New PO")).toHaveCount(0);
  await expect(page.getByText("Open").first()).toBeVisible();

  await page.goto(`/purchasing/purchase-orders/${ORDER_A_ID}`);
  await expect(
    page.getByRole("heading", { name: "PO-20261205-001" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy", exact: true })).toHaveCount(0);
});

test("over-received line shows OPEN qty 0, never negative", async ({ page }) => {
  const state = await setup(page);
  // Over-receipt payload: received (12) exceeds ordered (10) on the
  // read-only Partially Received order, so the raw remainder is -2.
  const order = state.orders.find((row) => row.id === ORDER_B_ID);
  const line = (order?.lines as MockRecord[] | undefined)?.[0];
  expect(line).toBeTruthy();
  if (line) {
    line.quantity_received = "12.0000";
  }

  await page.goto(`/purchasing/purchase-orders/${ORDER_B_ID}`);
  await expect(
    page.getByRole("heading", { name: "PO-20261204-003" }),
  ).toBeVisible();
  await expect(page.getByTestId("po-open-qty-0")).toHaveText("0");
  await expect(page.getByText("-2", { exact: true })).toHaveCount(0);
  // Zero open qty also means there is nothing left to close short.
  await expect(
    page.getByRole("button", { name: "Close line 1 short" }),
  ).toHaveCount(0);
});

test("picking a product adds no row, ADD LINE adds exactly one, and a long SKU fits its input", async ({
  page,
}) => {
  await setup(page);
  await page.goto("/purchasing/purchase-orders/new");
  await expect(
    page.getByRole("heading", { name: "New purchase order" }),
  ).toBeVisible();
  const skuInputs = page.locator('input[id^="po-line-"][id$="-sku"]');
  await expect(skuInputs).toHaveCount(1);

  await pickSupplier(page, "Northwind Components");
  await pickProduct(page, 1, LONG_SKU);
  await expect(skuInputs).toHaveCount(1);
  const skuInput = page.locator("#po-line-0-sku");
  await expect(skuInput).toHaveValue(LONG_SKU);
  const fit = await skuInput.evaluate((el) => ({
    clientWidth: el.clientWidth,
    scrollWidth: el.scrollWidth,
  }));
  expect(fit.clientWidth).toBeGreaterThan(100);
  expect(fit.scrollWidth).toBeLessThanOrEqual(fit.clientWidth);

  // ADD LINE appends exactly one row and opens the picker for it.
  await page.getByRole("button", { name: "Add line" }).click();
  await expect(skuInputs).toHaveCount(2);
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Select product" }),
  ).toBeVisible();
  await dialog.getByRole("row").filter({ hasText: "FG-001-01" }).click();
  await expect(page.locator("#po-line-1-sku")).toHaveValue("FG-001-01");
  await expect(skuInputs).toHaveCount(2);
});

for (const density of ["comfy", "compact"]) {
  test(`order line columns never overlap in ${density} density (issue 78)`, async ({
    page,
  }) => {
    const state = await setup(page);
    const received = state.orders.find((row) => row.id === ORDER_B_ID);
    const line = (received?.lines as MockRecord[] | undefined)?.[0];
    expect(line).toBeTruthy();
    if (line) {
      // A longer VAT code than the mock default, as on a real company.
      line.vat_code_id = LONG_VAT_CODE.id;
      line.product_sku = LONG_SKU;
      line.product_id = LONG_PRODUCT_ID;
    }
    await page.route("**/api/v1/vat-codes**", (route) =>
      json(route, JSON.parse(pagePayload([VAT_CODE, LONG_VAT_CODE]))),
    );

    // Read-only with progress and dimensions, then editable.
    for (const id of [ORDER_B_ID, ORDER_E_ID]) {
      await page.goto(`/purchasing/purchase-orders/${id}`);
      const table = page.locator(".order-lines-table");
      await expect(table.locator("tbody tr")).toHaveCount(1);
      await expect(table.locator(".col-dimensions").first()).toBeVisible();
      if (id === ORDER_B_ID) {
        await expect(table).toContainText("STANDARD · 20%");
      }
      await page
        .locator("html")
        .evaluate((root, value) => root.setAttribute("data-density", value), density);
      expect(await overlappingCells(table)).toEqual([]);
    }
  });
}

test("existing purchase orders show exactly their own lines with no trailing blank", async ({
  page,
}) => {
  await setup(page);
  const skuInputs = page.locator('input[id^="po-line-"][id$="-sku"]');

  // Editable Entered order with one line: no auto-appended blank row.
  await page.goto(`/purchasing/purchase-orders/${ORDER_E_ID}`);
  await expect(
    page.getByRole("heading", { name: "PO-20261202-001" }),
  ).toBeVisible();
  await expect(skuInputs).toHaveCount(1);
  await expect(page.locator("#po-line-0-sku")).toHaveValue("FG-001-01");

  // Read-only Cancelled order shows exactly its single line, no blank.
  await page.goto(`/purchasing/purchase-orders/${ORDER_I_ID}`);
  await expect(
    page.getByRole("heading", { name: "PO-20261130-002" }),
  ).toBeVisible();
  const readOnlySkus = page.locator(".doc-edit-table tbody span.sku");
  await expect(readOnlySkus).toHaveCount(1);
  await expect(readOnlySkus.nth(0)).toHaveText("FG-001-01");
  await expect(skuInputs).toHaveCount(0);
});



test("line copy inserts the duplicate after the original and saves it as a new line (issue 63)", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/purchasing/purchase-orders/${ORDER_A_ID}`);
  await expect(
    page.getByRole("heading", { name: "PO-20261205-001" }),
  ).toBeVisible();
  await expect(page.getByText("Unsaved")).toHaveCount(0);

  // Copy a loaded line before touching anything: values carried, form dirty.
  await page.getByTestId("po-line-0-copy").click();
  const skuInputs = page.locator('input[id^="po-line-"][id$="-sku"]');
  await expect(skuInputs).toHaveCount(2);
  await expect(page.locator("#po-line-1-sku")).toHaveValue(
    await page.locator("#po-line-0-sku").inputValue(),
  );
  await expect(page.locator("#po-line-1-quantity")).toHaveValue("10.0000");
  await expect(page.locator("#po-line-1-unit-cost")).toHaveValue("10.0000");
  await expect(page.locator("#po-line-1-expected")).toHaveValue(
    await page.locator("#po-line-0-expected").inputValue(),
  );
  await expect(page.getByText("Unsaved")).toBeVisible();

  // Fresh identity: editing the copy never touches the original.
  await page.locator("#po-line-1-quantity").fill("15");
  await expect(page.locator("#po-line-0-quantity")).toHaveValue("10.0000");

  // The dimension carries to a copy made after it was set on the original.
  // (Issue 46: it is set through the line's dimension modal.)
  await page.getByTestId("po-line-0-dimensions-button").click();
  await page
    .getByRole("dialog")
    .locator("#po-line-0-dimension-DEPT")
    .selectOption(DIMENSION_VALUE_OPS_ID);
  await page.getByTestId("po-line-dimensions-confirm").click();
  await page.getByTestId("po-line-0-copy").click();
  await expect(skuInputs).toHaveCount(3);

  // Position: the new copy sits directly after the original (line 2), which
  // pushes the earlier copy (edited quantity) down to line 3.
  await expect(page.locator("#po-line-1-quantity")).toHaveValue("10.0000");
  await expect(page.getByTestId("po-line-1-dimension-chip-DEPT")).toHaveText(
    "DEPT=OPS",
  );
  await expect(page.locator("#po-line-2-quantity")).toHaveValue("15");
  await expect(page.locator("#po-line-0-quantity")).toHaveValue("10.0000");

  if (process.env.SCREENSHOT_DIR) {
    // Reaching the dimension field scrolled the table container right;
    // reset it so the screenshot shows the table from its left edge.
    await page.evaluate(() => {
      document.querySelector(".table-scroll")?.scrollTo(0, 0);
    });
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/04-po-line-copy.png`,
      fullPage: true,
    });
  }

  // Saving writes the original with its id and both copies as new lines.
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => state.patchRequests.length).toBeGreaterThan(0);
  const lastPatch = state.patchRequests[state.patchRequests.length - 1];
  expect(lastPatch?.ifMatch).toBe('"3"');
  const lines = lastPatch?.body.lines as Array<Record<string, unknown>>;
  expect(lines).toHaveLength(3);
  expect(lines[0]).toHaveProperty("id");
  expect(lines[1]).not.toHaveProperty("id");
  expect(lines[2]).not.toHaveProperty("id");
  expect(lines[0]).toMatchObject({
    product_id: PRODUCT_ID,
    quantity: "10.0000",
  });
  expect(lines[0]?.dimensions).toMatchObject({
    [DIMENSION_ID]: DIMENSION_VALUE_OPS_ID,
  });
  expect(lines[1]).toMatchObject({ quantity: "10.0000" });
  expect(lines[1]?.dimensions).toMatchObject({
    [DIMENSION_ID]: DIMENSION_VALUE_OPS_ID,
  });
  expect(lines[2]).toMatchObject({
    product_id: PRODUCT_ID,
    quantity: "15",
  });
  expect(lines[2]).not.toHaveProperty("dimensions");

  // A closed order (status 50) offers no line copy.
  await page.goto(`/purchasing/purchase-orders/${ORDER_D_ID}`);
  await expect(
    page.getByRole("heading", { name: "PO-20261203-001" }),
  ).toBeVisible();
  await expect(page.getByTestId("po-line-0-copy")).toHaveCount(0);
});

test("line copy needs the edit permission, like ADD LINE (issue 63)", async ({
  page,
}) => {
  const permissions = FULL_PERMISSIONS.filter(
    (scope) => scope !== "purchasing:order:edit",
  );
  await setup(page, permissions);
  await page.goto(`/purchasing/purchase-orders/${ORDER_A_ID}`);
  await expect(
    page.getByRole("heading", { name: "PO-20261205-001" }),
  ).toBeVisible();
  await expect(page.getByTestId("po-line-0-copy")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Add line" }),
  ).toHaveCount(0);
  // The whole-order copy in the header still needs only create, so the
  // permission check above is about the line-level action specifically.
  await expect(
    page.getByRole("button", { name: "Copy", exact: true }),
  ).toBeVisible();
});

test("copying a blank line adds a row without marking the form unsaved (issue 63)", async ({
  page,
}) => {
  await setup(page);
  await page.goto("/purchasing/purchase-orders/new");
  await expect(
    page.getByRole("heading", { name: "New purchase order" }),
  ).toBeVisible();
  const skuInputs = page.locator('input[id^="po-line-"][id$="-sku"]');
  await expect(skuInputs).toHaveCount(1);
  await expect(page.getByText("Unsaved")).toHaveCount(0);

  await page.getByTestId("po-line-0-copy").click();
  await expect(skuInputs).toHaveCount(2);
  await expect(page.locator("#po-line-1-sku")).toHaveValue("");
  // Mirrors ADD LINE: a blank duplicate is not an unsaved change.
  await expect(page.getByText("Unsaved")).toHaveCount(0);
});

// ---------------------------------------------------------------------------
// Prices (feature 41, SIT-03 and SIT-04)
// ---------------------------------------------------------------------------

test("a new line shows the price found and its source, and typing over it wins", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto("/purchasing/purchase-orders/new");
  await pickSupplier(page, "Northwind Components");
  await page.locator("#po-warehouse").selectOption(WAREHOUSE_MAIN_ID);
  await page.locator("#po-expected").fill("2026-12-20");
  await pickProduct(page, 1, "FG-001-01");
  await page.locator("#po-line-0-quantity").fill("10");

  const cost = page.locator("#po-line-0-unit-cost");
  const source = page.getByTestId("po-line-0-price-source");
  await expect(cost).toHaveValue("4.8200");
  await expect(source).toHaveText("Supplier item");
  await expect(page.getByTestId("po-line-total-0")).toHaveText("£48.20");

  // Typing makes it Typed; clearing it and leaving the box finds the price again.
  await cost.fill("5.00");
  await expect(source).toHaveText("Typed");
  await cost.fill("");
  await expect(source).toHaveCount(0);
  await cost.blur();
  await expect(cost).toHaveValue("4.8200");
  await expect(source).toHaveText("Supplier item");

  // A second line keeps its typed price when the supplier changes.
  await page.getByTestId("po-line-0-copy").click();
  await page.locator("#po-line-1-unit-cost").fill("6.00");
  await pickSupplier(page, "Hydra");
  await expect(cost).toHaveValue("5.1000");
  await expect(source).toHaveText("Last purchase PO-20261101-004");
  await expect(page.locator("#po-line-1-unit-cost")).toHaveValue("6.00");
  await expect(page.getByTestId("po-line-1-price-source")).toHaveText("Typed");

  // Only the typed price is sent; the server finds the other one itself.
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name: "PO-20261210-011" })).toBeVisible();
  const lines = state.createBodies[0]?.lines as Array<Record<string, unknown>>;
  expect(lines.map((line) => line.unit_cost)).toEqual([null, "6.00"]);
  await expect(source).toHaveText("Last purchase");
});

test("a saved line keeps its price, and a new supplier without one asks for it", async ({
  page,
}) => {
  const state = await setup(page);
  const order = state.orders.find((row) => row.id === ORDER_A_ID);
  const line = (order?.lines as MockRecord[])[0];
  if (!line) throw new Error("Order A has no line.");
  line.price_source = "SUPPLIER_ITEM";
  await page.goto(`/purchasing/purchase-orders/${ORDER_A_ID}`);
  const cost = page.locator("#po-line-0-unit-cost");
  await expect(cost).toHaveValue("10.0000");

  // An unchanged price is left out, so it is kept even if the agreed one moved.
  await page.locator("#po-line-0-quantity").fill("12");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => state.patchRequests.length).toBe(1);
  const sent = state.patchRequests[0]?.body.lines as Array<Record<string, unknown>>;
  expect(sent[0]).not.toHaveProperty("unit_cost");
  await expect(page.getByText("Unsaved")).toHaveCount(0);
  await expect(cost).toHaveValue("10.0000");
  await expect(page.getByTestId("po-line-0-price-source")).toHaveText("Supplier item");

  // This supplier has no price for the product, so the box is empty to fill in.
  await pickSupplier(page, "Steel");
  await expect(cost).toHaveValue("");
  await expect(cost).toHaveAttribute("placeholder", "0.00");
});

test("a line saved before sources were recorded says so and keeps its price", async ({
  page,
}) => {
  await setup(page);
  await page.goto(`/purchasing/purchase-orders/${ORDER_A_ID}`);
  await expect(page.getByTestId("po-line-0-price-source")).toHaveText("Source not recorded");
  await pickSupplier(page, "Hydra");
  await expect(page.locator("#po-supplier")).toHaveValue(/Hydra/);
  await expect(page.locator("#po-line-0-unit-cost")).toHaveValue("10.0000");
});

test("a slow price for an earlier supplier does not replace the later one", async ({ page }) => {
  await setup(page);
  await page.goto("/purchasing/purchase-orders/new");
  await pickSupplier(page, "Northwind Components");
  await pickProduct(page, 1, "FG-001-01");
  const cost = page.locator("#po-line-0-unit-cost");
  await expect(cost).toHaveValue("4.8200");

  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/v1/purchase-pricing/preview", async (route) => {
    const body = route.request().postDataJSON() as { supplier_id: string };
    if (body.supplier_id === SUPPLIER_NORTH_ID) await held;
    return route.fallback();
  });
  await pickSupplier(page, "Northwind Components");
  await pickSupplier(page, "Hydra");
  await expect(cost).toHaveValue("5.1000");
  const late = page.waitForResponse("**/api/v1/purchase-pricing/preview");
  release();
  await (await late).finished();
  await expect(cost).toHaveValue("5.1000");
  await expect(page.getByTestId("po-line-0-price-source")).toContainText("Last purchase");
});

// ---------------------------------------------------------------------------
// What an order takes from its supplier and warehouse (feature 41, SIT-05)
// ---------------------------------------------------------------------------

test("a new order shows the part number, terms, lead time and goods-in text it will take", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto("/purchasing/purchase-orders/new");
  await pickSupplier(page, "Northwind Components");
  await page.locator("#po-warehouse").selectOption(WAREHOUSE_MAIN_ID);
  await pickProduct(page, 1, "FG-001-01");

  await expect(page.locator("#po-incoterm")).toHaveValue("DAP-2020");
  await expect(page.locator("#po-incoterm-location")).toHaveValue("Crewe");
  await expect(page.locator("#po-goods-in")).toHaveValue(
    "Deliveries 08:00 to 15:00, book a slot",
  );
  await expect(page.getByTestId("po-line-0-part-number")).toHaveText("Supplier part NW-6204");
  await expect(page.getByTestId("po-line-0-incoterm")).toHaveText(
    "Delivery FCA Shanghai (Incoterms 2020)",
  );
  await expect(page.locator("#po-line-0-expected")).toHaveValue("");
  await expect(page.getByTestId("po-line-0-lead-time-date")).toContainText("from the lead time");

  // A quantity outside what was agreed warns, and still saves.
  const quantity = page.locator("#po-line-0-quantity");
  const warning = page.getByTestId("po-line-0-quantity-warning");
  await quantity.fill("70");
  await expect(warning).toHaveText("Not a multiple of 20");
  await quantity.fill("80");
  await expect(warning).toHaveCount(0);
  await quantity.fill("30.5");
  await expect(warning).toHaveText("Below the minimum of 50 and not a multiple of 20");

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name: "PO-20261210-011" })).toBeVisible();
  // Nothing was changed by hand, so the server decides the terms and the date.
  expect(state.createBodies[0]).not.toHaveProperty("incoterm_code");
  const lines = state.createBodies[0]?.lines as Array<Record<string, unknown>>;
  expect(lines[0]).toMatchObject({ expected_date: null });
  await expect(page.locator("#po-line-0-expected")).toHaveValue(leadTimeDate(null));
  await expect(page.getByTestId("po-line-0-part-number")).toHaveText("Supplier part NW-6204");
});

test("a supplier without a part number says so, and changed terms are sent", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/purchasing/purchase-orders/new");
  await pickSupplier(page, "Hydra");
  await page.locator("#po-warehouse").selectOption(WAREHOUSE_MAIN_ID);
  await pickProduct(page, 1, "FG-001-01");
  await page.locator("#po-line-0-quantity").fill("1");
  await expect(page.getByTestId("po-line-0-part-number")).toHaveText("No supplier part number");
  await expect(page.getByTestId("po-line-0-incoterm")).toHaveCount(0);
  await expect(page.locator("#po-incoterm")).toHaveValue("");

  await page.locator("#po-incoterm").selectOption("EXW-2020");
  await page.locator("#po-incoterm-location").fill(" Leeds ");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name: "PO-20261210-011" })).toBeVisible();
  expect(state.createBodies[0]).toMatchObject({
    incoterm_code: "EXW",
    incoterm_version: "2020",
    incoterm_location: "Leeds",
  });
});

test("a saved line keeps its part number until the supplier changes", async ({ page }) => {
  const state = await setup(page);
  const order = state.orders.find((row) => row.id === ORDER_A_ID);
  Object.assign((order?.lines as MockRecord[])[0] ?? {}, { supplier_part_number: "OLD-1" });
  await page.goto(`/purchasing/purchase-orders/${ORDER_A_ID}`);

  const partNumber = page.getByTestId("po-line-0-part-number");
  await expect(partNumber).toHaveText("Supplier part OLD-1");
  await pickSupplier(page, "Hydra");
  await expect(partNumber).toHaveText("No supplier part number");
  await pickSupplier(page, "Northwind Components");
  await expect(partNumber).toHaveText("Supplier part OLD-1");
});
