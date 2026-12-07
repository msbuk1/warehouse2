import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const UOM_EA_ID = "00000000-0000-0000-0000-000000000101";
const UOM_KG_ID = "00000000-0000-0000-0000-000000000102";
const WAREHOUSE_ID = "00000000-0000-0000-0000-000000000201";
const PRODUCT_ID = "00000000-0000-0000-0000-000000000301";
const NEW_PRODUCT_ID = "00000000-0000-0000-0000-000000000302";
const LOCATION_SELLABLE_ID = "00000000-0000-0000-0000-000000000401";
const LOCATION_VIRTUAL_ID = "00000000-0000-0000-0000-000000000402";

const VIEW_PERMISSIONS = [
  "dashboard:view",
  "catalog:product:view",
  "catalog:uom:view",
  "warehouse:warehouse:view",
  "warehouse:location:view",
];

const EDIT_PERMISSIONS = [
  ...VIEW_PERMISSIONS,
  "catalog:product:edit",
  "catalog:uom:edit",
  "warehouse:warehouse:edit",
  "warehouse:location:edit",
];

const BASE_USER = {
  id: "00000000-0000-0000-0000-000000000001",
  login: "MSBUK1",
  displayName: "MSBUK1",
  role: "ADMINISTRATOR",
  roles: ["ADMINISTRATOR"],
  explicitPermissions: [],
  locationScope: null,
  theme: "as400" as const,
  themeMode: "dark" as const,
  breakGlass: [],
  reauthenticatedUntil: null,
};

const UOMS = [
  {
    id: UOM_EA_ID,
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
  },
  {
    id: UOM_KG_ID,
    code: "KG",
    description: "Kilogram",
    precision: 3,
    base_uom_id: null,
    conversion_factor: null,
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
  category: "Bearings",
  uom_id: UOM_EA_ID,
  retail_price: "6.95",
  wac: "4.8200",
  lead_time_days: 7,
  unit_weight_kg: "0.120",
  unit_volume_m3: "0.001",
  lot_tracked: false,
  lot_policy: null,
  serial_tracked: false,
  is_active: true,
  version: 3,
  created_by: "MSBUK1",
  updated_by: "MSBUK1",
  created_at: "2026-01-02T09:00:00Z",
  updated_at: "2026-01-03T14:22:00Z",
};

const WAREHOUSE = {
  id: WAREHOUSE_ID,
  code: "MAIN",
  name: "Main Warehouse",
  is_active: true,
  version: 1,
  created_by: "MSBUK1",
  updated_by: "MSBUK1",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const LOCATIONS = [
  {
    id: LOCATION_SELLABLE_ID,
    warehouse_id: WAREHOUSE_ID,
    code: "A-01-03",
    name: "Picking bay",
    zone: "A",
    rack: "01",
    shelf: "03",
    capacity_weight_kg: "500.0000",
    capacity_volume_m3: null,
    is_virtual: false,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: LOCATION_VIRTUAL_ID,
    warehouse_id: WAREHOUSE_ID,
    code: "QA-HOLD",
    name: null,
    zone: "QA",
    rack: null,
    shelf: null,
    capacity_weight_kg: null,
    capacity_volume_m3: null,
    is_virtual: true,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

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

async function mockProducts(
  page: Page,
  records: Array<typeof PRODUCT>,
  onCreate?: (route: Route) => void,
) {
  await page.route("**/api/v1/products**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/products") {
      return json(route, JSON.parse(pagePayload(records)));
    }
    if (request.method() === "POST" && url.pathname === "/api/v1/products") {
      onCreate?.(route);
      const body = request.postDataJSON() as Record<string, unknown>;
      return json(route, {
        ...PRODUCT,
        id: NEW_PRODUCT_ID,
        sku: body.sku,
        description: body.description,
        uom_id: body.uom_id,
        lot_tracked: body.lot_tracked,
        lot_policy: body.lot_policy,
        serial_tracked: body.serial_tracked,
        version: 1,
      }, 201, '"1"');
    }
    if (
      request.method() === "GET" &&
      /^\/api\/v1\/products\/[^/]+$/.test(url.pathname)
    ) {
      const id = url.pathname.split("/").pop();
      const record =
        records.find((row) => row.id === id) ??
        (id === NEW_PRODUCT_ID ? { ...PRODUCT, id: NEW_PRODUCT_ID } : records[0]);
      return json(route, record, 200, `"${record.version}"`);
    }
    return route.fallback();
  });
}

async function mockUoms(page: Page) {
  await page.route("**/api/v1/uoms**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/uoms") {
      return json(route, JSON.parse(pagePayload(UOMS)));
    }
    return route.fallback();
  });
}

