import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const PRODUCT_ID = "00000000-0000-0000-0000-000000000301";
const PRODUCT_2_ID = "00000000-0000-0000-0000-000000000302";
const WAREHOUSE_ID = "00000000-0000-0000-0000-000000000201";
const WAREHOUSE_2_ID = "00000000-0000-0000-0000-000000000202";
const SUPPLIER_ID = "00000000-0000-0000-0000-000000000401";
const SUPPLIER_2_ID = "00000000-0000-0000-0000-000000000402";
const LINK_ID = "00000000-0000-0000-0000-000000000701";
const FORECAST_1_ID = "00000000-0000-0000-0000-000000000801";
const FORECAST_2_ID = "00000000-0000-0000-0000-000000000802";
const SUGGESTION_1_ID = "00000000-0000-0000-0000-000000000901";
const SUGGESTION_2_ID = "00000000-0000-0000-0000-000000000902";
const SUGGESTION_3_ID = "00000000-0000-0000-0000-000000000903";

const BASE_PERMISSIONS = [
  "dashboard:view",
  "catalog:product:view",
  "catalog:product:edit",
  "catalog:uom:view",
  "warehouse:warehouse:view",
  "warehouse:location:view",
  "accounting:vat:view",
  "partners:supplier:view",
];

const FULL_PERMISSIONS = [
  ...BASE_PERMISSIONS,
  "planning:forecast:view",
  "planning:forecast:edit",
  "planning:forecast:import",
  "planning:policy:view",
  "planning:policy:edit",
  "planning:suggestion:view",
  "planning:suggestion:review",
];

const POLICY_VIEW_PERMISSIONS = FULL_PERMISSIONS.filter(
  (permission) => permission !== "planning:policy:edit",
);

