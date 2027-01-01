import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";
import { overlappingCells } from "./column-overlap";

const CUSTOMER_ACME_ID = "00000000-0000-0000-0000-000000000101";
const CUSTOMER_BETA_ID = "00000000-0000-0000-0000-000000000102";
const CUSTOMER_HOLD_ID = "00000000-0000-0000-0000-000000000103";
const CUSTOMER_INACTIVE_ID = "00000000-0000-0000-0000-000000000104";
const TERM_30_ID = "00000000-0000-0000-0000-000000000201";
const P_STOCK_ID = "00000000-0000-0000-0000-000000000301";
const P_SERVICE_ID = "00000000-0000-0000-0000-000000000302";
const P_CHARGE_ID = "00000000-0000-0000-0000-000000000303";
const P_LONG_ID = "00000000-0000-0000-0000-000000000304";
const LONG_SKU = "STK-LONG-20CHARS-X99";
const VAT_ID = "00000000-0000-0000-0000-000000000501";
const CHARGE_DEF_ID = "00000000-0000-0000-0000-000000000403";
const WAREHOUSE_MAIN_ID = "00000000-0000-0000-0000-000000005001";
const WAREHOUSE_NORTH_ID = "00000000-0000-0000-0000-000000005002";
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
const FM_STANDARD_ID = "119a358a-dbce-5b64-9c19-3a8b3805a239";
const FM_SERVICE_ID = "204705db-a640-5a94-b676-eadea7cb45a1";
const FM_MANUAL_ID = "ca1cba46-98f5-50c6-a2e6-22b14fcd08b7";