async function mockWarehouses(page: Page) {
  await page.route("**/api/v1/warehouses**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/warehouses") {
      const data = JSON.parse(pagePayload([WAREHOUSE]));
      return json(route, data);
    }
    return route.fallback();
  });
}

async function mockLocations(page: Page) {
  await page.route("**/api/v1/locations**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/locations") {
      return json(route, JSON.parse(pagePayload(LOCATIONS)));
    }
    return route.fallback();
  });
}

async function mockProductWarehouses(page: Page) {
  await page.route("**/api/v1/product-warehouses**", async (route) => {
    if (route.request().method() === "GET") {
      return json(route, JSON.parse(pagePayload([])));
    }
    return route.fallback();
  });
}

test("product list renders its empty state", async ({ page }) => {
  await mockSession(page, VIEW_PERMISSIONS);
  await mockProducts(page, []);
  await mockUoms(page);

  await page.goto("/inventory/products");

  await expect(page.getByRole("heading", { name: "PRODUCTS", exact: true })).toBeVisible();
  await expect(page.getByText("NO PRODUCTS", { exact: true })).toBeVisible();
  await expect(page.getByText("0 RECORDS")).toBeVisible();
  await expect(page.getByText(/SHOWING 00–00 OF 00 PRODUCTS/)).toBeVisible();
});

test("product list renders populated rows", async ({ page }) => {
  await mockSession(page, EDIT_PERMISSIONS);
  await mockProducts(page, [PRODUCT]);
  await mockUoms(page);

  await page.goto("/inventory/products");

  const table = page.locator(".data-table");
  await expect(table.getByText("FG-001-01")).toBeVisible();
  await expect(
    table.getByRole("link", { name: "Industrial Bearing 6204" }),
  ).toBeVisible();
  await expect(table.getByText("EA", { exact: true })).toBeVisible();
  await expect(table.getByText(/£6\.95/)).toBeVisible();
  await expect(table.getByText("[ ACTIVE ]")).toBeVisible();
  await expect(page.getByRole("link", { name: "[ NEW PRODUCT ]" })).toBeVisible();
});

test("product create rejects the empty form without posting", async ({ page }) => {
  let postCount = 0;
  await mockSession(page, EDIT_PERMISSIONS);
  await mockUoms(page);
  await mockProducts(page, [], () => {
    postCount += 1;
  });

  await page.goto("/inventory/products/new");
  await page.getByRole("button", { name: "[ SAVE ]" }).click();

  await expect(page.getByText(/SKU IS REQUIRED/)).toBeVisible();
  await expect(page.getByText(/DESCRIPTION IS REQUIRED/)).toBeVisible();
  await expect(page.getByText(/BASE UOM IS REQUIRED/)).toBeVisible();
  expect(postCount).toBe(0);
});