const BASE_USER = {
  id: "00000000-0000-0000-0000-000000000001",
  login: "MSBUK1",
  displayName: "MSBUK1",
  role: "ADMINISTRATOR",
  roles: ["ADMINISTRATOR"],
  explicitPermissions: [],
  locationScope: null,
  theme: "standard" as const,
  themeMode: "dark" as const,
  density: "comfy" as const,
  breakGlass: [],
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

const UOM = {
  id: "00000000-0000-0000-0000-000000000101",
  code: "EA",
  description: "Each",
  precision: 0,
  base_uom_id: null,
  conversion_factor: null,
  is_active: true,
  version: 1,
  created_by: "MSBUK1",
  updated_by: "MSBUK1",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

function productRow(id: string, sku: string, description: string): MockRecord {
  return {
    id,
    sku,
    description,
    category_id: "00000000-0000-0000-0000-000000000501",
    category_code: "BEA",
    category_name: "Bearings",
    type_id: "00000000-0000-0000-0000-000000000601",
    type_code: "FIN",
    type_name: "Finished",
    uom_id: UOM.id,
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
    vat_code_id: null,
    expiry_tracked: false,
    default_supplier_id: SUPPLIER_ID,
    is_active: true,
    version: 3,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-02T09:00:00Z",
    updated_at: "2026-01-03T14:22:00Z",
  };
}

const PRODUCTS = [
  productRow(PRODUCT_ID, "FG-001-01", "Industrial Bearing 6204"),
  productRow(PRODUCT_2_ID, "FG-001-02", "Industrial Bearing 6205"),
];

function warehouseRow(id: string, code: string, name: string): MockRecord {
  return {
    id,
    code,
    name,
    address: null,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

const WAREHOUSES = [
  warehouseRow(WAREHOUSE_ID, "MAIN", "Main Warehouse"),
  warehouseRow(WAREHOUSE_2_ID, "NORTH", "North Warehouse"),
];

function supplierRow(id: string, code: string, name: string): MockRecord {
  return {
    id,
    code,
    name,
    is_active: true,
    payment_term_id: null,
    vat_registration_number: null,
    tax_status: null,
    vat_code_id: null,
    currency: "GBP",
    email: null,
    phone: null,
    lead_time_days: 7,
    has_bank_details: false,
    account_number_masked: null,
    address_line1: null,
    address_line2: null,
    city: "Leeds",
    county: null,
    postcode: "LS1 1AA",
    country_code: "GB",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

const SUPPLIERS = [
  supplierRow(SUPPLIER_ID, "NW-001", "Northwind Components"),
  supplierRow(SUPPLIER_2_ID, "ACME-002", "Acme Supplies"),
];

interface State {
  forecasts: MockRecord[];
  suggestions: MockRecord[];
  forecastListUrls: string[];
  upsertBodies: Array<Record<string, unknown>>;
  updateBodies: Array<Record<string, unknown>>;
  generateBodies: Array<Record<string, unknown>>;
  reviewIds: string[];
  policyBodies: Array<Record<string, unknown>>;
  policyIfMatch: Array<string | undefined>;
  forecastCounter: number;
}

function seedForecasts(): MockRecord[] {
  return [
    {
      id: FORECAST_1_ID,
      product_id: PRODUCT_ID,
      warehouse_id: WAREHOUSE_ID,
      period_type: "MONTH",
      period_start: "2027-01-01",
      quantity: "120.5000",
      confidence: 80,
      source: "MANUAL",
      version: 2,
      created_by: "MSBUK1",
      updated_by: "MSBUK1",
      created_at: "2026-12-01T10:00:00Z",
      updated_at: "2026-12-02T10:00:00Z",
    },
    {
      id: FORECAST_2_ID,
      product_id: PRODUCT_2_ID,
      warehouse_id: WAREHOUSE_ID,
      period_type: "WEEK",
      period_start: "2027-01-04",
      quantity: "40.0000",
      confidence: 60,
      source: "STATISTICAL",
      version: 1,
      created_by: "MSBUK1",
      updated_by: "MSBUK1",
      created_at: "2026-12-01T10:00:00Z",
      updated_at: "2026-12-01T10:00:00Z",
    },
  ];
}

function suggestionRow(opts: {
  id: string;
  productId: string;
  warehouseId: string;
  supplierId: string | null;
  status: string;
  reason: string | null;
  recommended: string | null;
}): MockRecord {
  return {
    id: opts.id,
    product_id: opts.productId,
    warehouse_id: opts.warehouseId,
    supplier_id: opts.supplierId,
    status: opts.status,
    suppression_reason: opts.reason,
    sellable_on_hand: "45.0000",
    allocated: "10.0000",
    backordered: "0.0000",
    committed: "5.0000",
    on_order: "12.5000",
    inventory_position: "35.0000",
    rop_used: "50.0000",
    safety_stock: "25.0000",
    moq: "10.0000",
    order_multiple: "5.0000",
    lead_time_days: 7,
    forecast_period_type: "MONTH",
    forecast_period_start: "2027-01-01",
    forecast_quantity: "120.5000",
    recommended_qty: opts.recommended,
    generated_at: "2026-12-15T08:30:00Z",
    generated_by: "MSBUK1",
    horizon_as_at: "2026-12-15",
    available: "35.0000",
    no_supplier: opts.supplierId === null,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-12-15T08:30:00Z",
    updated_at: "2026-12-15T08:30:00Z",
  };
}

function seedSuggestions(): MockRecord[] {
  return [
    suggestionRow({
      id: SUGGESTION_1_ID,
      productId: PRODUCT_ID,
      warehouseId: WAREHOUSE_ID,
      supplierId: SUPPLIER_ID,
      status: "OPEN",
      reason: null,
      recommended: "65.0000",
    }),
    suggestionRow({
      id: SUGGESTION_2_ID,
      productId: PRODUCT_2_ID,
      warehouseId: WAREHOUSE_ID,
      supplierId: SUPPLIER_ID,
      status: "SUPPRESSED",
      reason: "PLANNED_PO_ACTIVE",
      recommended: null,
    }),
    suggestionRow({
      id: SUGGESTION_3_ID,
      productId: PRODUCT_ID,
      warehouseId: WAREHOUSE_2_ID,
      supplierId: null,
      status: "OPEN",
      reason: null,
      recommended: "20.0000",
    }),
  ];
}

const POLICY: MockRecord = {
  id: LINK_ID,
  product_id: PRODUCT_ID,
  warehouse_id: WAREHOUSE_ID,
  reorder_point: null,
  safety_stock: "25.0000",
  moq: "10.0000",
  order_multiple: null,
  lead_time_days: null,
  planning_method: "CALCULATED",
  is_incomplete: false,
  effective_reorder_point: null,
  rop_flags: ["NO_FORECAST", "NO_LEAD_TIME"],
  actual_lead_time_days: "9.5000",
  version: 4,
  created_by: "MSBUK1",
  updated_by: "MSBUK1",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const LINK: MockRecord = {
  id: LINK_ID,
  product_id: PRODUCT_ID,
  warehouse_id: WAREHOUSE_ID,
  allow_negative_stock: false,
  default_location_id: null,
  default_location_code: null,
  default_location_name: null,
  version: 4,
  created_by: "MSBUK1",
  updated_by: "MSBUK1",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

function pageEnvelope(rows: MockRecord[], url: URL) {
  const page = Number(url.searchParams.get("page") ?? "1");
  const pageSize = Number(url.searchParams.get("page_size") ?? "20");
  const total = rows.length;
  return {
    data: rows.slice((page - 1) * pageSize, page * pageSize),
    pagination: {
      page,
      page_size: pageSize,
      total,
      pages: Math.max(1, Math.ceil(total / pageSize)),
    },
  };
}

async function setup(page: Page, permissions: string[] = FULL_PERMISSIONS) {
  const state: State = {
    forecasts: seedForecasts(),
    suggestions: seedSuggestions(),
    forecastListUrls: [],
    upsertBodies: [],
    updateBodies: [],
    generateBodies: [],
    reviewIds: [],
    policyBodies: [],
    policyIfMatch: [],
    forecastCounter: 2,
  };
  let policy = { ...POLICY };

  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/v1", "") || "/";
    const method = request.method();

    if (path === "/auth/session" || path === "/auth/preferences") {
      return json(route, {
        status: "authenticated",
        user: wireUser(authUser(permissions)),
      });
    }
    if (path === "/auth/sign-out") {
      return route.fulfill({ status: 204, body: "" });
    }
    if (path === "/health") {
      return json(route, { status: "ok" });
    }

    // --- Planning: forecasts ---
    if (path === "/planning/forecasts" && method === "GET") {
      state.forecastListUrls.push(request.url());
      let rows = state.forecasts;
      const productId = url.searchParams.get("product_id");
      const warehouseId = url.searchParams.get("warehouse_id");
      const periodType = url.searchParams.get("period_type");
      const from = url.searchParams.get("period_start_from");
      const to = url.searchParams.get("period_start_to");
      if (productId) rows = rows.filter((r) => r.product_id === productId);
      if (warehouseId) rows = rows.filter((r) => r.warehouse_id === warehouseId);
      if (periodType) rows = rows.filter((r) => r.period_type === periodType);
      if (from) rows = rows.filter((r) => String(r.period_start) >= from);
      if (to) rows = rows.filter((r) => String(r.period_start) <= to);
      return json(route, pageEnvelope(rows, url));
    }
    if (path === "/planning/forecasts" && method === "POST") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.upsertBodies.push(body);
      const existing = state.forecasts.find(
        (r) =>
          r.product_id === body.product_id &&
          r.warehouse_id === body.warehouse_id &&
          r.period_type === body.period_type &&
          r.period_start === body.period_start,
      );
      if (existing) {
        existing.quantity = body.quantity;
        existing.confidence = body.confidence ?? null;
        existing.source = body.source;
        existing.version = Number(existing.version) + 1;
        return json(route, existing, 200, `"${existing.version}"`);
      }
      state.forecastCounter += 1;
      const created: MockRecord = {
        id: `00000000-0000-0000-0000-0000000008${String(state.forecastCounter).padStart(2, "0")}`,
        product_id: body.product_id,
        warehouse_id: body.warehouse_id,
        period_type: body.period_type,
        period_start: body.period_start,
        quantity: body.quantity,
        confidence: body.confidence ?? null,
        source: body.source,
        version: 1,
        created_by: "MSBUK1",
        updated_by: "MSBUK1",
        created_at: "2026-12-15T10:00:00Z",
        updated_at: "2026-12-15T10:00:00Z",
      };
      state.forecasts = [created, ...state.forecasts];
      return json(route, created, 201, '"1"');
    }
    if (path === "/planning/forecasts/import" && method === "POST") {
      return json(route, {
        created: 2,
        updated: 1,
        unchanged: 1,
        rejected: [
          { row: 5, message: "UNKNOWN PRODUCT CODE 'NOPE-404'" },
          { row: 6, message: "PERIOD START MUST BE MONDAY FOR WEEK" },
        ],
      });
    }
    const forecastMatch = path.match(/^\/planning\/forecasts\/([^/]+)$/);
    if (forecastMatch && method === "GET") {
      const row = state.forecasts.find((r) => r.id === forecastMatch[1]);
      if (!row) return json(route, errorBody("Forecast not found.", "not_found"), 404);
      return json(route, row, 200, `"${row.version}"`);
    }
    if (forecastMatch && method === "PATCH") {
      const row = state.forecasts.find((r) => r.id === forecastMatch[1]);
      if (!row) return json(route, errorBody("Forecast not found.", "not_found"), 404);
      const body = request.postDataJSON() as Record<string, unknown>;
      state.updateBodies.push(body);
      if (body.quantity !== undefined) row.quantity = body.quantity;
      if (body.confidence !== undefined) row.confidence = body.confidence;
      if (body.source !== undefined) row.source = body.source;
      row.version = Number(row.version) + 1;
      return json(route, row, 200, `"${row.version}"`);
    }

    // --- Planning: accuracy ---
    if (path === "/planning/accuracy" && method === "GET") {
      const periodType = url.searchParams.get("period_type") ?? "MONTH";
      if (periodType === "WEEK") {
        return json(route, [
          {
            product_id: PRODUCT_ID,
            product_code: "FG-001-01",
            warehouse_id: WAREHOUSE_ID,
            warehouse_code: "MAIN",
            period_type: "WEEK",
            period_start: "2026-12-07",
            forecast_quantity: "30.0000",
            actual_quantity: "30.0000",
            accuracy: "1.0000",
          },
        ]);
      }
      return json(route, [
        {
          product_id: PRODUCT_ID,
          product_code: "FG-001-01",
          warehouse_id: WAREHOUSE_ID,
          warehouse_code: "MAIN",
          period_type: "MONTH",
          period_start: "2026-11-01",
          forecast_quantity: "120.5000",
          actual_quantity: "138.0000",
          accuracy: "0.8750",
        },
        {
          product_id: PRODUCT_ID,
          product_code: "FG-001-01",
          warehouse_id: WAREHOUSE_ID,
          warehouse_code: "MAIN",
          period_type: "MONTH",
          period_start: "2026-12-01",
          forecast_quantity: "100.0000",
          actual_quantity: "0.0000",
          accuracy: null,
        },
      ]);
    }

    // --- Planning: suggestions ---
    if (path === "/planning/suggestions" && method === "GET") {
      let rows = state.suggestions;
      const status = url.searchParams.get("status");
      const warehouseId = url.searchParams.get("warehouse_id");
      const supplierId = url.searchParams.get("supplier_id");
      const noSupplier = url.searchParams.get("no_supplier");
      if (status) rows = rows.filter((r) => r.status === status);
      if (warehouseId) rows = rows.filter((r) => r.warehouse_id === warehouseId);
      if (supplierId) rows = rows.filter((r) => r.supplier_id === supplierId);
      if (noSupplier !== null) {
        rows = rows.filter((r) => String(r.no_supplier) === noSupplier);
      }
      return json(route, pageEnvelope(rows, url));
    }
    if (path === "/planning/suggestions/generate" && method === "POST") {
      let body: Record<string, unknown> = {};
      try {
        body = request.postDataJSON() as Record<string, unknown>;
      } catch {
        body = {};
      }
      state.generateBodies.push(body);
      return json(route, {
        horizon_as_at: "2026-12-15",
        open: 3,
        suppressed: 1,
        deleted_stale: 2,
        skipped_no_rop: 4,
      });
    }
    const reviewMatch = path.match(/^\/planning\/suggestions\/([^/]+)\/review$/);
    if (reviewMatch && method === "POST") {
      const row = state.suggestions.find((r) => r.id === reviewMatch[1]);
      if (!row) {
        return json(route, errorBody("Suggestion not found.", "not_found"), 404);
      }
      state.reviewIds.push(String(row.id));
      row.status = "REVIEWED";
      row.version = Number(row.version) + 1;
      return json(route, row, 200, `"${row.version}"`);
    }

    // --- Planning: policies ---
    if (path === "/planning/policies" && method === "GET") {
      return json(route, pageEnvelope([policy], url));
    }
    const policyMatch = path.match(/^\/planning\/policies\/([^/]+)$/);
    if (policyMatch && method === "GET") {
      return json(route, policy, 200, `"${policy.version}"`);
    }
    if (policyMatch && method === "PATCH") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.policyBodies.push(body);
      state.policyIfMatch.push(request.headers()["if-match"]);
      policy = {
        ...policy,
        reorder_point: (body.reorder_point as string | null) ?? policy.reorder_point,
        safety_stock: (body.safety_stock as string) ?? policy.safety_stock,
        moq: (body.moq as string) ?? policy.moq,
        order_multiple:
          (body.order_multiple as string | null) ?? policy.order_multiple,
        lead_time_days:
          (body.lead_time_days as number | null) ?? policy.lead_time_days,
        planning_method:
          (body.planning_method as string) ?? policy.planning_method,
        version: Number(policy.version) + 1,
      };
      return json(route, policy, 200, `"${policy.version}"`);
    }

    // --- Master data shared by the pickers and the product form ---
    if (path === "/products" && method === "GET") {
      return json(route, pageEnvelope(PRODUCTS, url));
    }
    if (path === `/products/${PRODUCT_ID}` && method === "GET") {
      return json(route, PRODUCTS[0], 200, `"${PRODUCTS[0]?.version}"`);
    }
    if (path === "/warehouses" && method === "GET") {
      return json(route, pageEnvelope(WAREHOUSES, url));
    }
    if (path === "/suppliers" && method === "GET") {
      return json(route, pageEnvelope(SUPPLIERS, url));
    }
    if (path === "/product-warehouses" && method === "GET") {
      const productId = url.searchParams.get("product_id");
      const rows = productId === PRODUCT_ID ? [LINK] : [];
      return json(route, pageEnvelope(rows, url));
    }
    if (path === `/product-warehouses/${LINK_ID}` && method === "PATCH") {
      return json(route, { ...LINK, version: 5 }, 200, '"5"');
    }
    if (path === "/uoms" && method === "GET") {
      return json(route, pageEnvelope([UOM], url));
    }
    if (path === "/dimension-defaults") {
      return json(route, { owner_type: "product", owner_id: PRODUCT_ID, defaults: [] });
    }
    if (path === "/accounting-settings") {
      return json(route, {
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
        invoice_price_tolerance_percent: "5.0000",
      });
    }
    if (path.startsWith("/documents/templates/active")) {
      return json(route, []);
    }
    if (method === "GET") {
      return json(route, pageEnvelope([], url));
    }
    return json(route, errorBody("Not mocked in planning spec.", "not_found"), 404);
  });

  return state;
}

async function pickFirstPickerRow(page: Page) {
  await page.locator(".picker-table tbody tr").first().click();
}

test("forecasts list renders rows and applies the warehouse filter", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/planning/forecasts");

  await expect(
    page.getByRole("heading", { name: "FORECASTS", exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId("horizon-banner")).toContainText(
    "PAST ACTUALS IMMUTABLE",
  );
  await expect(page.getByText("FG-001-01").first()).toBeVisible();
  await expect(page.getByText("120.5").first()).toBeVisible();

  await page.getByTestId("forecast-filter-warehouse-display").click();
  await expect(page.getByRole("heading", { name: "SELECT WAREHOUSE" })).toBeVisible();
  await pickFirstPickerRow(page);
  await page.getByRole("button", { name: "[ APPLY ]" }).click();

  await expect
    .poll(() =>
      state.forecastListUrls.some((u) => u.includes(`warehouse_id=${WAREHOUSE_ID}`)),
    )
    .toBe(true);
  await expect(page.getByText("FG-001-01").first()).toBeVisible();
});

test("new forecast dialog posts an upsert with the decimal string preserved", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/planning/forecasts");
  await page.getByRole("button", { name: "[ NEW FORECAST ]" }).click();
  await expect(page.getByRole("heading", { name: "NEW FORECAST" })).toBeVisible();

  await page.getByTestId("forecast-dialog-product-display").click();
  await expect(page.getByRole("heading", { name: "SELECT PRODUCT" })).toBeVisible();
  await pickFirstPickerRow(page);

  await page.getByTestId("forecast-dialog-warehouse-display").click();
  await expect(page.getByRole("heading", { name: "SELECT WAREHOUSE" })).toBeVisible();
  await pickFirstPickerRow(page);

  await page.locator("#forecast-dialog-period-start").fill("2027-02-01");
  await page.locator("#forecast-dialog-quantity").fill("45.2500");
  await page.locator("#forecast-dialog-confidence").fill("75");
  await page.getByRole("button", { name: "[ SAVE FORECAST ]" }).click();

  await expect(page.getByText("FORECAST SAVED.").first()).toBeVisible();
  expect(state.upsertBodies[0]).toMatchObject({
    product_id: PRODUCT_ID,
    warehouse_id: WAREHOUSE_ID,
    period_type: "MONTH",
    period_start: "2027-02-01",
    quantity: "45.2500",
    confidence: 75,
    source: "MANUAL",
  });
});

test("forecast import shows created, updated, unchanged and rejected rows", async ({ page }) => {
  await setup(page);
  await page.goto("/planning/forecasts");

  await page
    .locator('input[type="file"][aria-label="Import forecast CSV"]')
    .setInputFiles({
      name: "forecasts.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(
        "product_code,warehouse_code,period_type,period_start,quantity,confidence,source\nFG-001-01,MAIN,MONTH,2027-01-01,10,50,MANUAL\n",
      ),
    });

  await expect(page.getByTestId("forecast-import-result")).toContainText(
    "2 CREATED",
  );
  await expect(page.getByTestId("forecast-import-result")).toContainText(
    "1 UPDATED",
  );
  await expect(page.getByTestId("forecast-import-result")).toContainText(
    "1 UNCHANGED",
  );
  await expect(page.getByTestId("forecast-import-result")).toContainText(
    "ROW 5:",
  );
  await expect(page.getByTestId("forecast-import-result")).toContainText(
    "UNKNOWN PRODUCT CODE",
  );
});

test("accuracy page shows percent, null accuracy dash and signed variance", async ({ page }) => {
  await setup(page);
  await page.goto("/planning/accuracy");

  await expect(page.getByRole("heading", { name: "FORECAST ACCURACY" })).toBeVisible();
  await expect(page.getByTestId("horizon-banner")).toBeVisible();
  await expect(page.getByText("87.5%").first()).toBeVisible();
  await expect(
    page.getByTestId(
      `accuracy-value-${PRODUCT_ID}-${WAREHOUSE_ID}-2026-12-01`,
    ),
  ).toContainText("—");
  await expect(page.getByText("+17.5").first()).toBeVisible();
  await expect(page.getByText("AVG ACCURACY").first()).toBeVisible();
});

test("suggestions generate confirms scope and toasts the summary counts", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/planning/suggestions");

  await expect(page.getByRole("heading", { name: "REORDER SUGGESTIONS" })).toBeVisible();
  await expect(page.getByText("NW-001").first()).toBeVisible();
  await expect(page.getByText(/NO SUPPLIER/i).first()).toBeVisible();
  await expect(page.getByText(/PLANNED PO ACTIVE/i).first()).toBeVisible();

  await page.getByRole("button", { name: "[ GENERATE ]" }).click();
  await expect(
    page.getByRole("heading", { name: "GENERATE REORDER SUGGESTIONS" }),
  ).toBeVisible();
  await expect(page.getByText(/SCOPE: ALL WAREHOUSES/)).toBeVisible();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "[ GENERATE ]" })
    .click();

  await expect(page.getByText(/GENERATED: 3 OPEN/).first()).toBeVisible();
  expect(state.generateBodies[0]).toMatchObject({});
});