const FULFILMENT_METHODS = [
  {
    id: FM_STANDARD_ID,
    code: "STANDARD",
    name: "Standard",
    is_active: true,
    allocation_mode: "AUTOMATIC",
    ship_complete: false,
    non_stock_invoicing: "WITH_GOODS",
    invoice_timing: "ON_DESPATCH",
    despatch_method_id: null,
    default_warehouse_id: null,
    version: 1,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: FM_SERVICE_ID,
    code: "SERVICE",
    name: "Service",
    is_active: true,
    allocation_mode: "AUTOMATIC",
    ship_complete: false,
    non_stock_invoicing: "STRAIGHT_TO_INVOICE",
    invoice_timing: "ON_ACKNOWLEDGEMENT",
    despatch_method_id: null,
    default_warehouse_id: null,
    version: 1,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: FM_MANUAL_ID,
    code: "MANUAL",
    name: "Manual allocation",
    is_active: true,
    allocation_mode: "MANUAL",
    ship_complete: false,
    non_stock_invoicing: "WITH_GOODS",
    invoice_timing: "ON_DESPATCH",
    despatch_method_id: null,
    default_warehouse_id: null,
    version: 1,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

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

function errorBody(
  message: string,
  code = "unprocessable",
  details: Record<string, unknown> | null = null,
) {
  return { error: { code, message, details, request_id: "test-req" } };
}

// ---------------------------------------------------------------------------
// Master rows
// ---------------------------------------------------------------------------

interface CustomerRow {
  id: string;
  code: string;
  name: string;
  is_active: boolean;
  payment_term_id: string | null;
  credit_limit: string;
  credit_hold: boolean;
  credit_warn_only: boolean;
  currency: string;
  vat_registration_number: string | null;
  tax_status: string | null;
  vat_code_id: string | null;
  customer_group_id: string | null;
  fulfilment_method_id?: string | null;
  email: string | null;
  phone: string | null;
  has_bank_details: boolean;
  account_number_masked: string | null;
  address_line1: string | null;
  address_line2: string | null;
  city: string | null;
  county: string | null;
  postcode: string | null;
  country_code: string | null;
  created_at: string;
  updated_at: string;
}

function seedCustomers(): CustomerRow[] {
  const base = {
    currency: "GBP",
    vat_registration_number: null,
    tax_status: null,
    vat_code_id: VAT_ID,
    customer_group_id: null,
    has_bank_details: false,
    account_number_masked: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
  return [
    {
      ...base,
      id: CUSTOMER_ACME_ID,
      code: "ACM-001",
      name: "Acme Manufacturing",
      fulfilment_method_id: FM_SERVICE_ID,
      is_active: true,
      payment_term_id: TERM_30_ID,
      credit_limit: "1000.00",
      credit_hold: false,
      credit_warn_only: false,
      email: "orders@acme.example",
      phone: "0113 496 1000",
      address_line1: "Unit 4, Canal Works",
      address_line2: "Armley",
      city: "Leeds",
      county: "West Yorkshire",
      postcode: "LS1 1AA",
      country_code: "GB",
    },
    {
      ...base,
      id: CUSTOMER_BETA_ID,
      code: "BET-002",
      name: "Beta Services",
      is_active: true,
      payment_term_id: TERM_30_ID,
      credit_limit: "500.00",
      credit_hold: false,
      credit_warn_only: true,
      email: "buying@beta.example",
      phone: "0161 496 2000",
      address_line1: "Pier 9",
      address_line2: null,
      city: "Manchester",
      county: null,
      postcode: "M1 1AA",
      country_code: "GB",
    },
    {
      ...base,
      id: CUSTOMER_HOLD_ID,
      code: "HLD-003",
      name: "Holdsworth Ltd",
      is_active: true,
      payment_term_id: TERM_30_ID,
      credit_limit: "2000.00",
      credit_hold: true,
      credit_warn_only: false,
      email: "ap@holdsworth.example",
      phone: "0121 496 3000",
      address_line1: "Foundry Yard",
      address_line2: null,
      city: "Birmingham",
      county: null,
      postcode: "B1 1BB",
      country_code: "GB",
    },
    {
      ...base,
      id: CUSTOMER_INACTIVE_ID,
      code: "INA-004",
      name: "Inactive Traders",
      is_active: false,
      payment_term_id: null,
      credit_limit: "0.00",
      credit_hold: false,
      credit_warn_only: false,
      email: null,
      phone: null,
      address_line1: null,
      address_line2: null,
      city: null,
      county: null,
      postcode: null,
      country_code: null,
    },
  ];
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

const PRODUCTS = [
  {
    id: P_STOCK_ID,
    sku: "STK-001",
    description: "Stock Widget",
    category_code: "GEN",
    category_name: "General",
    type_code: "STOCK",
    type_name: "Stock",
    uom_id: UOM_EA_ID,
    retail_price: "9.50",
    wac: "5.0000",
    lead_time_days: 3,
    net_weight_kg: "0.100",
    gross_weight_kg: "0.120",
    unit_volume_m3: "0.001",
    lot_tracked: false,
    lot_policy: null,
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
    updated_at: "2026-01-03T14:22:00Z",
  },
  {
    id: P_SERVICE_ID,
    sku: "SRV-001",
    description: "Installation Service",
    category_code: "GEN",
    category_name: "General",
    type_code: "SERVICE",
    type_name: "Service",
    uom_id: UOM_EA_ID,
    retail_price: "25.0000",
    wac: "0.0000",
    lead_time_days: 0,
    net_weight_kg: "0.000",
    gross_weight_kg: "0.000",
    unit_volume_m3: "0.000",
    lot_tracked: false,
    lot_policy: null,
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
    updated_at: "2026-01-03T14:22:00Z",
  },
  {
    id: P_CHARGE_ID,
    sku: "CHG-001",
    description: "Handling Charge",
    category_code: "GEN",
    category_name: "General",
    type_code: "CHARGE",
    type_name: "Charge",
    uom_id: UOM_EA_ID,
    retail_price: "4.0000",
    wac: "0.0000",
    lead_time_days: 0,
    net_weight_kg: "0.000",
    gross_weight_kg: "0.000",
    unit_volume_m3: "0.000",
    lot_tracked: false,
    lot_policy: null,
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
    updated_at: "2026-01-03T14:22:00Z",
  },
  {
    id: P_LONG_ID,
    sku: LONG_SKU,
    description: "Long SKU Widget",
    category_code: "GEN",
    category_name: "General",
    type_code: "STOCK",
    type_name: "Stock",
    uom_id: UOM_EA_ID,
    retail_price: "9.50",
    wac: "5.0000",
    lead_time_days: 3,
    net_weight_kg: "0.100",
    gross_weight_kg: "0.120",
    unit_volume_m3: "0.001",
    lot_tracked: false,
    lot_policy: null,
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
    updated_at: "2026-01-03T14:22:00Z",
  },
];

const PREVIEW_PRICES: Record<string, string> = {
  [P_STOCK_ID]: "9.50",
  [P_SERVICE_ID]: "25.00",
  [P_CHARGE_ID]: "4.00",
  [P_LONG_ID]: "9.50",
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

const LONG_VAT_CODE = {
  ...VAT_CODE,
  id: "00000000-0000-0000-0000-000000000599",
  code: "STANDARD",
};

const CHARGE_DEF = {
  id: CHARGE_DEF_ID,
  code: "FR-OUT",
  description: "Outbound freight",
  side: "SALES",
  basis: "FLAT",
  applies_per: "ORDER",
  rate: "5.0000",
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
};

interface DeliveryAddressRow {
  id: string;
  customer_id: string;
  code: string;
  name: string;
  same_as_billing: boolean;
  is_default: boolean;
  is_active: boolean;
  version: number;
  address_line1: string | null;
  address_line2: string | null;
  city: string | null;
  county: string | null;
  postcode: string | null;
  country_code: string | null;
}

const ACME_MAIN_ADDRESS_ID = "00000000-0000-0000-0000-000000000d01";
const ACME_CREWE_ADDRESS_ID = "00000000-0000-0000-0000-000000000d02";

/** Every customer has MAIN, the same as billing; Acme also has a depot. */
function seedDeliveryAddresses(customers: CustomerRow[]): DeliveryAddressRow[] {
  const main = customers.map((customer, index) => ({
    id: index === 0 ? ACME_MAIN_ADDRESS_ID : `${customer.id.slice(0, -3)}e0${index}`,
    customer_id: customer.id,
    code: "MAIN",
    name: "Main address",
    same_as_billing: true,
    is_default: true,
    is_active: true,
    version: 1,
    address_line1: customer.address_line1,
    address_line2: customer.address_line2,
    city: customer.city,
    county: customer.county,
    postcode: customer.postcode,
    country_code: customer.country_code,
  }));
  const depot = {
    ...main[0]!,
    id: ACME_CREWE_ADDRESS_ID,
    code: "CREWE",
    name: "Crewe depot",
    same_as_billing: false,
    is_default: false,
    address_line1: "Unit 9",
    address_line2: null,
    city: "Crewe",
    county: "Cheshire",
    postcode: "CW1 2AB",
  };
  const closed = {
    ...depot,
    id: "00000000-0000-0000-0000-000000000d03",
    code: "OLD",
    name: "Closed depot",
    is_active: false,
  };
  return [...main, depot, closed];
}

interface SoMockState {
  customers: CustomerRow[];
  deliveryAddresses: DeliveryAddressRow[];
  orders: MockRecord[];
  createdCount: number;
  createBodies: Array<Record<string, unknown>>;
  patchRequests: Array<{ body: Record<string, unknown>; ifMatch: string | undefined }>;
  ackBodies: Array<Record<string, unknown>>;
  cancelBodies: Array<Record<string, unknown>>;
  holdBodies: Array<{ customerId: string; action: string; reason: string }>;
  copyRequests: string[];
  requestLog: string[];
}

function customerById(state: SoMockState, id: string) {
  return state.customers.find((row) => row.id === id);
}

function warehouseById(id: string) {
  return WAREHOUSES.find((row) => row.id === id);
}

function productById(id: string) {
  return PRODUCTS.find((row) => row.id === id);
}

async function mockShared(page: Page, state: SoMockState) {
  await page.route("**/api/v1/fulfilment-methods**", async (route) => {
    const url = new URL(route.request().url());
    if (
      route.request().method() === "GET" &&
      url.pathname === "/api/v1/fulfilment-methods"
    ) {
      const isActive = url.searchParams.get("is_active");
      const rows =
        isActive === "true"
          ? FULFILMENT_METHODS.filter((method) => method.is_active)
          : FULFILMENT_METHODS;
      return json(route, JSON.parse(pagePayload(rows)));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/fulfilment-methods/company-default", (route) =>
    json(route, FULFILMENT_METHODS[0]),
  );
  await page.route("**/api/v1/customers**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/customers") {
      const isActive = url.searchParams.get("is_active");
      let rows = state.customers;
      if (isActive === "true") rows = rows.filter((row) => row.is_active);
      if (isActive === "false") rows = rows.filter((row) => !row.is_active);
      return json(route, JSON.parse(pagePayload(rows)));
    }
    const holdMatch = url.pathname.match(
      /^\/api\/v1\/customers\/([^/]+)\/(hold|unhold)$/,
    );
    if (request.method() === "POST" && holdMatch) {
      const body = request.postDataJSON() as Record<string, unknown>;
      const customer = customerById(state, holdMatch[1]);
      if (!customer) {
        return json(route, errorBody("Customer not found.", "not_found"), 404);
      }
      const reason = String(body.reason ?? "").trim();
      if (!reason) {
        return json(route, errorBody("A reason is required."), 422);
      }
      state.holdBodies.push({
        customerId: customer.id,
        action: holdMatch[2],
        reason,
      });
      state.requestLog.push(holdMatch[2] === "hold" ? "HOLD" : "UNHOLD");
      customer.credit_hold = holdMatch[2] === "hold";
      return json(route, customer, 200, `"${2}"`);
    }
    const addressesMatch = url.pathname.match(
      /^\/api\/v1\/customers\/([^/]+)\/delivery-addresses$/,
    );
    if (request.method() === "GET" && addressesMatch) {
      const search = (url.searchParams.get("search") ?? "").toLowerCase();
      const rows = state.deliveryAddresses
        .filter(
          (row) =>
            row.customer_id === addressesMatch[1] &&
            (url.searchParams.get("is_active") !== "true" || row.is_active) &&
            `${row.code} ${row.name} ${row.city ?? ""} ${row.postcode ?? ""}`
              .toLowerCase()
              .includes(search),
        )
        .sort((a, b) => Number(b.is_default) - Number(a.is_default));
      return json(route, JSON.parse(pagePayload(rows)));
    }
    const detailMatch = url.pathname.match(/^\/api\/v1\/customers\/([^/]+)$/);
    if (request.method() === "GET" && detailMatch) {
      const customer = customerById(state, detailMatch[1]);
      if (!customer) {
        return json(route, errorBody("Customer not found.", "not_found"), 404);
      }
      return json(route, customer, 200, `"2"`);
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
      return json(route, JSON.parse(pagePayload(PRODUCTS)));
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
      const body = route.request().postDataJSON() as Record<string, unknown>;
      const productId = String(body.product_id ?? "");
      const qty = Number(body.quantity ?? 0);
      const price = body.line_override_price
        ? String(body.line_override_price)
        : (PREVIEW_PRICES[productId] ?? "0");
      const disc = body.line_override_discount_pct
        ? Number(body.line_override_discount_pct)
        : 0;
      const total = Math.round(qty * Number(price) * (1 - disc / 100) * 100) / 100;
      return json(route, {
        unit_price: Number(price).toFixed(4),
        discount_pct: disc.toFixed(4),
        line_total: total.toFixed(2),
        source: body.line_override_price ? "LINE_OVERRIDE" : "RETAIL_PRICE",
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
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/dimensions") {
      return json(
        route,
        JSON.parse(
          pagePayload([
            {
              id: DIMENSION_ID,
              code: "DEPT",
              name: "Department",
              required_for: "NONE",
              default_value_id: null,
              is_active: true,
            },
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
            {
              id: DIMENSION_VALUE_OPS_ID,
              dimension_id: DIMENSION_ID,
              code: "OPS",
              name: "Operations",
              is_active: true,
            },
            {
              id: DIMENSION_VALUE_FIN_ID,
              dimension_id: DIMENSION_ID,
              code: "FIN",
              name: "Finance",
              is_active: true,
            },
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
// Stateful sales-order mock (shapes mirror backend schemas.py)
// ---------------------------------------------------------------------------

type MockRecord = Record<string, unknown>;

const STATUS_LABELS: Record<number, string> = {
  10: "Planned",
  20: "Entered",
  30: "Acknowledged",
  40: "Allocated",
  60: "Shipped",
  70: "Invoiced",
  90: "Closed",
  99: "Cancelled",
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function money(value: number): string {
  return round2(value).toFixed(2);
}

interface MockLineInput {
  id?: string | null;
  product_id: string;
  quantity: string;
  unit_price?: string | null;
  discount_percent?: string | null;
  dimensions?: Record<string, string> | Array<Record<string, unknown>> | null;
  dimension_override_reason?: string | null;
}

let mockLineCounter = 0;

function computeLine(
  state: SoMockState,
  input: MockLineInput,
  lineNumber: number,
  fulfilmentStatus = "unfulfilled",
): MockRecord {
  mockLineCounter += 1;
  const product = productById(input.product_id);
  const qty = Number(input.quantity);
  const price = input.unit_price
    ? Number(input.unit_price)
    : Number(PREVIEW_PRICES[input.product_id] ?? "0");
  const disc = Number(input.discount_percent ?? "0");
  const net = round2(qty * price * (1 - disc / 100));
  const vat = round2(net * 0.2);
  let dimensions: Array<Record<string, unknown>> = [];
  if (input.dimensions && !Array.isArray(input.dimensions)) {
    dimensions = Object.entries(input.dimensions).map(
      ([dimension_id, value_id]) => ({
        dimension_id,
        value_id,
        dimension_code: "DEPT",
        value_code: "OPS",
      }),
    );
  }
  void state;
  return {
    id:
      input.id ??
      `00000000-0000-0000-0000-0000000020${String(mockLineCounter).padStart(2, "0")}`,
    line_number: lineNumber,
    product_id: input.product_id,
    product_sku: product?.sku ?? "UNKNOWN",
    product_description: product?.description ?? "",
    product_type_code: product?.type_code ?? "STOCK",
    uom_id: UOM_EA_ID,
    uom_code: "EA",
    stock_uom_id: UOM_EA_ID,
    stock_uom_code: "EA",
    sales_uom_conversion: "1.0000",
    gross_weight_kg: product?.gross_weight_kg ?? "0.000",
    unit_volume_m3: product?.unit_volume_m3 ?? "0.000",
    warehouse_id: WAREHOUSE_MAIN_ID,
    warehouse_code: "MAIN",
    quantity: qty.toFixed(4),
    unit_price: price.toFixed(4),
    discount_percent: disc.toFixed(4),
    price_source: input.unit_price ? "LINE_OVERRIDE" : "RETAIL_PRICE",
    is_price_override: Boolean(input.unit_price),
    vat_code_id: VAT_ID,
    vat_rate_pct: "20.0000",
    net_amount: money(net),
    vat_amount: money(vat),
    gross_amount: money(net + vat),
    fulfilment_status: fulfilmentStatus,
    quantity_allocated: "0.0000",
    quantity_fulfilled: "0.0000",
    quantity_invoiced: "0.0000",
    quantity_closed: "0.0000",
    closed_by: null,
    closed_at: null,
    close_reason: null,
    dimensions,
    source_document_type: null,
    source_document_id: null,
    source_line_id: null,
  };
}

function computeCharge(
  input: {
    charge_definition_id: string;
    override_amount?: string | null;
    override_reason?: string | null;
    is_overridden?: boolean | null;
  },
  lineNumber: number,
): MockRecord {
  const amount = 5;
  const effective = input.override_amount ? Number(input.override_amount) : amount;
  const vat = round2(effective * 0.2);
  return {
    id: `00000000-0000-0000-0000-0000000030${String(lineNumber).padStart(2, "0")}`,
    line_number: lineNumber,
    charge_definition_id: CHARGE_DEF_ID,
    definition_code: CHARGE_DEF.code,
    definition_name: CHARGE_DEF.description,
    side: "SALES",
    basis: "FLAT",
    applies_per: "ORDER",
    rate: "5.0000",
    basis_quantity: "1.0000",
    amount: money(amount),
    vat_code_id: VAT_ID,
    vat_rate_pct: "20.0000",
    account_role: "SALES_REVENUE",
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
  customerId: string;
  warehouseId: string;
  orderDate: string;
  requiredDate: string | null;
  lines: Array<{ productId: string; qty: string; fulfilment?: string }>;
  reference?: string;
}

function seedOrder(state: SoMockState, opts: SeedOptions): MockRecord {
  const customer = customerById(state, opts.customerId);
  const address = state.deliveryAddresses.find(
    (row) => row.customer_id === opts.customerId && row.is_default,
  );
  const warehouse = warehouseById(opts.warehouseId);
  const lines = opts.lines.map((line, index) =>
    computeLine(
      state,
      { product_id: line.productId, quantity: line.qty },
      index + 1,
      line.fulfilment ?? "unfulfilled",
    ),
  );
  const totals = totalsOf(lines, []);
  return {
    id: opts.id,
    document_type: "SALES_ORDER",
    document_number: opts.number,
    status: opts.status,
    status_label: STATUS_LABELS[opts.status],
    version: 3,
    currency_code: "GBP",
    customer_id: customer?.id ?? null,
    customer_code: customer?.code ?? null,
    customer_name: customer?.name ?? null,
    customer_address_line1: customer?.address_line1 ?? null,
    customer_address_line2: customer?.address_line2 ?? null,
    customer_city: customer?.city ?? null,
    customer_county: customer?.county ?? null,
    customer_postcode: customer?.postcode ?? null,
    customer_country_code: customer?.country_code ?? null,
    delivery_address_id: address?.id ?? null,
    delivery_address_name: address?.name ?? null,
    delivery_address_line1: customer?.address_line1 ?? null,
    delivery_address_line2: customer?.address_line2 ?? null,
    delivery_city: customer?.city ?? null,
    delivery_county: customer?.county ?? null,
    delivery_postcode: customer?.postcode ?? null,
    delivery_country_code: customer?.country_code ?? null,
    warehouse_id: warehouse?.id ?? null,
    warehouse_code: warehouse?.code ?? null,
    warehouse_name: warehouse?.name ?? null,
    fulfilment_method_id: FM_STANDARD_ID,
    fulfilment_method_code: "STANDARD",
    fulfilment_method_name: "Standard",
    fulfilment_allocation_mode: "AUTOMATIC",
    fulfilment_ship_complete: false,
    fulfilment_non_stock_invoicing: "WITH_GOODS",
    fulfilment_invoice_timing: "ON_DESPATCH",
    fulfilment_despatch_method_id: null,
    fulfilment_default_warehouse_id: null,
    order_date: opts.orderDate,
    required_date: opts.requiredDate,
    due_date: opts.requiredDate ? "2027-01-09" : null,
    payment_term_id: customer?.payment_term_id ?? null,
    payment_term_code: "NET30",
    price_list_id: null,
    reference: opts.reference ?? null,
    ...totals,
    acknowledged_by:
      opts.status >= 30 && opts.status !== 99 ? "MSBUK1" : null,
    acknowledged_at:
      opts.status >= 30 && opts.status !== 99 ? "2026-12-06T09:00:00Z" : null,
    credit_exposure_at_acknowledgement:
      opts.status >= 30 && opts.status !== 99 ? totals.grand_total : null,
    credit_override_reason: null,
    credit_override_by: null,
    credit_override_at: null,
    approval_id: null,
    cancelled_by: opts.status === 99 ? "MSBUK1" : null,
    cancelled_at: opts.status === 99 ? "2026-12-06T10:00:00Z" : null,
    cancel_reason: opts.status === 99 ? "Duplicate order" : null,
    closed_by: opts.status === 90 ? "MSBUK1" : null,
    closed_at: opts.status === 90 ? "2026-12-06T11:00:00Z" : null,
    created_by: "MSBUK1",
    created_at: "2026-12-05T08:00:00Z",
    updated_at: "2026-12-06T09:00:00Z",
    lines,
    charges: [] as MockRecord[],
  };
}

function newSoState(): SoMockState {
  const customers = seedCustomers();
  const state: SoMockState = {
    customers,
    deliveryAddresses: seedDeliveryAddresses(customers),
    orders: [],
    createdCount: 0,
    createBodies: [],
    patchRequests: [],
    ackBodies: [],
    cancelBodies: [],
    holdBodies: [],
    copyRequests: [],
    requestLog: [],
  };
  state.orders = [
    seedOrder(state, {
      id: ORDER_A_ID,
      number: "SO-20261205-001",
      status: 20,
      customerId: CUSTOMER_ACME_ID,
      warehouseId: WAREHOUSE_MAIN_ID,
      orderDate: "2026-12-05",
      requiredDate: "2026-12-20",
      lines: [{ productId: P_STOCK_ID, qty: "2" }],
    }),
    seedOrder(state, {
      id: ORDER_B_ID,
      number: "SO-20261204-002",
      status: 10,
      customerId: CUSTOMER_BETA_ID,
      warehouseId: WAREHOUSE_MAIN_ID,
      orderDate: "2026-12-04",
      requiredDate: null,
      lines: [],
    }),
    seedOrder(state, {
      id: ORDER_C_ID,
      number: "SO-20261204-003",
      status: 30,
      customerId: CUSTOMER_ACME_ID,
      warehouseId: WAREHOUSE_NORTH_ID,
      orderDate: "2026-12-04",
      requiredDate: "2026-12-18",
      lines: [
        { productId: P_STOCK_ID, qty: "4" },
        { productId: P_SERVICE_ID, qty: "1", fulfilment: "service-completed" },
      ],
    }),
    seedOrder(state, {
      id: ORDER_D_ID,
      number: "SO-20261203-001",
      status: 20,
      customerId: CUSTOMER_HOLD_ID,
      warehouseId: WAREHOUSE_MAIN_ID,
      orderDate: "2026-12-03",
      requiredDate: "2026-12-20",
      lines: [{ productId: P_STOCK_ID, qty: "1" }],
    }),
    seedOrder(state, {
      id: ORDER_E_ID,
      number: "SO-20261203-002",
      status: 20,
      customerId: CUSTOMER_BETA_ID,
      warehouseId: WAREHOUSE_MAIN_ID,
      orderDate: "2026-12-03",
      requiredDate: "2026-12-20",
      lines: [{ productId: P_STOCK_ID, qty: "60" }],
    }),
    seedOrder(state, {
      id: ORDER_F_ID,
      number: "SO-20261202-001",
      status: 20,
      customerId: CUSTOMER_ACME_ID,
      warehouseId: WAREHOUSE_MAIN_ID,
      orderDate: "2026-12-02",
      requiredDate: "2026-12-20",
      lines: [{ productId: P_STOCK_ID, qty: "100" }],
    }),
    seedOrder(state, {
      id: ORDER_G_ID,
      number: "SO-20261130-001",
      status: 99,
      customerId: CUSTOMER_ACME_ID,
      warehouseId: WAREHOUSE_MAIN_ID,
      orderDate: "2026-11-30",
      requiredDate: "2026-12-10",
      lines: [{ productId: P_STOCK_ID, qty: "3" }],
    }),
  ];
  return state;
}

function strictValidationError(
  state: SoMockState,
  body: Record<string, unknown>,
): string | null {
  const customerId = body.customer_id ? String(body.customer_id) : null;
  if (!customerId) return "A sales order needs a customer.";
  const customer = customerById(state, customerId);
  if (customer && !customer.is_active) {
    return `Customer '${customer.code}' is inactive and cannot receive new orders.`;
  }
  if (customer && customer.credit_hold) {
    return `Customer '${customer.code}' is on credit hold and cannot receive new orders.`;
  }
  if (!body.warehouse_id) return "A sales order needs a warehouse.";
  const lines = (body.lines as MockLineInput[] | undefined) ?? [];
  if (lines.length === 0) return "A sales order needs at least one line.";
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line || Number(line.quantity) <= 0) {
      return `Line ${index + 1}: quantity must be greater than zero.`;
    }
  }
  if (!body.required_date) {
    return "An entered sales order needs a required date.";
  }
  return null;
}

/** The order's address fields for a saved or typed address (CDA-04, CDA-05). */
function deliveryFields(state: SoMockState, body: Record<string, unknown>) {
  const saved = state.deliveryAddresses.find(
    (row) => row.id === body.delivery_address_id,
  );
  const typed = (key: string) => (body[key] as string | null | undefined) ?? null;
  return {
    delivery_address_id: saved?.id ?? null,
    delivery_address_name: saved?.name ?? null,
    delivery_address_line1: saved ? saved.address_line1 : typed("delivery_address_line1"),
    delivery_address_line2: saved ? saved.address_line2 : typed("delivery_address_line2"),
    delivery_city: saved ? saved.city : typed("delivery_city"),
    delivery_county: saved ? saved.county : typed("delivery_county"),
    delivery_postcode: saved ? saved.postcode : typed("delivery_postcode"),
    delivery_country_code: saved ? saved.country_code : typed("delivery_country_code"),
  };
}

function applyBodyToOrder(
  state: SoMockState,
  order: MockRecord,
  body: Record<string, unknown>,
) {
  const customer = body.customer_id
    ? customerById(state, String(body.customer_id))
    : undefined;
  const warehouse = body.warehouse_id
    ? warehouseById(String(body.warehouse_id))
    : undefined;
  if ("customer_id" in body) {
    order.customer_id = (body.customer_id as string | null) ?? null;
    order.customer_code = customer?.code ?? null;
    order.customer_name = customer?.name ?? null;
    order.customer_address_line1 = customer?.address_line1 ?? null;
    order.customer_address_line2 = customer?.address_line2 ?? null;
    order.customer_city = customer?.city ?? null;
    order.customer_county = customer?.county ?? null;
    order.customer_postcode = customer?.postcode ?? null;
    order.customer_country_code = customer?.country_code ?? null;
  }
  if ("warehouse_id" in body) {
    order.warehouse_id = (body.warehouse_id as string | null) ?? null;
    order.warehouse_code = warehouse?.code ?? null;
    order.warehouse_name = warehouse?.name ?? null;
  }
  if ("order_date" in body && body.order_date) order.order_date = body.order_date;
  if ("required_date" in body) {
    order.required_date = (body.required_date as string | null) ?? null;
  }
  if ("payment_term_id" in body) {
    order.payment_term_id = (body.payment_term_id as string | null) ?? null;
    order.payment_term_code = body.payment_term_id ? "NET30" : null;
  }
  if ("price_list_id" in body) {
    order.price_list_id = (body.price_list_id as string | null) ?? null;
  }
  if ("fulfilment_method_id" in body && body.fulfilment_method_id) {
    const method = FULFILMENT_METHODS.find(
      (row) => row.id === body.fulfilment_method_id,
    );
    order.fulfilment_method_id = method?.id ?? FM_STANDARD_ID;
    order.fulfilment_method_code = method?.code ?? "STANDARD";
    order.fulfilment_method_name = method?.name ?? "Standard";
    order.fulfilment_allocation_mode = method?.allocation_mode ?? "AUTOMATIC";
    order.fulfilment_ship_complete = method?.ship_complete ?? false;
    order.fulfilment_non_stock_invoicing =
      method?.non_stock_invoicing ?? "WITH_GOODS";
    order.fulfilment_invoice_timing = method?.invoice_timing ?? "ON_DESPATCH";
  }
  if ("reference" in body) order.reference = (body.reference as string | null) ?? null;
  // Sending back the saved address the order already has changes nothing.
  if (
    "delivery_address_id" in body &&
    (body.delivery_address_id === null ||
      body.delivery_address_id !== order.delivery_address_id)
  ) {
    Object.assign(order, deliveryFields(state, body));
  }

  let lines: MockRecord[] = [];
  if (Array.isArray(body.lines)) {
    lines = (body.lines as MockLineInput[]).map((line, index) =>
      computeLine(state, line, index + 1),
    );
  } else if (Array.isArray(order.lines)) {
    lines = order.lines as MockRecord[];
  }
  let charges: MockRecord[] = [];
  if (Array.isArray(body.charges)) {
    charges = (
      body.charges as Array<Parameters<typeof computeCharge>[0]>
    ).map((charge, index) => computeCharge(charge, index + 1));
  } else if (Array.isArray(order.charges)) {
    charges = order.charges as MockRecord[];
  }
  order.lines = lines;
  order.charges = charges;
  Object.assign(order, totalsOf(lines, charges));
  order.version = Number(order.version ?? 1) + 1;
  order.updated_at = "2026-12-10T09:00:00Z";
}

function listRowOf(order: MockRecord): MockRecord {
  const { lines: _lines, charges: _charges, ...rest } = order;
  void _lines;
  void _charges;
  return rest;
}

async function mockSalesOrders(page: Page, state: SoMockState) {
  await page.route("**/api/v1/sales-orders**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/v1/sales-orders", "") || "";
    const method = request.method();

    if (method === "GET" && path === "") {
      const statusParam = url.searchParams.get("status");
      const customerParam = url.searchParams.get("customer_id");
      const warehouseParam = url.searchParams.get("warehouse_id");
      const searchParam = url.searchParams.get("search")?.toLowerCase();
      let rows = state.orders;
      if (statusParam) rows = rows.filter((o) => Number(o.status) === Number(statusParam));
      if (customerParam) rows = rows.filter((o) => o.customer_id === customerParam);
      if (warehouseParam) rows = rows.filter((o) => o.warehouse_id === warehouseParam);
      if (searchParam) {
        rows = rows.filter((o) =>
          `${o.document_number} ${o.customer_name ?? ""} ${o.reference ?? ""}`
            .toLowerCase()
            .includes(searchParam),
        );
      }
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("page_size") ?? "8");
      const total = rows.length;
      const paged = rows.slice((pageNumber - 1) * pageSize, pageNumber * pageSize);
      const open = state.orders.filter((o) =>
        [20, 30, 40, 50, 60].includes(Number(o.status)),
      );
      const summary = {
        open_so_count: open.length,
        open_customer_count: new Set(open.map((o) => o.customer_id)).size,
        value_on_order: money(
          open.reduce((acc, o) => acc + Number(o.grand_total ?? 0), 0),
        ),
        overdue_count: open.filter(
          (o) =>
            o.required_date &&
            String(o.required_date) < "2026-12-10",
        ).length,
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
        const strictError = strictValidationError(state, body);
        if (strictError) {
          return json(route, errorBody(strictError), 422);
        }
      }
      state.createdCount += 1;
      const customer = body.customer_id
        ? customerById(state, String(body.customer_id))
        : undefined;
      const warehouse = body.warehouse_id
        ? warehouseById(String(body.warehouse_id))
        : undefined;
      const linesInput = (body.lines as MockLineInput[] | undefined) ?? [];
      const lines = linesInput.map((line, index) =>
        computeLine(state, line, index + 1),
      );
      const chargesInput =
        (body.charges as Array<Parameters<typeof computeCharge>[0]> | undefined) ??
        [];
      const charges = chargesInput.map((charge, index) =>
        computeCharge(charge, index + 1),
      );
      const order: MockRecord = {
        id: `00000000-0000-0000-0000-0000000010${String(10 + state.createdCount).padStart(2, "0")}`,
        document_type: "SALES_ORDER",
        document_number: `SO-20261210-${String(10 + state.createdCount).padStart(3, "0")}`,
        status: initialStatus,
        status_label: STATUS_LABELS[initialStatus],
        version: 1,
        currency_code: "GBP",
        customer_id: customer?.id ?? body.customer_id ?? null,
        customer_code: customer?.code ?? null,
        customer_name: customer?.name ?? null,
        customer_address_line1: customer?.address_line1 ?? null,
        customer_address_line2: customer?.address_line2 ?? null,
        customer_city: customer?.city ?? null,
        customer_county: customer?.county ?? null,
        customer_postcode: customer?.postcode ?? null,
        customer_country_code: customer?.country_code ?? null,
        ...deliveryFields(state, body),
        warehouse_id: warehouse?.id ?? body.warehouse_id ?? null,
        warehouse_code: warehouse?.code ?? null,
        warehouse_name: warehouse?.name ?? null,
        fulfilment_method_id: (body.fulfilment_method_id as string | null) ?? FM_STANDARD_ID,
        fulfilment_method_code:
          FULFILMENT_METHODS.find((m) => m.id === body.fulfilment_method_id)?.code ??
          "STANDARD",
        fulfilment_method_name:
          FULFILMENT_METHODS.find((m) => m.id === body.fulfilment_method_id)?.name ??
          "Standard",
        fulfilment_allocation_mode: "AUTOMATIC",
        fulfilment_ship_complete: false,
        fulfilment_non_stock_invoicing: "WITH_GOODS",
        fulfilment_invoice_timing: "ON_DESPATCH",
        fulfilment_despatch_method_id: null,
        fulfilment_default_warehouse_id: null,
        order_date: (body.order_date as string | null) ?? "2026-12-10",
        required_date:
          (body.required_date as string | null) ??
          (initialStatus === 20 ? "2026-12-17" : null),
        due_date: "2027-01-09",
        payment_term_id: (body.payment_term_id as string | null) ?? null,
        payment_term_code: body.payment_term_id ? "NET30" : null,
        price_list_id: (body.price_list_id as string | null) ?? null,
        reference: (body.reference as string | null) ?? null,
        ...totalsOf(lines, charges),
        acknowledged_by: null,
        acknowledged_at: null,
        credit_exposure_at_acknowledgement: null,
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
        created_at: "2026-12-10T09:00:00Z",
        updated_at: "2026-12-10T09:00:00Z",
        lines,
        charges,
      };
      state.orders = [order, ...state.orders];
      return json(route, order, 201, '"1"');
    }

    const billingMatch = path.match(/^\/([^/]+)\/update-billing-address$/);
    if (method === "POST" && billingMatch) {
      const order = state.orders.find((row) => row.id === billingMatch[1])!;
      const customer = customerById(state, String(order.customer_id))!;
      Object.assign(order, {
        customer_address_line1: customer.address_line1,
        customer_address_line2: customer.address_line2,
        customer_city: customer.city,
        customer_county: customer.county,
        customer_postcode: customer.postcode,
        customer_country_code: customer.country_code,
        version: Number(order.version) + 1,
      });
      state.requestLog.push("UPDATE_BILLING_ADDRESS");
      return json(route, order, 200, `"${String(order.version)}"`);
    }

    const copyMatch = path.match(/^\/([^/]+)\/copy$/);
    if (method === "POST" && copyMatch) {
      const source = state.orders.find((row) => row.id === copyMatch[1]);
      if (!source) {
        return json(route, errorBody("Sales order not found.", "not_found"), 404);
      }
      state.copyRequests.push(source.id as string);
      state.requestLog.push("COPY");
      state.createdCount += 1;
      const lines = ((source.lines as MockRecord[]) ?? []).map((line, index) =>
        computeLine(
          state,
          {
            product_id: String(line.product_id),
            quantity: String(line.quantity),
            unit_price: line.is_price_override ? String(line.unit_price) : null,
            discount_percent: String(line.discount_percent),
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
        document_number: `SO-20261210-${String(900 + state.createdCount).padStart(3, "0")}`,
        status: 10,
        status_label: STATUS_LABELS[10],
        version: 1,
        order_date: new Date().toISOString().slice(0, 10),
        acknowledged_by: null,
        acknowledged_at: null,
        credit_exposure_at_acknowledgement: null,
        credit_override_reason: null,
        credit_override_by: null,
        credit_override_at: null,
        approval_id: null,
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
      /^\/([^/]+)\/(enter|plan|acknowledge|cancel|close-short)$/,
    );

    if (method === "GET" && detailMatch) {
      const order = state.orders.find((row) => row.id === detailMatch[1]);
      if (!order) {
        return json(route, errorBody("Sales order not found.", "not_found"), 404);
      }
      return json(route, order, 200, `"${String(order.version)}"`);
    }

    if (method === "PATCH" && detailMatch) {
      const order = state.orders.find((row) => row.id === detailMatch[1]);
      if (!order) {
        return json(route, errorBody("Sales order not found.", "not_found"), 404);
      }
      const body = request.postDataJSON() as Record<string, unknown>;
      const ifMatch = request.headers()["if-match"];
      state.patchRequests.push({ body, ifMatch });
      state.requestLog.push("PATCH");
      if (Number(order.status) === 20) {
        const strictError = strictValidationError(state, body);
        if (strictError) {
          return json(route, errorBody(strictError), 422);
        }
      }
      applyBodyToOrder(state, order, body);
      return json(route, order, 200, `"${String(order.version)}"`);
    }

    if (method === "POST" && commandMatch) {
      const order = state.orders.find((row) => row.id === commandMatch[1]);
      if (!order) {
        return json(route, errorBody("Sales order not found.", "not_found"), 404);
      }
      const action = commandMatch[2];
      state.requestLog.push(action.toUpperCase().replace("-", "_"));
      const currentStatus = Number(order.status);
      let ackExtra: MockRecord = {};
      if (action === "enter") {
        if (currentStatus !== 10) {
          return json(
            route,
            errorBody("Only a Planned (10) sales order can be entered.", "conflict"),
            409,
          );
        }
        const lines = (order.lines as MockRecord[]) ?? [];
        const strictError = !order.customer_id
          ? "A sales order needs a customer."
          : !order.warehouse_id
            ? "A sales order needs a warehouse."
            : lines.length === 0
              ? "A sales order needs at least one line."
              : !order.required_date
                ? "A sales order needs a required date before it can be entered."
                : null;
        if (strictError) {
          return json(route, errorBody(strictError), 422);
        }
        order.status = 20;
        order.status_label = STATUS_LABELS[20];
      } else if (action === "plan") {
        if (currentStatus !== 20) {
          return json(
            route,
            errorBody(
              "Only an Entered (20) sales order can be returned to Planned.",
              "conflict",
            ),
            409,
          );
        }
        order.status = 10;
        order.status_label = STATUS_LABELS[10];
      } else if (action === "acknowledge") {
        const body = (request.postDataJSON() ?? {}) as Record<string, unknown>;
        state.ackBodies.push(body);
        if (currentStatus !== 20) {
          return json(
            route,
            errorBody(
              "Only an Entered (20) sales order can be acknowledged.",
              "conflict",
            ),
            409,
          );
        }
        const customer = order.customer_id
          ? customerById(state, String(order.customer_id))
          : undefined;
        if (customer && customer.credit_hold) {
          return json(
            route,
            errorBody(
              `Customer '${customer.code}' is on credit hold; acknowledgment is blocked.`,
              "conflict",
              { field: "customer_id", reason: "customer_on_hold" },
            ),
            409,
          );
        }
        const exposure = String(order.grand_total ?? "0.00");
        const limit = customer?.credit_limit ?? "0.00";
        const overLimit = Number(exposure) > Number(limit);
        const overrideReason = String(body.credit_override_reason ?? "").trim();
        let warning: string | null = null;
        let overrideUsed = false;
        if (overLimit) {
          if (customer?.credit_warn_only) {
            warning = `Credit exposure ${exposure} exceeds the customer's credit limit ${limit} (warn-only); proceeding.`;
          } else if (overrideReason) {
            overrideUsed = true;
          } else {
            return json(
              route,
              errorBody(
                "Credit exposure would exceed the customer's credit limit; acknowledgment is blocked.",
                "conflict",
                {
                  field: "credit_limit",
                  reason: "credit_limit_exceeded",
                  credit_exposure: exposure,
                  credit_limit: limit,
                },
              ),
              409,
            );
          }
        }
        const stockLines = ((order.lines as MockRecord[]) ?? []).filter(
          (line) =>
            !["SERVICE", "CHARGE"].includes(
              String(line.product_type_code ?? "").toUpperCase(),
            ),
        );
        // Stub allocation port (feature 16 not built): allocates nothing.
        ackExtra = {
          credit_exposure: exposure,
          credit_limit: limit,
          credit_warning: warning,
          credit_override_used: overrideUsed,
          allocation_requested_lines: stockLines.length,
          allocation_allocated_lines: 0,
          allocation_shortfall_lines: stockLines.length,
        };
        order.status = 30;
        order.status_label = STATUS_LABELS[30];
        order.acknowledged_by = "MSBUK1";
        order.acknowledged_at = "2026-12-10T09:30:00Z";
        order.credit_exposure_at_acknowledgement = exposure;
        if (overrideUsed) {
          order.credit_override_reason = overrideReason;
          order.credit_override_by = "MSBUK1";
          order.credit_override_at = "2026-12-10T09:30:00Z";
        }
      } else if (action === "cancel") {
        const body = request.postDataJSON() as Record<string, unknown>;
        state.cancelBodies.push(body);
        const reason = String(body.reason ?? "").trim();
        if (!reason) {
          return json(route, errorBody("A reason is required."), 422);
        }
        if (![10, 20, 30].includes(currentStatus)) {
          return json(
            route,
            errorBody("This sales order cannot be cancelled.", "conflict"),
            409,
          );
        }
        order.status = 99;
        order.status_label = STATUS_LABELS[99];
        order.cancelled_by = "MSBUK1";
        order.cancelled_at = "2026-12-10T09:30:00Z";
        order.cancel_reason = reason;
      } else if (action === "close-short") {
        const body = request.postDataJSON() as Record<string, unknown>;
        const reason = String(body.reason ?? "").trim();
        if (!reason) {
          return json(route, errorBody("A reason is required."), 422);
        }
        if (![30, 40].includes(currentStatus)) {
          return json(
            route,
            errorBody(
              "Only an Acknowledged (30) or Allocated (40) sales order can be closed short.",
              "conflict",
            ),
            409,
          );
        }
        order.status = 90;
        order.status_label = STATUS_LABELS[90];
        order.closed_by = "MSBUK1";
        order.closed_at = "2026-12-10T09:30:00Z";
      }
      order.version = Number(order.version ?? 1) + 1;
      order.updated_at = "2026-12-10T09:30:00Z";
      return json(route, { ...order, ...ackExtra }, 200, `"${String(order.version)}"`);
    }

    return route.fallback();
  });
}

async function setup(page: Page, permissions: string[] = FULL_PERMISSIONS) {
  const state = newSoState();
  await mockSession(page, permissions);
  await mockShared(page, state);
  await mockSalesOrders(page, state);
  return state;
}

async function pickCustomer(page: Page, name: string) {
  await page.getByRole("button", { name: "Browse customer" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Select customer" }),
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

function todayPlus(days: number): string {
  const now = new Date();
  const date = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days),
  );
  return date.toISOString().slice(0, 10);
}

test("list renders KPIs, status labels and required dates, and applies filters", async ({
  page,
}) => {
  await setup(page);
  await page.goto("/sales/sales-orders");

  await expect(
    page.getByRole("heading", { name: "Sales orders", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Open SOs")).toBeVisible();
  await expect(page.getByText("Value on order")).toBeVisible();
  await expect(page.getByText("Overdue", { exact: true })).toBeVisible();
  await expect(page.getByText("Open customers")).toBeVisible();

  const table = page.locator(".data-table");
  await expect(table.getByText("Entered").first()).toBeVisible();
  await expect(table.locator(".status-pill", { hasText: "Planned" }).first()).toBeVisible();
  await expect(table.getByText("Acknowledged").first()).toBeVisible();
  await expect(table.getByText("Acme Manufacturing").first()).toBeVisible();
  await expect(table.getByText("2026-12-20").first()).toBeVisible();
  await expect(page.getByText("Showing 01–07 of 07 sales orders")).toBeVisible();

  // Search filter (applied only on APPLY).
  await page.locator("#so-list-search").fill("Holdsworth");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(table.getByText("SO-20261203-001")).toBeVisible();
  await expect(table.getByText("SO-20261205-001")).toHaveCount(0);

  // Status filter for Planned orders.
  await page.getByRole("button", { name: "Reset" }).click();
  await page.getByRole("button", { name: "Planned", exact: true }).click();
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(table.getByText("SO-20261204-002")).toBeVisible();
  await expect(table.getByText("SO-20261205-001")).toHaveCount(0);
});

test("UI-02 every status has a word and an icon, not only a colour", async ({ page }) => {
  await setup(page);
  await page.goto("/sales/sales-orders");

  const pills = page.locator("table .status-pill");
  await expect(pills.first()).toBeVisible();
  for (const pill of await pills.all()) {
    await expect(pill).toHaveText(/\w/);
    await expect(pill.locator("svg")).toHaveCount(1);
  }
});

test("route guard sends a session without the view scope to /denied", async ({
  page,
}) => {
  await setup(page, ["dashboard:view"]);
  await page.goto("/sales/sales-orders");
  await expect(page).toHaveURL(/\/denied\?scope=sales%3Aorder%3Aview/);
  await expect(
    page.getByRole("heading", { name: "Access denied" }),
  ).toBeVisible();
  await expect(page.getByText("sales:order:view").first()).toBeVisible();
});

test("required date defaults to today plus the sales lead time from settings", async ({
  page,
}) => {
  await setup(page);
  await page.goto("/sales/sales-orders/new");
  await expect(
    page.getByRole("heading", { name: "New sales order" }),
  ).toBeVisible();
  await expect(page.locator("#so-required-date")).toHaveValue(todayPlus(7));
  await expect(
    page.getByText("Defaults to today + 7 days (sales lead time)"),
  ).toBeVisible();
});

test("new Entered sales order posts snapshot lines with resolved pricing and delivery defaults", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto("/sales/sales-orders/new");
  await expect(
    page.getByRole("heading", { name: "New sales order" }),
  ).toBeVisible();
  // Toggle defaults to Entered.
  await expect(
    page.getByRole("button", { name: "Entered", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");

  await pickCustomer(page, "Acme Manufacturing");
  // CDA-04: the customer's default delivery address is filled in.
  await expect(page.locator("#so-delivery-address")).toHaveValue("Main address");
  await expect(page.locator("#so-delivery-city")).toHaveValue("Leeds");
  await expect(page.locator("#so-delivery-postcode")).toHaveValue("LS1 1AA");

  await page.locator("#so-warehouse").selectOption(WAREHOUSE_MAIN_ID);

  await pickProduct(page, 1, "STK-001");
  await page.locator("#so-line-0-quantity").fill("10");
  // Resolved price from the pricing preview (blank unit price = resolve).
  await expect(page.getByTestId("so-resolved-price-0")).toContainText("£9.50");
  await expect(page.getByTestId("so-line-type-0")).toContainText("Stock");
  await page.locator("#so-line-0-discount").fill("10");
  await expect(page.getByTestId("so-line-total-0")).toHaveText("£85.50");

  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: "SO-20261210-011" })).toBeVisible();

  const body = state.createBodies[0];
  expect(body).toMatchObject({
    initial_status: 20,
    customer_id: CUSTOMER_ACME_ID,
    warehouse_id: WAREHOUSE_MAIN_ID,
    delivery_address_id: ACME_MAIN_ADDRESS_ID,
  });
  // A saved address is sent by id alone; the server takes the values.
  expect(body).not.toHaveProperty("delivery_city");
  const createdLines = body?.lines as Array<Record<string, unknown>>;
  expect(createdLines[0]).toMatchObject({
    product_id: P_STOCK_ID,
    quantity: "10",
    discount_percent: "10",
  });
  // Blank unit price: the server resolves it, nothing authoritative sent.
  expect(createdLines[0]).not.toHaveProperty("unit_price");

  // Server totals: net 85.50 + VAT 17.10.
  await expect(page.getByTestId("so-subtotal")).toHaveText("£85.50");
  await expect(page.getByTestId("so-vat")).toHaveText("£17.10");
  await expect(page.getByTestId("so-grand-total")).toHaveText("£102.60");
  await expect(page.locator(".status-pill", { hasText: "Entered" }).first()).toBeVisible();
  await expect(page.locator("#so-due-date")).toHaveValue("2027-01-09");
});

test("planned order saves incomplete, ENTER is blocked until complete, then succeeds", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/sales/sales-orders/${ORDER_B_ID}`);
  await expect(
    page.getByRole("heading", { name: "SO-20261204-002" }),
  ).toBeVisible();
  await expect(page.locator(".status-pill", { hasText: "Planned" }).first()).toBeVisible();

  // ENTER with no lines / no required date: server validation, shown plainly.
  await page.getByRole("button", { name: "Enter" }).click();
  await expect(
    page.getByText("A sales order needs at least one line."),
  ).toBeVisible();

  // Complete the order, then ENTER succeeds.
  await pickProduct(page, 1, "STK-001");
  await page.locator("#so-line-0-quantity").fill("2");
  await page.locator("#so-required-date").fill("2026-12-22");
  const logBefore = state.requestLog.length;
  await page.getByRole("button", { name: "Enter" }).click();
  await expect(page.locator(".status-pill", { hasText: "Entered" }).first()).toBeVisible();
  expect(state.requestLog.slice(logBefore)).toEqual(["PATCH", "ENTER"]);
});

test("acknowledge success shows credit panel data and honest stub allocation counts", async ({
  page,
}) => {
  await setup(page);
  await page.goto(`/sales/sales-orders/${ORDER_A_ID}`);
  await expect(
    page.getByRole("heading", { name: "SO-20261205-001" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Acknowledge", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Acknowledge order" }),
  ).toBeVisible();
  await expect(page.getByTestId("credit-panel-limit")).toHaveText("£1,000.00");
  await expect(page.getByTestId("credit-panel-order-total")).toHaveText("£22.80");

  await page.getByTestId("credit-panel-confirm").click();
  await expect(page.getByTestId("credit-exposure")).toHaveText("£22.80");
  await expect(page.getByTestId("credit-limit")).toHaveText("£1,000.00");
  await expect(page.getByTestId("credit-override-used")).toHaveText("No");
  await expect(page.getByTestId("allocation-allocated")).toContainText("0 lines");
  await expect(page.getByTestId("allocation-shortfall")).toContainText("1 lines");
  await expect(page.getByTestId("allocation-note")).toContainText(
    "See the allocations section",
  );

  await page.getByTestId("credit-panel-done").click();
  await expect(page.locator(".status-pill", { hasText: "Acknowledged" }).first()).toBeVisible();
  await expect(page.getByTestId("so-credit-exposure-at-ack")).toHaveText("£22.80");
  // Acknowledged view is read-only.
  await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Acknowledge", exact: true })).toHaveCount(0);
});

test("credit-limit 409 shows the block; override with permission and reason succeeds", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/sales/sales-orders/${ORDER_F_ID}`);
  await expect(
    page.getByRole("heading", { name: "SO-20261202-001" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Acknowledge", exact: true }).click();
  await page.getByTestId("credit-panel-confirm").click();

  await expect(page.getByTestId("credit-blocked")).toBeVisible();
  await expect(page.getByTestId("credit-blocked-exposure")).toHaveText("£1,140.00");
  await expect(page.getByTestId("credit-blocked-limit")).toHaveText("£1,000.00");
  // Blank reason blocks resubmission.
  await expect(page.getByTestId("credit-panel-confirm")).toBeDisabled();

  await page.getByTestId("credit-override-reason").fill("Director approved over limit");
  await expect(page.getByTestId("credit-panel-confirm")).toBeEnabled();
  await page.getByTestId("credit-panel-confirm").click();

  await expect(page.getByTestId("credit-override-used")).toHaveText("Yes");
  expect(state.ackBodies[state.ackBodies.length - 1]).toMatchObject({
    credit_override_reason: "Director approved over limit",
  });
  await page.getByTestId("credit-panel-done").click();
  await expect(page.locator(".status-pill", { hasText: "Acknowledged" }).first()).toBeVisible();
});

test("override path is absent without the credit override permission", async ({
  page,
}) => {
  const permissions = FULL_PERMISSIONS.filter(
    (scope) => scope !== "sales:credit:override",
  );
  await setup(page, permissions);
  await page.goto(`/sales/sales-orders/${ORDER_F_ID}`);
  await expect(
    page.getByRole("heading", { name: "SO-20261202-001" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Acknowledge", exact: true }).click();
  await page.getByTestId("credit-panel-confirm").click();

  await expect(page.getByTestId("credit-blocked")).toBeVisible();
  await expect(page.getByTestId("credit-override-reason")).toHaveCount(0);
  await expect(page.getByTestId("credit-override-unavailable")).toContainText(
    "sales:credit:override",
  );
});

test("warn-only customer proceeds over the limit with a warning", async ({
  page,
}) => {
  await setup(page);
  await page.goto(`/sales/sales-orders/${ORDER_E_ID}`);
  await expect(
    page.getByRole("heading", { name: "SO-20261203-002" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Acknowledge", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Yes — proceeds with a warning")).toBeVisible();
  await page.getByTestId("credit-panel-confirm").click();

  await expect(page.getByTestId("credit-warning")).toContainText("(warn-only)");
  await expect(page.getByTestId("credit-exposure")).toHaveText("£684.00");
  await expect(page.getByTestId("credit-limit")).toHaveText("£500.00");
  await page.getByTestId("credit-panel-done").click();
  await expect(page.locator(".status-pill", { hasText: "Acknowledged" }).first()).toBeVisible();
});

test("customer hold blocks acknowledgment; unhold with a reason releases it", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/sales/sales-orders/${ORDER_D_ID}`);
  await expect(
    page.getByRole("heading", { name: "SO-20261203-001" }),
  ).toBeVisible();
  await expect(page.getByTestId("so-customer-hold-indicator")).toContainText(
    "On hold",
  );

  await page.getByRole("button", { name: "Acknowledge", exact: true }).click();
  await page.getByTestId("credit-panel-confirm").click();
  await expect(page.getByTestId("credit-panel-error")).toContainText(
    "on credit hold",
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Cancel" })
    .click();

  // Release the hold from the customer rail panel.
  await page.getByRole("button", { name: "Unhold" }).click();
  const holdDialog = page.getByRole("dialog");
  await expect(
    holdDialog.getByRole("heading", { name: "Release credit hold" }),
  ).toBeVisible();
  await holdDialog
    .getByPlaceholder("e.g. Duplicate of another run")
    .fill("Overdue balance paid");
  await holdDialog.getByRole("button", { name: "Unhold" }).click();
  await expect(page.getByTestId("so-customer-hold-indicator")).toContainText(
    "Not on hold",
  );
  expect(state.holdBodies).toEqual([
    {
      customerId: CUSTOMER_HOLD_ID,
      action: "unhold",
      reason: "Overdue balance paid",
    },
  ]);

  await page.getByRole("button", { name: "Acknowledge", exact: true }).click();
  await page.getByTestId("credit-panel-confirm").click();
  await expect(page.getByTestId("credit-exposure")).toBeVisible();
  await page.getByTestId("credit-panel-done").click();
  await expect(page.locator(".status-pill", { hasText: "Acknowledged" }).first()).toBeVisible();
});

test("mixed STOCK and SERVICE lines render types and fulfilment on the acknowledged view", async ({
  page,
}) => {
  await setup(page);
  await page.goto(`/sales/sales-orders/${ORDER_C_ID}`);
  await expect(
    page.getByRole("heading", { name: "SO-20261204-003" }),
  ).toBeVisible();
  await expect(page.locator(".status-pill", { hasText: "Acknowledged" }).first()).toBeVisible();
  await expect(page.getByTestId("so-line-type-0")).toContainText("Stock");
  await expect(page.getByTestId("so-line-type-1")).toContainText("Service");
  await expect(page.getByTestId("so-line-fulfilment-0")).toContainText(
    "Unfulfilled",
  );
  await expect(page.getByTestId("so-line-fulfilment-1")).toContainText(
    "Service completed",
  );
  await expect(page.getByTestId("so-acknowledged-note")).toContainText(
    "MSBUK1",
  );
  // Read-only at 30: no save, but cancel remains available.
  await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cancel" })).toBeVisible();
});

test("charge override without a reason is blocked in the shared charges panel", async ({
  page,
}) => {
  await setup(page);
  await page.goto("/sales/sales-orders/new");
  await expect(
    page.getByRole("heading", { name: "New sales order" }),
  ).toBeVisible();

  await pickCustomer(page, "Acme Manufacturing");
  await page.locator("#so-warehouse").selectOption(WAREHOUSE_MAIN_ID);
  await pickProduct(page, 1, "STK-001");
  await page.locator("#so-line-0-quantity").fill("2");

  await page.getByRole("button", { name: "Add charge" }).click();
  const chargeDialog = page.getByRole("dialog");
  await expect(
    chargeDialog.getByRole("heading", { name: "Select charge definition" }),
  ).toBeVisible();
  await chargeDialog.getByRole("row").filter({ hasText: "FR-OUT" }).click();
  await expect(page.getByTestId("charges-panel-total")).toContainText("£5.00");

  await page.getByTestId("charge-override-FR-OUT").click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Override charge" }),
  ).toBeVisible();
  await expect(page.getByTestId("charge-override-confirm")).toBeDisabled();
  await dialog.locator("#charge-override-reason").fill("Agreed freight");
  await expect(page.getByTestId("charge-override-confirm")).toBeEnabled();
});

test("acknowledgement PDF downloads once acknowledged and shows server errors", async ({
  page,
}) => {
  await setup(page);
  const stored: MockRecord[] = [];
  let fail = false;
  await page.route(
    `**/api/v1/documents/sales-orders/${ORDER_A_ID}/acknowledgement.pdf`,
    async (route) => {
      expect(route.request().method()).toBe("POST");
      if (fail) {
        return json(route, errorBody("No default document template."), 422);
      }
      stored.push({
        id: `00000000-0000-0000-0000-00000000900${stored.length}`,
        record_type: "sales_order",
        record_id: ORDER_A_ID,
        original_filename: "SO-20261205-001.pdf",
        mime_type: "application/pdf",
        size_bytes: 1024,
        sha256: "a".repeat(64),
        status: "ACTIVE",
        superseded_by_id: null,
        uploaded_by: "operator",
        uploaded_at: "2026-12-05T10:00:00Z",
      });
      return route.fulfill({
        status: 200,
        contentType: "application/pdf",
        body: "%PDF-1.4 test",
      });
    },
  );
  await page.route(
    `**/api/v1/records/sales_order/${ORDER_A_ID}/attachments*`,
    (route) => json(route, JSON.parse(pagePayload(stored))),
  );
  await page.goto(`/sales/sales-orders/${ORDER_A_ID}`);
  await expect(
    page.getByRole("heading", { name: "SO-20261205-001" }),
  ).toBeVisible();
  const pdfButton = page.getByRole("button", {
    name: "Acknowledgement PDF",
  });
  // Entered orders have nothing to acknowledge yet.
  await expect(pdfButton).toHaveCount(0);

  await page.getByRole("button", { name: "Acknowledge", exact: true }).click();
  await page.getByTestId("credit-panel-confirm").click();
  await page.getByTestId("credit-panel-done").click();

  const download = page.waitForEvent("download");
  await pdfButton.click();
  expect((await download).suggestedFilename()).toBe("SO-20261205-001.pdf");
  await expect(page.getByText("SO-20261205-001.pdf")).toBeVisible();

  fail = true;
  await pdfButton.click();
  await expect(
    page.getByRole("alert").filter({ hasText: "No default document template." }),
  ).toBeVisible();
  await expect(pdfButton).toBeEnabled();
});

test("cancel requires a reason; a cancelled order offers no cancel action", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/sales/sales-orders/${ORDER_A_ID}`);
  await expect(
    page.getByRole("heading", { name: "SO-20261205-001" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Cancel" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Cancel sales order" }),
  ).toBeVisible();
  const confirmCancel = dialog.getByRole("button", {
    name: "Cancel order",
  });
  await expect(confirmCancel).toBeDisabled();
  await dialog
    .getByPlaceholder("e.g. Duplicate of another run")
    .fill("Customer cancelled by phone");
  await expect(confirmCancel).toBeEnabled();
  await confirmCancel.click();

  await expect.poll(() => state.cancelBodies[0]?.reason).toBe(
    "Customer cancelled by phone",
  );
  await expect(page.locator(".status-pill", { hasText: "Cancelled" }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cancel" })).toHaveCount(0);

  // An already-cancelled order shows no CANCEL action either.
  await page.goto(`/sales/sales-orders/${ORDER_G_ID}`);
  await expect(
    page.getByRole("heading", { name: "SO-20261130-001" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel" })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Acknowledgement PDF" }),
  ).toHaveCount(0);
});

test("close short at Acknowledged requires a reason and closes the order", async ({
  page,
}) => {
  await setup(page);
  await page.goto(`/sales/sales-orders/${ORDER_C_ID}`);
  await expect(
    page.getByRole("heading", { name: "SO-20261204-003" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Close short" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Close short" }),
  ).toBeVisible();
  await dialog
    .getByPlaceholder("e.g. Duplicate of another run")
    .fill("Customer accepted short delivery");
  await dialog.getByRole("button", { name: "Close short" }).click();
  await expect(page.locator(".status-pill", { hasText: "Closed" }).first()).toBeVisible();
});

test("changing a dimension away from the default needs an override reason before acknowledgment", async ({
  page,
}) => {
  await setup(page);
  await page.goto(`/sales/sales-orders/${ORDER_A_ID}`);
  await expect(
    page.getByRole("heading", { name: "SO-20261205-001" }),
  ).toBeVisible();

  // Issue 46: the dimension and its override reason live in the pop-out
  // modal behind the line's summary button.
  await page.getByTestId("so-line-0-dimensions-button").click();
  const dimensionDialog = page.getByRole("dialog");
  await expect(
    dimensionDialog.getByRole("heading", { name: "Dimensions" }),
  ).toBeVisible();
  await dimensionDialog
    .locator("#so-line-0-dimension-DEPT")
    .selectOption(DIMENSION_VALUE_OPS_ID);
  await expect(
    dimensionDialog.locator("#so-line-0-dimension-reason"),
  ).toBeVisible();
  await page.getByTestId("so-line-dimensions-confirm").click();
  await expect(
    page.getByRole("button", { name: "Acknowledge", exact: true }),
  ).toBeDisabled();

  await page.getByTestId("so-line-0-dimensions-button").click();
  await page
    .getByRole("dialog")
    .locator("#so-line-0-dimension-reason")
    .fill("Project work for operations");
  await page.getByTestId("so-line-dimensions-confirm").click();
  await expect(
    page.getByRole("button", { name: "Acknowledge", exact: true }),
  ).toBeEnabled();
});

test("sales order line dimensions open in a modal that applies on confirm and discards on cancel (issue 46)", async ({
  page,
}) => {
  await setup(page);
  await page.goto(`/sales/sales-orders/${ORDER_A_ID}`);
  await expect(
    page.getByRole("heading", { name: "SO-20261205-001" }),
  ).toBeVisible();

  // No dimension select is laid out inline on the line any more: one
  // summary button per line, with every dimension behind it.
  await expect(
    page.locator("select[id^='so-line-'][id*='-dimension-']"),
  ).toHaveCount(0);
  const summary = page.getByTestId("so-line-0-dimensions-button");
  await expect(summary).toBeVisible();

  await summary.click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Dimensions" }),
  ).toBeVisible();
  const deptSelect = dialog.locator("#so-line-0-dimension-DEPT");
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
  await expect(dialog.locator("#so-line-0-dimension-DEPT")).toHaveValue(
    current,
  );

  // Confirm applies it: the chip appears on the line and the modal
  // reopens on the confirmed choice.
  const reopenedSelect = dialog.locator("#so-line-0-dimension-DEPT");
  await reopenedSelect.selectOption(other);
  const reason = dialog.locator("#so-line-0-dimension-reason");
  await reason
    .waitFor({ state: "visible", timeout: 2_000 })
    .catch(() => undefined);
  if (await reason.isVisible()) {
    await reason.fill("Project work for operations");
  }
  await page.getByTestId("so-line-dimensions-confirm").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("so-line-0-dimension-chip-DEPT")).toBeVisible();
  await summary.click();
  await expect(dialog.locator("#so-line-0-dimension-DEPT")).toHaveValue(other);
  await dialog.getByRole("button", { name: "Cancel" }).click();
});

test("copy from the detail page opens a new draft with the same customer and lines", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/sales/sales-orders/${ORDER_A_ID}`);
  await expect(
    page.getByRole("heading", { name: "SO-20261205-001" }),
  ).toBeVisible();

  const copyButton = page.getByRole("button", { name: "Copy", exact: true });
  await expect(copyButton).toBeVisible();
  await expect(copyButton).toBeEnabled();
  await copyButton.click();

  await expect(
    page.getByText("Order copied. New draft SO-20261210-901 opened."),
  ).toBeVisible();
  await expect(page).toHaveURL(
    /\/sales\/sales-orders\/00000000-0000-0000-0000-000000001051$/,
  );
  await expect(
    page.getByRole("heading", { name: "SO-20261210-901" }),
  ).toBeVisible();
  await expect(page.locator(".status-pill", { hasText: "Planned" }).first()).toBeVisible();
  await expect(page.locator("#so-customer")).toHaveValue(
    "ACM-001 · Acme Manufacturing",
  );
  await expect(page.locator("#so-line-0-quantity")).toHaveValue("2.0000");
  await expect(page.locator("#so-order-date")).toHaveValue(todayPlus(0));

  expect(state.copyRequests).toEqual([ORDER_A_ID]);
  // Navigation must not re-fire copy against the source order.
  await expect.poll(() => state.copyRequests.length).toBe(1);
  expect(state.requestLog.filter((entry) => entry === "COPY")).toEqual([
    "COPY",
  ]);
});

test("copy from the list row opens a new draft with the same customer and lines", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto("/sales/sales-orders");
  await expect(
    page.getByRole("heading", { name: "Sales orders", exact: true }),
  ).toBeVisible();

  const row = page
    .locator(".data-table tbody tr")
    .filter({ hasText: "SO-20261205-001" });
  const copyButton = row.getByRole("button", {
    name: "Copy SO-20261205-001",
  });
  await expect(copyButton).toBeVisible();
  await expect(copyButton).toBeEnabled();
  await copyButton.click();

  await expect(
    page.getByText("Order copied. New draft SO-20261210-901 opened."),
  ).toBeVisible();
  await expect(page).toHaveURL(
    /\/sales\/sales-orders\/00000000-0000-0000-0000-000000001051$/,
  );
  await expect(
    page.getByRole("heading", { name: "SO-20261210-901" }),
  ).toBeVisible();
  await expect(page.locator("#so-customer")).toHaveValue(
    "ACM-001 · Acme Manufacturing",
  );
  await expect(page.locator("#so-line-0-quantity")).toHaveValue("2.0000");
  await expect(page.locator("#so-order-date")).toHaveValue(todayPlus(0));

  expect(state.copyRequests).toEqual([ORDER_A_ID]);
  await expect.poll(() => state.copyRequests.length).toBe(1);
});

test("copy is absent without the create permission on the list and the detail page", async ({
  page,
}) => {
  const permissions = FULL_PERMISSIONS.filter(
    (scope) => scope !== "sales:order:create",
  );
  await setup(page, permissions);

  await page.goto("/sales/sales-orders");
  await expect(
    page.getByRole("heading", { name: "Sales orders", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy" })).toHaveCount(0);
  // Sibling convention: New SO is hidden without create too.
  await expect(page.getByText("New SO")).toHaveCount(0);
  await expect(page.getByText("Open").first()).toBeVisible();

  await page.goto(`/sales/sales-orders/${ORDER_A_ID}`);
  await expect(
    page.getByRole("heading", { name: "SO-20261205-001" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Copy", exact: true }),
  ).toHaveCount(0);
});

test("hovering a read-only sales order line keeps SKU, type and fulfilment colours unchanged", async ({
  page,
}) => {
  await setup(page);
  await page.goto(`/sales/sales-orders/${ORDER_C_ID}`);
  await expect(
    page.getByRole("heading", { name: "SO-20261204-003" }),
  ).toBeVisible();
  await expect(page.getByTestId("so-line-type-0")).toContainText("Stock");
  await expect(page.getByTestId("so-line-fulfilment-0")).toContainText(
    "Unfulfilled",
  );

  const row = page.locator(".doc-edit-table tbody tr").first();
  const sku = row.locator("span.sku");
  const type = page.getByTestId("so-line-type-0");
  const fulfilment = page.getByTestId("so-line-fulfilment-0");
  await expect(sku).toBeVisible();
  await expect(type).toBeVisible();
  await expect(fulfilment).toBeVisible();

  const readColors = async () => ({
    sku: await sku.evaluate((el) => getComputedStyle(el).color),
    type: await type.evaluate((el) => getComputedStyle(el).color),
    fulfilment: await fulfilment.evaluate((el) => getComputedStyle(el).color),
    rowBackground: await row.evaluate(
      (el) => getComputedStyle(el).backgroundColor,
    ),
  });
  const themeRgb = (name: string) =>
    page.evaluate((variable) => {
      const raw = getComputedStyle(document.documentElement)
        .getPropertyValue(variable)
        .trim()
        .replace("#", "");
      const r = parseInt(raw.slice(0, 2), 16);
      const g = parseInt(raw.slice(2, 4), 16);
      const b = parseInt(raw.slice(4, 6), 16);
      return `rgb(${r}, ${g}, ${b})`;
    }, name);
  const paper = await themeRgb("--screen-soft");

  await page.mouse.move(1, 1);
  const resting = await readColors();

  // Hover a neutral cell (the description) in the first line row.
  await row.locator("td.desc").hover();
  const hovered = await readColors();

  // Doc-edit rows keep a transparent/paper background on hover, so their
  // text must keep its resting colour.
  expect(hovered.sku).toBe(resting.sku);
  expect(hovered.type).toBe(resting.type);
  expect(hovered.fulfilment).toBe(resting.fulfilment);
  expect(["rgba(0, 0, 0, 0)", paper]).toContain(hovered.rowBackground);
});

test("picking a product adds no row, ADD LINE adds exactly one, and a long SKU fits its input", async ({
  page,
}) => {
  await setup(page);
  await page.goto("/sales/sales-orders/new");
  await expect(
    page.getByRole("heading", { name: "New sales order" }),
  ).toBeVisible();
  const skuInputs = page.locator('input[id^="so-line-"][id$="-sku"]');
  await expect(skuInputs).toHaveCount(1);

  await pickCustomer(page, "Acme Manufacturing");
  await pickProduct(page, 1, LONG_SKU);
  await expect(skuInputs).toHaveCount(1);
  const skuInput = page.locator("#so-line-0-sku");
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
  await dialog.getByRole("row").filter({ hasText: "STK-001" }).click();
  await expect(page.locator("#so-line-1-sku")).toHaveValue("STK-001");
  await expect(skuInputs).toHaveCount(2);
});

for (const density of ["comfy", "compact"]) {
  test(`order line columns never overlap in ${density} density (issue 78)`, async ({
    page,
  }) => {
    const state = await setup(page);
    for (const order of state.orders) {
      for (const line of order.lines as MockRecord[]) {
        // A longer VAT code than the mock default, as on a real company.
        line.vat_code_id = LONG_VAT_CODE.id;
      }
    }
    await page.route("**/api/v1/vat-codes**", (route) =>
      json(route, JSON.parse(pagePayload([VAT_CODE, LONG_VAT_CODE]))),
    );

    // Editable, then read-only with a price source and a service line.
    for (const [id, lines] of [[ORDER_F_ID, 1], [ORDER_C_ID, 2]] as const) {
      await page.goto(`/sales/sales-orders/${id}`);
      const table = page.locator(".order-lines-table");
      await expect(table.locator("tbody tr")).toHaveCount(lines);
      await expect(table).toContainText("STANDARD · 20%");
      await expect(table.locator(".col-dimensions").first()).toBeVisible();
      await page
        .locator("html")
        .evaluate((root, value) => root.setAttribute("data-density", value), density);
      expect(await overlappingCells(table)).toEqual([]);
    }
  });
}

test("existing sales orders show exactly their own lines with no trailing blank", async ({
  page,
}) => {
  await setup(page);
  const skuInputs = page.locator('input[id^="so-line-"][id$="-sku"]');

  // Editable Entered draft with one line: no auto-appended blank row.
  await page.goto(`/sales/sales-orders/${ORDER_A_ID}`);
  await expect(
    page.getByRole("heading", { name: "SO-20261205-001" }),
  ).toBeVisible();
  await expect(skuInputs).toHaveCount(1);
  await expect(page.locator("#so-line-0-sku")).toHaveValue("STK-001");

  // Editable Planned order with zero lines falls back to one blank row.
  await page.goto(`/sales/sales-orders/${ORDER_B_ID}`);
  await expect(
    page.getByRole("heading", { name: "SO-20261204-002" }),
  ).toBeVisible();
  await expect(skuInputs).toHaveCount(1);
  await expect(page.locator("#so-line-0-sku")).toHaveValue("");

  // Read-only Acknowledged order with two lines shows exactly those two.
  await page.goto(`/sales/sales-orders/${ORDER_C_ID}`);
  await expect(
    page.getByRole("heading", { name: "SO-20261204-003" }),
  ).toBeVisible();
  const readOnlySkus = page.locator(".doc-edit-table tbody span.sku");
  await expect(readOnlySkus).toHaveCount(2);
  await expect(readOnlySkus.nth(0)).toHaveText("STK-001");
  await expect(readOnlySkus.nth(1)).toHaveText("SRV-001");
  await expect(skuInputs).toHaveCount(0);
});

async function pickDeliveryAddress(page: Page, name: string) {
  await page.getByRole("button", { name: "Browse delivery addresses" }).click();
  await page.getByRole("dialog").getByRole("row").filter({ hasText: name }).click();
}

test("CDA-04 a new order takes the customer's default, not the billing address", async ({
  page,
}) => {
  const state = await setup(page);
  for (const row of state.deliveryAddresses) {
    if (row.customer_id === CUSTOMER_ACME_ID) {
      row.is_default = row.id === ACME_CREWE_ADDRESS_ID;
    }
  }
  await page.goto("/sales/sales-orders/new");
  await pickCustomer(page, "Acme Manufacturing");
  await expect(page.locator("#so-delivery-address")).toHaveValue("Crewe depot");
  await expect(page.locator("#so-delivery-city")).toHaveValue("Crewe");

  // Changing the customer resets the choice to the new customer's default.
  await pickCustomer(page, "Beta Services");
  await expect(page.locator("#so-delivery-address")).toHaveValue("Main address");
  await expect(page.locator("#so-delivery-city")).toHaveValue("Manchester");
});

test("CDA-04 the picker offers active addresses and searches on the server", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/sales/sales-orders/${ORDER_A_ID}`);
  await expect(page.locator("#so-delivery-address")).toHaveValue("Main address");

  await page.getByRole("button", { name: "Browse delivery addresses" }).click();
  const dialog = page.getByRole("dialog");
  const rows = dialog.locator("tbody tr");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("Default");
  await expect(dialog.getByText("Closed depot")).toHaveCount(0);

  const searched = page.waitForRequest((request) =>
    request.url().includes("search=cw1"),
  );
  await dialog.getByRole("searchbox").fill("cw1");
  await searched;
  await expect(rows).toHaveCount(1);
  await rows.first().click();

  await expect(page.locator("#so-delivery-address")).toHaveValue("Crewe depot");
  await expect(page.locator("#so-delivery-postcode")).toHaveValue("CW1 2AB");
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => state.patchRequests.length).toBe(1);
  expect(state.patchRequests[0]?.body).toMatchObject({
    delivery_address_id: ACME_CREWE_ADDRESS_ID,
  });
  expect(state.patchRequests[0]?.body).not.toHaveProperty("delivery_city");
});

test("CDA-04 typing over the fields makes a one-off address", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/sales/sales-orders/${ORDER_A_ID}`);
  await expect(page.locator("#so-delivery-address")).toHaveValue("Main address");
  await page.locator("#so-delivery-line1").fill("Site cabin, Gate 3");
  await expect(page.locator("#so-delivery-address")).toHaveValue("One-off address");

  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => state.patchRequests.length).toBe(1);
  expect(state.patchRequests[0]?.body).toMatchObject({
    delivery_address_id: null,
    delivery_address_line1: "Site cabin, Gate 3",
    delivery_city: "Leeds",
  });
  await expect(page.locator("#so-delivery-address")).toHaveValue("One-off address");
});

test("CDA-04 saving before the default has loaded still uses the default", async ({
  page,
}) => {
  const state = await setup(page);
  let failures = 1;
  await page.route("**/api/v1/customers/*/delivery-addresses**", async (route) => {
    if (failures > 0) {
      failures -= 1;
      return json(route, errorBody("Try again.", "server_error"), 500);
    }
    return route.fallback();
  });
  await page.goto("/sales/sales-orders/new");
  await page.getByRole("button", { name: "Planned", exact: true }).click();
  await pickCustomer(page, "Acme Manufacturing");
  await expect(page.locator("#so-delivery-address-error")).toBeVisible();
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => state.createBodies.length).toBe(1);
  expect(state.createBodies[0]).toMatchObject({
    delivery_address_id: ACME_MAIN_ADDRESS_ID,
  });
});

test("CDA-05 an order keeps its saved address when the customer's changes", async ({
  page,
}) => {
  const state = await setup(page);
  const main = state.deliveryAddresses.find((row) => row.id === ACME_MAIN_ADDRESS_ID)!;
  main.city = "York";
  await page.goto(`/sales/sales-orders/${ORDER_A_ID}`);
  await expect(page.locator("#so-delivery-city")).toHaveValue("Leeds");
  // The server ignores the same choice, so the screen must not promise York.
  await pickDeliveryAddress(page, "Main address");
  await expect(page.locator("#so-delivery-city")).toHaveValue("Leeds");
});

test("CDA-06 the billing address can be updated on an acknowledged order", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/sales/sales-orders/${ORDER_C_ID}`);
  await expect(page.getByTestId("so-billing-address")).toContainText("Canal Works");
  const button = page.getByRole("button", { name: "Update billing address" });
  await expect(button).toHaveCount(0);

  state.customers[0]!.address_line1 = "2 New Street";
  await page.reload();
  await button.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("2 New Street");
  await dialog.getByRole("button", { name: "Update address" }).click();
  await expect(page.getByTestId("so-billing-address")).toContainText("2 New Street");
  await expect(button).toHaveCount(0);
  expect(state.requestLog).toContain("UPDATE_BILLING_ADDRESS");
});

test("CDA-06 a fully invoiced order cannot take a new billing address", async ({
  page,
}) => {
  const state = await setup(page);
  state.customers[0]!.address_line1 = "2 New Street";
  const order = state.orders.find((row) => row.id === ORDER_C_ID)!;
  for (const line of order.lines as MockRecord[]) {
    line.quantity_invoiced = line.quantity;
  }
  await page.goto(`/sales/sales-orders/${ORDER_C_ID}`);
  await expect(page.getByTestId("so-billing-address")).toContainText("Canal Works");
  await expect(
    page.getByRole("button", { name: "Update billing address" }),
  ).toHaveCount(0);
});

test("line copy inserts the duplicate after the original and saves it as a new line (issue 63)", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/sales/sales-orders/${ORDER_A_ID}`);
  await expect(
    page.getByRole("heading", { name: "SO-20261205-001" }),
  ).toBeVisible();
  await expect(page.getByText("Unsaved")).toHaveCount(0);

  // Copy a loaded line before touching anything: values carried, form dirty.
  await page.getByTestId("so-line-0-copy").click();
  await expect(page.locator('input[id^="so-line-"][id$="-sku"]')).toHaveCount(
    2,
  );
  await expect(page.locator("#so-line-1-sku")).toHaveValue(
    await page.locator("#so-line-0-sku").inputValue(),
  );
  await expect(page.locator("#so-line-1-quantity")).toHaveValue("2.0000");
  await expect(page.getByText("Unsaved")).toBeVisible();

  // Fresh identity: editing the copy never touches the original.
  await page.locator("#so-line-1-quantity").fill("5");
  await expect(page.locator("#so-line-0-quantity")).toHaveValue("2.0000");

  // Dimensions and the override reason carry to a copy made after them.
  // (Issue 46: both are set through the line's dimension modal.)
  await page.getByTestId("so-line-0-dimensions-button").click();
  const copyDimensionDialog = page.getByRole("dialog");
  await copyDimensionDialog
    .locator("#so-line-0-dimension-DEPT")
    .selectOption(DIMENSION_VALUE_OPS_ID);
  await expect(
    copyDimensionDialog.locator("#so-line-0-dimension-reason"),
  ).toBeVisible();
  await copyDimensionDialog
    .locator("#so-line-0-dimension-reason")
    .fill("Project work for operations");
  await page.getByTestId("so-line-dimensions-confirm").click();
  await page.getByTestId("so-line-0-copy").click();
  await expect(page.locator('input[id^="so-line-"][id$="-sku"]')).toHaveCount(
    3,
  );

  // Position: the new copy sits directly after the original (line 2), which
  // pushes the earlier copy (edited quantity) down to line 3.
  await expect(page.locator("#so-line-1-quantity")).toHaveValue("2.0000");
  await expect(page.getByTestId("so-line-1-dimension-chip-DEPT")).toHaveText(
    "DEPT=OPS",
  );
  // The copied reason rides along in the copy's dimension modal.
  await page.getByTestId("so-line-1-dimensions-button").click();
  const copiedDimensionDialog = page.getByRole("dialog");
  await expect(
    copiedDimensionDialog.locator("#so-line-1-dimension-DEPT"),
  ).toHaveValue(DIMENSION_VALUE_OPS_ID);
  await expect(
    copiedDimensionDialog.locator("#so-line-1-dimension-reason"),
  ).toHaveValue("Project work for operations");
  await copiedDimensionDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator("#so-line-2-quantity")).toHaveValue("5");
  await expect(page.locator("#so-line-0-quantity")).toHaveValue("2.0000");

  if (process.env.SCREENSHOT_DIR) {
    // Reaching the dimension fields scrolled the table container right;
    // reset it so the screenshot shows the table from its left edge.
    await page.evaluate(() => {
      document.querySelector(".table-scroll")?.scrollTo(0, 0);
    });
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/03-so-line-copy.png`,
      fullPage: true,
    });
  }

  // Saving writes the original with its id and both copies as new lines.
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => state.patchRequests.length).toBeGreaterThan(0);
  const lastPatch = state.patchRequests[state.patchRequests.length - 1];
  const lines = lastPatch?.body.lines as Array<Record<string, unknown>>;
  expect(lines).toHaveLength(3);
  expect(lines[0]).toHaveProperty("id");
  expect(lines[1]).not.toHaveProperty("id");
  expect(lines[2]).not.toHaveProperty("id");
  expect(lines[0]).toMatchObject({
    product_id: P_STOCK_ID,
    quantity: "2.0000",
    dimension_override_reason: "Project work for operations",
  });
  expect(lines[0]?.dimensions).toMatchObject({
    [DIMENSION_ID]: DIMENSION_VALUE_OPS_ID,
  });
  expect(lines[1]).toMatchObject({ quantity: "2.0000" });
  expect(lines[1]?.dimensions).toMatchObject({
    [DIMENSION_ID]: DIMENSION_VALUE_OPS_ID,
  });
  expect(lines[1]).toHaveProperty(
    "dimension_override_reason",
    "Project work for operations",
  );
  expect(lines[2]).toMatchObject({
    product_id: P_STOCK_ID,
    quantity: "5",
  });
  expect(lines[2]).not.toHaveProperty("dimensions");

  // A read-only order (status 30) offers no line copy.
  await page.goto(`/sales/sales-orders/${ORDER_C_ID}`);
  await expect(
    page.getByRole("heading", { name: "SO-20261204-003" }),
  ).toBeVisible();
  await expect(page.getByTestId("so-line-0-copy")).toHaveCount(0);
});

test("line copy needs the edit permission, like Add line (issue 63)", async ({
  page,
}) => {
  const permissions = FULL_PERMISSIONS.filter(
    (scope) => scope !== "sales:order:edit",
  );
  await setup(page, permissions);
  await page.goto(`/sales/sales-orders/${ORDER_A_ID}`);
  await expect(
    page.getByRole("heading", { name: "SO-20261205-001" }),
  ).toBeVisible();
  await expect(page.getByTestId("so-line-0-copy")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add line" })).toHaveCount(0);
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
  await page.goto("/sales/sales-orders/new");
  await expect(
    page.getByRole("heading", { name: "New sales order" }),
  ).toBeVisible();
  const skuInputs = page.locator('input[id^="so-line-"][id$="-sku"]');
  await expect(skuInputs).toHaveCount(1);
  await expect(page.getByText("Unsaved")).toHaveCount(0);

  await page.getByTestId("so-line-0-copy").click();
  await expect(skuInputs).toHaveCount(2);
  await expect(page.locator("#so-line-1-sku")).toHaveValue("");
  // Mirrors Add line: a blank duplicate is not an unsaved change.
  await expect(page.getByText("Unsaved")).toHaveCount(0);
});

test("order header shows the inherited fulfilment method with its one-line summary", async ({
  page,
}) => {
  await setup(page);
  await page.goto(`/sales/sales-orders/${ORDER_A_ID}`);
  await expect(
    page.getByRole("heading", { name: "SO-20261205-001" }),
  ).toBeVisible();
  await expect(page.locator("#so-fulfilment-method")).toHaveValue("Standard");
  await expect(
    page.getByTestId("so-fulfilment-method-summary"),
  ).toHaveText(
    "Automatic allocation · Part-shipments · Non-stock with goods · Invoice on despatch",
  );

  await page.getByRole("button", { name: "Browse fulfilment methods" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Select fulfilment method" }),
  ).toBeVisible();
  await expect(dialog.getByRole("row").filter({ hasText: "Service" })).toBeVisible();
  if (process.env.SCREENSHOT_DIR) {
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/02-order-header-picker.png`,
      fullPage: true,
    });
  }
  await dialog.getByRole("row").filter({ hasText: "Service" }).click();
  await expect(page.locator("#so-fulfilment-method")).toHaveValue("Service");
  await expect(page.getByTestId("so-fulfilment-method-summary")).toContainText(
    "Non-stock straight to invoice",
  );
});

test("new order inherits the customer's fulfilment method and sends it on create", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto("/sales/sales-orders/new");
  await expect(
    page.getByRole("heading", { name: "New sales order" }),
  ).toBeVisible();
  // No customer yet: the company default (Standard) arrives populated.
  await expect(page.locator("#so-fulfilment-method")).toHaveValue("Standard");

  await pickCustomer(page, "Acme Manufacturing");
  await expect(page.locator("#so-fulfilment-method")).toHaveValue("Service");
  await expect(page.getByTestId("so-fulfilment-method-summary")).toHaveText(
    "Automatic allocation · Part-shipments · Non-stock straight to invoice · Invoice on acknowledgement",
  );

  await pickProduct(page, 1, "STK-001");
  await page.locator("#so-line-0-quantity").fill("1");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => state.createBodies.length).toBe(1);
  expect(state.createBodies[0]).toMatchObject({
    fulfilment_method_id: FM_SERVICE_ID,
  });
});
