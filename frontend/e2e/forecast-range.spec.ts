import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const PRODUCT_ID = "00000000-0000-0000-0000-000000000301";
const WAREHOUSE_ID = "00000000-0000-0000-0000-000000000201";
const SUPPLIER_ID = "00000000-0000-0000-0000-000000000401";
const FORECAST_1_ID = "00000000-0000-0000-0000-000000000801";
const FORECAST_2_ID = "00000000-0000-0000-0000-000000000802";

const FULL_PERMISSIONS = [
  "dashboard:view",
  "catalog:product:view",
  "catalog:product:edit",
  "catalog:uom:view",
  "warehouse:warehouse:view",
  "warehouse:location:view",
  "accounting:vat:view",
  "partners:supplier:view",
  "planning:forecast:view",
  "planning:forecast:edit",
  "planning:forecast:import",
  "planning:policy:view",
  "planning:policy:edit",
  "planning:suggestion:view",
  "planning:suggestion:review",
];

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

const WAREHOUSES = [warehouseRow(WAREHOUSE_ID, "MAIN", "Main Warehouse")];

interface State {
  forecasts: MockRecord[];
  upsertBodies: Array<Record<string, unknown>>;
  updateBodies: Array<Record<string, unknown>>;
  rangeBodies: Array<Record<string, unknown>>;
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
      product_id: PRODUCT_ID,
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

async function setup(page: Page) {
  const state: State = {
    forecasts: seedForecasts(),
    upsertBodies: [],
    updateBodies: [],
    rangeBodies: [],
    forecastCounter: 2,
  };

  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/v1", "") || "/";
    const method = request.method();

    if (path === "/auth/session" || path === "/auth/preferences") {
      return json(route, {
        status: "authenticated",
        user: wireUser(authUser(FULL_PERMISSIONS)),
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
      return json(route, pageEnvelope(state.forecasts, url));
    }
    if (path === "/planning/forecasts" && method === "POST") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.upsertBodies.push(body);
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
    if (path === "/planning/forecasts/range" && method === "POST") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.rangeBodies.push(body);
      return json(route, {
        periods: 12,
        created: 12,
        updated: 0,
        unchanged: 0,
        forecasts: [],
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

    // --- Master data shared by the pickers and the forecast list ---
    if (path === "/products" && method === "GET") {
      return json(route, pageEnvelope(PRODUCTS, url));
    }
    if (path === "/warehouses" && method === "GET") {
      return json(route, pageEnvelope(WAREHOUSES, url));
    }
    if (method === "GET") {
      return json(route, pageEnvelope([], url));
    }
    return json(route, errorBody("Not mocked in forecast range spec.", "not_found"), 404);
  });

  return state;
}

async function openNewForecast(page: Page) {
  await page.goto("/planning/forecasts");
  await page.getByRole("button", { name: "[ NEW FORECAST ]" }).click();
  await expect(page.getByRole("heading", { name: "NEW FORECAST" })).toBeVisible();
}

async function pickFirstPickerRow(page: Page) {
  await page.locator(".picker-table tbody tr").first().click();
}

async function selectProductAndWarehouse(page: Page) {
  await page.getByTestId("forecast-dialog-product-display").click();
  await expect(page.getByRole("heading", { name: "SELECT PRODUCT" })).toBeVisible();
  await pickFirstPickerRow(page);

  await page.getByTestId("forecast-dialog-warehouse-display").click();
  await expect(page.getByRole("heading", { name: "SELECT WAREHOUSE" })).toBeVisible();
  await pickFirstPickerRow(page);
}

test("forecast dialog shows period type, period start and period stop fields", async ({ page }) => {
  await setup(page);
  await openNewForecast(page);

  const dialog = page.getByRole("dialog");
  await expect(dialog.locator('label[for="forecast-dialog-period-type"]')).toContainText(
    "PERIOD TYPE",
  );
  await expect(dialog.locator('label[for="forecast-dialog-period-start"]')).toContainText(
    "PERIOD START",
  );
  await expect(dialog.locator('label[for="forecast-dialog-period-stop"]')).toContainText(
    "PERIOD STOP",
  );
  await expect(dialog.locator("#forecast-dialog-period-type")).toBeVisible();
  await expect(dialog.locator("#forecast-dialog-period-start")).toBeVisible();
  await expect(dialog.locator("#forecast-dialog-period-stop")).toBeVisible();
  await expect(dialog.locator('label[for="forecast-dialog-quantity"]')).toContainText(
    "TOTAL QUANTITY",
  );
});

test("quantity hint splits the total across the range periods", async ({ page }) => {
  await setup(page);
  await openNewForecast(page);

  const hint = page.locator("#forecast-dialog-quantity-hint");
  await expect(hint).toHaveText("TOTAL FOR THE RANGE · IN THE PRODUCT UNIT OF MEASURE");

  await page.locator("#forecast-dialog-period-start").fill("2026-01-01");
  await expect(hint).toHaveText(
    "TOTAL FOR THE RANGE · SPLITS ACROSS 1 PERIOD · IN THE PRODUCT UNIT OF MEASURE",
  );

  await page.locator("#forecast-dialog-period-stop").fill("2026-12-01");
  await page.locator("#forecast-dialog-quantity").fill("1200");
  await expect(hint).toHaveText(
    "TOTAL FOR THE RANGE · SPLITS ACROSS 12 PERIODS · IN THE PRODUCT UNIT OF MEASURE",
  );

  if (process.env.SCREENSHOT_DIR)
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/01-forecast-range-modal.png`,
      fullPage: true,
    });

  await page.locator("#forecast-dialog-period-type").selectOption("WEEK");
  await page.locator("#forecast-dialog-period-start").fill("2026-01-05");
  await page.locator("#forecast-dialog-period-stop").fill("2026-01-26");
  await expect(hint).toHaveText(
    "TOTAL FOR THE RANGE · SPLITS ACROSS 4 PERIODS · IN THE PRODUCT UNIT OF MEASURE",
  );
});

test("no stop date keeps the single-period upsert", async ({ page }) => {
  const state = await setup(page);
  await openNewForecast(page);
  await selectProductAndWarehouse(page);

  await expect(page.locator("#forecast-dialog-period-stop")).toHaveValue("");
  await page.locator("#forecast-dialog-period-start").fill("2027-02-01");
  await expect(page.locator("#forecast-dialog-period-stop")).toHaveValue("");
  await expect(page.locator("#forecast-dialog-quantity-hint")).toHaveText(
    "TOTAL FOR THE RANGE · SPLITS ACROSS 1 PERIOD · IN THE PRODUCT UNIT OF MEASURE",
  );

  await page.locator("#forecast-dialog-quantity").fill("45.2500");
  await page.locator("#forecast-dialog-confidence").fill("75");
  await page.getByRole("button", { name: "[ SAVE FORECAST ]" }).click();

  await expect(page.getByText("FORECAST SAVED.").first()).toBeVisible();
  await expect.poll(() => state.upsertBodies.length).toBe(1);
  expect(state.upsertBodies[0]).toMatchObject({
    product_id: PRODUCT_ID,
    warehouse_id: WAREHOUSE_ID,
    period_type: "MONTH",
    period_start: "2027-02-01",
    quantity: "45.2500",
    confidence: 75,
    source: "MANUAL",
  });
  expect(state.rangeBodies).toHaveLength(0);
  expect(state.updateBodies).toHaveLength(0);
});

test("a multi-period range posts to the range endpoint with the stop date", async ({ page }) => {
  const state = await setup(page);
  await openNewForecast(page);
  await selectProductAndWarehouse(page);

  await page.locator("#forecast-dialog-period-start").fill("2026-01-01");
  await page.locator("#forecast-dialog-period-stop").fill("2026-12-01");
  await page.locator("#forecast-dialog-quantity").fill("1200");
  await page.locator("#forecast-dialog-confidence").fill("80");
  await page.getByRole("button", { name: "[ SAVE FORECAST ]" }).click();

  await expect(page.getByText("FORECAST SAVED.").first()).toBeVisible();
  await expect.poll(() => state.rangeBodies.length).toBe(1);
  expect(state.rangeBodies[0]).toMatchObject({
    product_id: PRODUCT_ID,
    warehouse_id: WAREHOUSE_ID,
    period_type: "MONTH",
    period_start: "2026-01-01",
    period_stop: "2026-12-01",
    quantity: "1200",
    confidence: 80,
    source: "MANUAL",
  });
  expect(state.upsertBodies).toHaveLength(0);
  expect(state.updateBodies).toHaveLength(0);
});

test("editing a forecast can extend the stop date without a PATCH", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/planning/forecasts");
  await page.getByRole("button", { name: "[ EDIT ]" }).first().click();
  await expect(page.getByRole("heading", { name: "EDIT FORECAST" })).toBeVisible();

  await expect(page.locator("#forecast-dialog-period-start")).toBeDisabled();
  const stop = page.locator("#forecast-dialog-period-stop");
  await expect(stop).toHaveValue("2027-01-01");
  await expect(stop).toBeEditable();

  await stop.fill("2027-03-01");
  await expect(page.locator("#forecast-dialog-quantity-hint")).toHaveText(
    "TOTAL FOR THE RANGE · SPLITS ACROSS 3 PERIODS · IN THE PRODUCT UNIT OF MEASURE",
  );
  await page.locator("#forecast-dialog-quantity").fill("300");
  await page.getByRole("button", { name: "[ SAVE FORECAST ]" }).click();

  await expect(page.getByText("FORECAST SAVED.").first()).toBeVisible();
  await expect.poll(() => state.rangeBodies.length).toBe(1);
  expect(state.rangeBodies[0]).toMatchObject({
    product_id: PRODUCT_ID,
    warehouse_id: WAREHOUSE_ID,
    period_type: "MONTH",
    period_start: "2027-01-01",
    period_stop: "2027-03-01",
    quantity: "300",
    confidence: 80,
    source: "MANUAL",
  });
  expect(state.updateBodies).toHaveLength(0);
});

test("a misaligned stop date shows an inline error and does not save", async ({ page }) => {
  const state = await setup(page);
  await openNewForecast(page);
  await selectProductAndWarehouse(page);

  await page.locator("#forecast-dialog-period-start").fill("2026-01-01");
  await page.locator("#forecast-dialog-period-stop").fill("2026-03-15");
  await page.locator("#forecast-dialog-quantity").fill("1200");
  await expect(page.locator("#forecast-dialog-quantity-hint")).toHaveText(
    "TOTAL FOR THE RANGE · IN THE PRODUCT UNIT OF MEASURE",
  );

  await page.getByRole("button", { name: "[ SAVE FORECAST ]" }).click();

  await expect(page.locator("#forecast-dialog-period-stop-error")).toHaveText(
    "MONTH STOP MUST BE THE FIRST DAY OF THE MONTH",
  );
  await expect(page.getByRole("heading", { name: "NEW FORECAST" })).toBeVisible();
  expect(state.rangeBodies).toHaveLength(0);
  expect(state.upsertBodies).toHaveLength(0);
  expect(state.updateBodies).toHaveLength(0);
});