test("suggestion details dialog shows the full input snapshot", async ({ page }) => {
  await setup(page);
  await page.goto("/planning/suggestions");

  await page.getByRole("button", { name: "[ DETAILS ]" }).first().click();
  await expect(
    page.getByRole("heading", { name: "SUGGESTION DETAILS" }),
  ).toBeVisible();
  await expect(page.getByTestId("suggestion-details")).toContainText(
    "SELLABLE ON HAND",
  );
  await expect(page.getByTestId("suggestion-details")).toContainText(
    "INVENTORY POSITION",
  );
  await expect(page.getByTestId("suggestion-details")).toContainText("ROP USED");
  await expect(page.getByTestId("suggestion-details")).toContainText(
    "GENERATED BY",
  );
});

test("reviewing a suggestion flips its status pill to REVIEWED", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/planning/suggestions");

  await expect(
    page.getByTestId(`suggestion-status-${SUGGESTION_1_ID}`),
  ).toContainText("OPEN");

  await page.getByRole("button", { name: "[ REVIEW ]" }).first().click();
  await expect(
    page.getByRole("heading", { name: "REVIEW SUGGESTION" }),
  ).toBeVisible();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "[ REVIEW ]" })
    .click();

  await expect(
    page.getByTestId(`suggestion-status-${SUGGESTION_1_ID}`),
  ).toContainText("REVIEWED");
  expect(state.reviewIds).toContain(SUGGESTION_1_ID);
});

test("product form policy panel shows flags and the read-only hint without policy edit", async ({ page }) => {
  await setup(page, POLICY_VIEW_PERMISSIONS);
  await page.goto(`/inventory/products/${PRODUCT_ID}`);

  await expect(
    page.locator('section[aria-labelledby="product-warehouses"]'),
  ).toBeVisible();
  await page
    .locator('section[aria-labelledby="product-warehouses"]')
    .getByRole("button", { name: "[ EDIT ]" })
    .first()
    .click();

  await expect(page.getByTestId("product-warehouse-edit")).toBeVisible();
  await expect(page.getByTestId("policy-rop-flags")).toContainText("No forecast");
  await expect(page.getByTestId("policy-read-only-hint")).toBeVisible();
  await expect(page.locator("#pw-reorder-point")).toBeDisabled();
  await expect(page.getByTestId("policy-derived")).toContainText("9.5");
});

test("planning routes deny a session without any planning scope", async ({ page }) => {
  await setup(page, ["dashboard:view"]);
  await page.goto("/planning/forecasts");

  await expect(page).toHaveURL(/\/denied/);
  await expect(page.getByRole("heading", { name: "Access denied" })).toBeVisible();
});