test("UoM picker selects a unit and lot/serial tracking cannot coexist", async ({
  page,
}) => {
  let postBody: Record<string, unknown> | null = null;
  let idempotencyKey: string | undefined;
  await mockSession(page, EDIT_PERMISSIONS);
  await mockUoms(page);
  await mockWarehouses(page);
  await mockProductWarehouses(page);
  await mockProducts(page, [], (route) => {
    postBody = route.request().postDataJSON() as Record<string, unknown>;
    idempotencyKey = route.request().headers()["idempotency-key"];
  });

  await page.goto("/inventory/products/new");
  await page.locator("#product-sku").fill("FG-100");
  await page.locator("#product-description").fill("Picker test product");

  await page.getByRole("button", { name: "Browse units of measure" }).click();
  await expect(
    page.getByRole("dialog").getByRole("heading", {
      name: "SELECT UNIT OF MEASURE",
    }),
  ).toBeVisible();
  await page.getByPlaceholder("SEARCH CODE OR DESCRIPTION").fill("KG");
  await page.getByRole("row").filter({ hasText: "Kilogram" }).click();

  await expect(page.getByTestId("product-uom-display")).toHaveValue(
    "KG · Kilogram",
  );
  await expect(page.locator("#product-precision")).toHaveValue("3 DP");

  await page.locator("#product-lot").check();
  await page.locator("#product-lot-policy").selectOption("FEFO");
  await page.locator("#product-serial").check();
  await page.getByRole("button", { name: "[ SAVE ]" }).click();

  await expect(
    page.getByText(/BOTH LOT-TRACKED AND SERIAL-TRACKED/),
  ).toBeVisible();
  expect(postBody).toBeNull();

  await page.locator("#product-serial").uncheck();
  await page.getByRole("button", { name: "[ SAVE ]" }).click();

  await expect(page).toHaveURL(new RegExp(`/inventory/products/${NEW_PRODUCT_ID}`));
  expect(postBody).not.toBeNull();
  expect(postBody).toMatchObject({
    sku: "FG-100",
    uom_id: UOM_KG_ID,
    lot_tracked: true,
    lot_policy: "FEFO",
    serial_tracked: false,
  });
  expect(idempotencyKey).toBeTruthy();
});

test("warehouse and location lists render, including virtual labels", async ({
  page,
}) => {
  await mockSession(page, VIEW_PERMISSIONS);
  await mockWarehouses(page);
  await mockLocations(page);

  await page.goto("/master-data/warehouses");
  await expect(page.getByText("MAIN", { exact: true })).toBeVisible();
  await expect(page.getByText("Main Warehouse")).toBeVisible();
  await expect(page.getByRole("link", { name: "[ VIEW ]" })).toBeVisible();
  await expect(page.getByRole("link", { name: "[ NEW WAREHOUSE ]" })).toHaveCount(0);

  await page.goto("/master-data/locations");
  const table = page.locator(".data-table");
  await expect(table.getByText("MAIN · Main Warehouse").first()).toBeVisible();
  await expect(table.getByText("A-01-03")).toBeVisible();
  await expect(table.getByText("[ SELLABLE ]")).toBeVisible();
  await expect(table.getByText("QA-HOLD")).toBeVisible();
  await expect(table.getByText("[ VIRTUAL ]")).toBeVisible();
});

test("view-only sessions get the no-permission state and a read-only form", async ({
  page,
}) => {
  await mockSession(page, VIEW_PERMISSIONS);
  await mockUoms(page);
  await mockWarehouses(page);
  await mockProductWarehouses(page);
  await mockProducts(page, [PRODUCT]);

  await page.goto("/inventory/products/new");
  await expect(page.getByText("NO PERMISSION")).toBeVisible();
  await expect(page.getByText("catalog:product:edit")).toBeVisible();

  await page.goto("/inventory/products");
  await expect(page.getByTestId("product-list-read-only")).toBeVisible();
  await expect(page.getByRole("link", { name: "[ NEW PRODUCT ]" })).toHaveCount(0);

  await page.goto(`/inventory/products/${PRODUCT_ID}`);
  await expect(page.getByTestId("product-read-only")).toBeVisible();
  await expect(page.locator("#product-sku")).toBeDisabled();
  await expect(page.getByRole("button", { name: "[ SAVE ]" })).toHaveCount(0);
});
