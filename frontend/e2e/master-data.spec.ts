import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const UOM_EA_ID = "00000000-0000-0000-0000-000000000101";
const UOM_KG_ID = "00000000-0000-0000-0000-000000000102";
const WAREHOUSE_ID = "00000000-0000-0000-0000-000000000201";
const PRODUCT_ID = "00000000-0000-0000-0000-000000000301";
const NEW_PRODUCT_ID = "00000000-0000-0000-0000-000000000302";
const LOCATION_SELLABLE_ID = "00000000-0000-0000-0000-000000000401";
const LOCATION_VIRTUAL_ID = "00000000-0000-0000-0000-000000000402";
const CATEGORY_BEARINGS_ID = "00000000-0000-0000-0000-000000000501";
const CATEGORY_PACKAGING_ID = "00000000-0000-0000-0000-000000000502";
const TYPE_FINISHED_ID = "00000000-0000-0000-0000-000000000601";
const TYPE_CONSUMABLE_ID = "00000000-0000-0000-0000-000000000602";
const TYPE_CHILLED_ID = "00000000-0000-0000-0000-000000000603";
const NEW_CATEGORY_ID = "00000000-0000-0000-0000-000000000503";
const NEW_TYPE_ID = "00000000-0000-0000-0000-000000000604";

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
  theme: "standard" as const,
  themeMode: "dark" as const,
  density: "comfy" as const,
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

const CATEGORIES = [
  {
    id: CATEGORY_BEARINGS_ID,
    code: "BEA",
    name: "Bearings",
    description: "Rolling and plain bearings",
    is_active: true,
    version: 2,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
  },
  {
    id: CATEGORY_PACKAGING_ID,
    code: "PKG",
    name: "Packaging",
    description: "Cartons, wrap and pallets",
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const PRODUCT_TYPES = [
  {
    id: TYPE_FINISHED_ID,
    code: "FIN",
    name: "Finished",
    requires_refrigeration: false,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: TYPE_CONSUMABLE_ID,
    code: "CON",
    name: "Consumable",
    requires_refrigeration: false,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: TYPE_CHILLED_ID,
    code: "COLD",
    name: "Chilled",
    requires_refrigeration: true,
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
  category_id: CATEGORY_BEARINGS_ID,
  category_code: "BEA",
  category_name: "Bearings",
  type_id: TYPE_FINISHED_ID,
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

interface CatalogMockOptions<T> {
  records?: T[];
  onPost?: (route: Route) => void;
  onPatch?: (route: Route) => boolean | Promise<boolean>;
}

async function mockProductCategories(
  page: Page,
  options: CatalogMockOptions<(typeof CATEGORIES)[number]> = {},
) {
  const records = options.records ?? CATEGORIES;
  await page.route("**/api/v1/product-categories**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      request.method() === "GET" &&
      url.pathname === "/api/v1/product-categories"
    ) {
      return json(route, JSON.parse(pagePayload(records)));
    }
    if (
      request.method() === "POST" &&
      url.pathname === "/api/v1/product-categories"
    ) {
      options.onPost?.(route);
      const body = request.postDataJSON() as Record<string, unknown>;
      return json(
        route,
        {
          ...CATEGORIES[0],
          id: NEW_CATEGORY_ID,
          code: body.code,
          name: body.name,
          description: body.description,
          is_active: body.is_active,
          version: 1,
        },
        201,
        '"1"',
      );
    }
    if (
      request.method() === "GET" &&
      /^\/api\/v1\/product-categories\/[^/]+$/.test(url.pathname)
    ) {
      const id = url.pathname.split("/").pop();
      const record = records.find((row) => row.id === id) ?? records[0];
      return json(route, record, 200, `"${record.version}"`);
    }
    if (request.method() === "PATCH") {
      const handled = await options.onPatch?.(route);
      if (handled) {
        return;
      }
      const id = url.pathname.split("/").pop();
      const record = records.find((row) => row.id === id) ?? records[0];
      const body = request.postDataJSON() as Record<string, unknown>;
      return json(
        route,
        { ...record, ...body },
        200,
        `"${record.version + 1}"`,
      );
    }
    return route.fallback();
  });
}

async function mockProductTypes(
  page: Page,
  options: CatalogMockOptions<(typeof PRODUCT_TYPES)[number]> = {},
) {
  const records = options.records ?? PRODUCT_TYPES;
  await page.route("**/api/v1/product-types**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      request.method() === "GET" &&
      url.pathname === "/api/v1/product-types"
    ) {
      return json(route, JSON.parse(pagePayload(records)));
    }
    if (
      request.method() === "POST" &&
      url.pathname === "/api/v1/product-types"
    ) {
      options.onPost?.(route);
      const body = request.postDataJSON() as Record<string, unknown>;
      return json(
        route,
        {
          ...PRODUCT_TYPES[0],
          id: NEW_TYPE_ID,
          code: body.code,
          name: body.name,
          requires_refrigeration: body.requires_refrigeration,
          is_active: body.is_active,
          version: 1,
        },
        201,
        '"1"',
      );
    }
    if (
      request.method() === "GET" &&
      /^\/api\/v1\/product-types\/[^/]+$/.test(url.pathname)
    ) {
      const id = url.pathname.split("/").pop();
      const record = records.find((row) => row.id === id) ?? records[0];
      return json(route, record, 200, `"${record.version}"`);
    }
    if (request.method() === "PATCH") {
      const handled = await options.onPatch?.(route);
      if (handled) {
        return;
      }
      const id = url.pathname.split("/").pop();
      const record = records.find((row) => row.id === id) ?? records[0];
      const body = request.postDataJSON() as Record<string, unknown>;
      return json(
        route,
        { ...record, ...body },
        200,
        `"${record.version + 1}"`,
      );
    }
    return route.fallback();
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
      const category =
        CATEGORIES.find((row) => row.id === body.category_id) ?? CATEGORIES[0];
      const productType =
        PRODUCT_TYPES.find((row) => row.id === body.type_id) ?? PRODUCT_TYPES[0];
      return json(
        route,
        {
          ...PRODUCT,
          id: NEW_PRODUCT_ID,
          sku: body.sku,
          description: body.description,
          category_id: body.category_id,
          category_code: category.code,
          category_name: category.name,
          type_id: body.type_id,
          type_code: productType.code,
          type_name: productType.name,
          uom_id: body.uom_id,
          net_weight_kg: body.net_weight_kg,
          gross_weight_kg: body.gross_weight_kg,
          unit_volume_m3: body.unit_volume_m3,
          lot_tracked: body.lot_tracked,
          lot_policy: body.lot_policy,
          serial_tracked: body.serial_tracked,
          version: 1,
        },
        201,
        '"1"',
      );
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
    if (
      request.method() === "PATCH" &&
      /^\/api\/v1\/products\/[^/]+$/.test(url.pathname)
    ) {
      const id = url.pathname.split("/").pop();
      const record = records.find((row) => row.id === id) ?? records[0];
      const ifMatch = request.headers()["if-match"];
      if (ifMatch !== `"${record.version}"`) {
        return json(
          route,
          {
            error: {
              code: "conflict",
              message: `If-Match does not match the current version (${record.version}).`,
              details: null,
              request_id: "test-req",
            },
          },
          409,
        );
      }
      const body = request.postDataJSON() as Record<string, unknown>;
      Object.assign(record, body, { version: record.version + 1 });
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

async function mockProductWarehouses(
  page: Page,
  records: Array<Record<string, unknown>> = [],
) {
  await page.route("**/api/v1/product-warehouses**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET") {
      return json(route, JSON.parse(pagePayload(records)));
    }
    const detail = url.pathname.match(
      /^\/api\/v1\/product-warehouses\/([^/]+)$/,
    );
    if (detail && request.method() === "PATCH") {
      const record = records.find((row) => row.id === detail[1]);
      if (!record) {
        return json(
          route,
          {
            error: {
              code: "not_found",
              message: "Product warehouse link not found.",
              details: null,
              request_id: "test-req",
            },
          },
          404,
        );
      }
      const ifMatch = request.headers()["if-match"];
      if (ifMatch !== `"${String(record.version)}"`) {
        return json(
          route,
          {
            error: {
              code: "conflict",
              message: `If-Match does not match the current version (${String(record.version)}).`,
              details: null,
              request_id: "test-req",
            },
          },
          409,
        );
      }
      const body = request.postDataJSON() as Record<string, unknown>;
      Object.assign(record, body, { version: Number(record.version) + 1 });
      return json(route, record, 200, `"${String(record.version)}"`);
    }
    return route.fallback();
  });
}

async function fillProductIdentity(page: Page, sku: string) {
  await page.locator("#product-sku").fill(sku);
  await page.locator("#product-description").fill("Spec test product");
}

async function selectProductCategory(
  page: Page,
  code: string,
  name: string,
) {
  await page
    .getByRole("button", { name: "Browse product categories" })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Select product category" }),
  ).toBeVisible();
  await dialog
    .getByPlaceholder("Search code, name or description")
    .fill(code);
  await dialog.getByRole("row").filter({ hasText: name }).click();
  await expect(page.getByTestId("product-category-display")).toHaveValue(
    `${code} · ${name}`,
  );
}

async function selectProductType(page: Page, code: string, name: string) {
  await page.getByRole("button", { name: "Browse product types" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Select product type" }),
  ).toBeVisible();
  await dialog.getByPlaceholder("Search code or name").fill(code);
  await dialog.getByRole("row").filter({ hasText: name }).click();
  await expect(page.getByTestId("product-type-display")).toHaveValue(
    `${code} · ${name}`,
  );
}

async function selectUom(page: Page, code: string, description: string) {
  await page.getByRole("button", { name: "Browse units of measure" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Select unit of measure" }),
  ).toBeVisible();
  await dialog.getByPlaceholder("Search code or description").fill(code);
  await dialog.getByRole("row").filter({ hasText: description }).click();
  await expect(page.getByTestId("product-uom-display")).toHaveValue(
    `${code} · ${description}`,
  );
}

async function selectRequiredProductReferences(page: Page) {
  await selectProductCategory(page, "BEA", "Bearings");
  await selectProductType(page, "FIN", "Finished");
  await selectUom(page, "KG", "Kilogram");
}

test("product list renders its empty state", async ({ page }) => {
  await mockSession(page, VIEW_PERMISSIONS);
  await mockProductCategories(page);
  await mockProductTypes(page);
  await mockProducts(page, []);
  await mockUoms(page);

  await page.goto("/inventory/products");

  await expect(page.getByRole("heading", { name: "Products", exact: true })).toBeVisible();
  await expect(page.getByText("No products", { exact: true })).toBeVisible();
  await expect(page.getByText("0 records")).toBeVisible();
  await expect(page.getByText(/SHOWING 00–00 OF 00 PRODUCTS/i)).toBeVisible();
});

test("product list renders populated rows with category and type", async ({
  page,
}) => {
  await mockSession(page, EDIT_PERMISSIONS);
  await mockProductCategories(page);
  await mockProductTypes(page);
  await mockProducts(page, [PRODUCT]);
  await mockUoms(page);

  await page.goto("/inventory/products");

  const table = page.locator(".data-table");
  await expect(table.getByText("FG-001-01")).toBeVisible();
  await expect(
    table.getByRole("link", { name: "Industrial Bearing 6204" }),
  ).toBeVisible();
  await expect(table.getByText("BEA", { exact: true })).toBeVisible();
  await expect(table.getByText(/BEA · Bearings/)).toBeVisible();
  await expect(table.getByText("FIN", { exact: true })).toBeVisible();
  await expect(table.getByText(/FIN · Finished/)).toBeVisible();
  await expect(table.getByText("EA", { exact: true })).toBeVisible();
  await expect(table.getByText(/£6\.95/)).toBeVisible();
  await expect(table.locator("tbody").getByText("Active")).toBeVisible();
  await expect(page.getByRole("link", { name: "New product" })).toBeVisible();
});

test("product create rejects the empty form without posting", async ({ page }) => {
  let postCount = 0;
  await mockSession(page, EDIT_PERMISSIONS);
  await mockProductCategories(page);
  await mockProductTypes(page);
  await mockUoms(page);
  await mockProducts(page, [], () => {
    postCount += 1;
  });

  await page.goto("/inventory/products/new");
  await page.getByRole("button", { name: "Save" }).click();

  await expect(page.getByText(/SKU is required/)).toBeVisible();
  await expect(page.getByText(/Description is required/)).toBeVisible();
  await expect(page.getByText(/Category is required/)).toBeVisible();
  await expect(page.getByText(/Type is required/)).toBeVisible();
  await expect(page.getByText(/Base UOM is required/)).toBeVisible();
  expect(postCount).toBe(0);
});

test("product weight and volume reject four decimal places without posting", async ({
  page,
}) => {
  let postCount = 0;
  await mockSession(page, EDIT_PERMISSIONS);
  await mockProductCategories(page);
  await mockProductTypes(page);
  await mockUoms(page);
  await mockProducts(page, [], () => {
    postCount += 1;
  });

  await page.goto("/inventory/products/new");
  await fillProductIdentity(page, "FG-200");
  await selectRequiredProductReferences(page);

  await page.locator("#product-net-weight").fill("1.2345");
  await page.locator("#product-gross-weight").fill("1.300");
  await page.locator("#product-volume").fill("0.500");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(
    page.getByText(/Net weight must have at most 3 decimal places/),
  ).toBeVisible();
  expect(postCount).toBe(0);

  await page.locator("#product-net-weight").fill("1.234");
  await page.locator("#product-volume").fill("0.5005");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(
    page.getByText(/Unit volume must have at most 3 decimal places/),
  ).toBeVisible();
  expect(postCount).toBe(0);
});

test("gross weight below net weight shows a field error without posting", async ({
  page,
}) => {
  let postCount = 0;
  await mockSession(page, EDIT_PERMISSIONS);
  await mockProductCategories(page);
  await mockProductTypes(page);
  await mockUoms(page);
  await mockProducts(page, [], () => {
    postCount += 1;
  });

  await page.goto("/inventory/products/new");
  await fillProductIdentity(page, "FG-201");
  await selectRequiredProductReferences(page);

  await page.locator("#product-net-weight").fill("2.000");
  await page.locator("#product-gross-weight").fill("1.999");
  await page.locator("#product-volume").fill("0.100");
  await page.getByRole("button", { name: "Save" }).click();

  await expect(
    page.getByText(/Gross weight must be greater than or equal to net weight/),
  ).toBeVisible();
  expect(postCount).toBe(0);
});

test("product form fields use compact form-section density", async (
  { page },
  testInfo,
) => {
  const viewport = page.viewportSize() ?? { width: 0, height: 0 };
  if (viewport.width <= 980) {
    test.skip(
      true,
      `Form field density is a desktop layout check; ${testInfo.project.name} runs at ${viewport.width}px.`,
    );
    return;
  }

  await mockSession(page, EDIT_PERMISSIONS);
  await mockProductCategories(page);
  await mockProductTypes(page);
  await mockUoms(page);
  await mockProducts(page, [PRODUCT]);

  await page.goto(`/inventory/products/${PRODUCT_ID}`);
  await expect(page.locator("#product-sku")).toBeVisible();

  await page.evaluate(() => {
    document.documentElement.dataset.density = "compact";
  });
  const skuBox = await page.locator("#product-sku").boundingBox();
  const fieldBox = await page.locator(".field:has(#product-sku)").boundingBox();
  const measured = JSON.stringify({
    skuInputHeight: skuBox?.height ?? null,
    skuFieldBlockHeight: fieldBox?.height ?? null,
  });

  expect(skuBox, `SKU input has a bounding box: ${measured}`).not.toBeNull();
  expect(
    skuBox?.height ?? Number.POSITIVE_INFINITY,
    `SKU input height at form-section density (<= 32px): ${measured}`,
  ).toBeLessThanOrEqual(32);
  expect(fieldBox, `SKU field block has a bounding box: ${measured}`).not.toBeNull();
  expect(
    fieldBox?.height ?? Number.POSITIVE_INFINITY,
    `SKU field block height with label and hint (<= 84px): ${measured}`,
  ).toBeLessThanOrEqual(84);
});

test("category and type pickers filter and select without free text", async ({
  page,
}) => {
  let postCount = 0;
  await mockSession(page, EDIT_PERMISSIONS);
  await mockProductCategories(page);
  await mockProductTypes(page);
  await mockUoms(page);
  await mockProducts(page, [], () => {
    postCount += 1;
  });

  await page.goto("/inventory/products/new");

  await page
    .getByRole("button", { name: "Browse product categories" })
    .click();
  const categoryDialog = page.getByRole("dialog");
  await categoryDialog
    .getByPlaceholder("Search code, name or description")
    .fill("PKG");
  await expect(
    categoryDialog.getByRole("row").filter({ hasText: "Packaging" }),
  ).toBeVisible();
  await expect(
    categoryDialog.getByRole("row").filter({ hasText: "Bearings" }),
  ).toHaveCount(0);
  await categoryDialog.getByRole("row").filter({ hasText: "Packaging" }).click();
  await expect(page.getByTestId("product-category-display")).toHaveValue(
    "PKG · Packaging",
  );

  await page.getByRole("button", { name: "Browse product types" }).click();
  const typeDialog = page.getByRole("dialog");
  await typeDialog.getByPlaceholder("Search code or name").fill("CHILLED");
  await expect(
    typeDialog.getByRole("row").filter({ hasText: "Chilled" }),
  ).toBeVisible();
  await expect(
    typeDialog.getByRole("row").filter({ hasText: "Finished" }),
  ).toHaveCount(0);
  await typeDialog.getByRole("row").filter({ hasText: "Chilled" }).click();
  await expect(page.getByTestId("product-type-display")).toHaveValue(
    "COLD · Chilled",
  );

  expect(postCount).toBe(0);
});

test("UoM picker selects a unit and lot/serial tracking cannot coexist", async ({
  page,
}) => {
  let postBody: Record<string, unknown> | null = null;
  let idempotencyKey: string | undefined;
  await mockSession(page, EDIT_PERMISSIONS);
  await mockProductCategories(page);
  await mockProductTypes(page);
  await mockUoms(page);
  await mockWarehouses(page);
  await mockProductWarehouses(page);
  await mockProducts(page, [], (route) => {
    postBody = route.request().postDataJSON() as Record<string, unknown>;
    idempotencyKey = route.request().headers()["idempotency-key"];
  });

  await page.goto("/inventory/products/new");
  await fillProductIdentity(page, "FG-100");
  await selectRequiredProductReferences(page);

  await page.locator("#product-lot").check();
  await page.locator("#product-lot-policy").selectOption("FEFO");
  await page.locator("#product-serial").check();
  await page.getByRole("button", { name: "Save" }).click();

  await expect(
    page.getByText(/both lot-tracked and serial-tracked/),
  ).toBeVisible();
  expect(postBody).toBeNull();

  await page.locator("#product-serial").uncheck();
  await page.getByRole("button", { name: "Save" }).click();

  await expect(page).toHaveURL(new RegExp(`/inventory/products/${NEW_PRODUCT_ID}`));
  expect(postBody).not.toBeNull();
  expect(postBody).toMatchObject({
    sku: "FG-100",
    category_id: CATEGORY_BEARINGS_ID,
    type_id: TYPE_FINISHED_ID,
    uom_id: UOM_KG_ID,
    net_weight_kg: "0.000",
    gross_weight_kg: "0.000",
    unit_volume_m3: "0.000",
    lot_tracked: true,
    lot_policy: "FEFO",
    serial_tracked: false,
  });
  expect(idempotencyKey).toBeTruthy();
});

test("product save recovers when the record version moved on without losing edits", async ({
  page,
}) => {
  const product = { ...PRODUCT };
  await mockSession(page, EDIT_PERMISSIONS);
  await mockProductCategories(page);
  await mockProductTypes(page);
  await mockUoms(page);
  await mockWarehouses(page);
  await mockProductWarehouses(page);
  await mockProducts(page, [product]);

  await page.goto(`/inventory/products/${PRODUCT_ID}`);
  await expect(page.locator("#product-description")).toHaveValue(
    "Industrial Bearing 6204",
  );

  // Another user updates the product after this page loaded version 3.
  product.version = 4;
  product.description = "Industrial Bearing 6204 (server edit)";
  await page.locator("#product-description").fill("Industrial Bearing 6204 revised");
  await page.getByRole("button", { name: "Save" }).click();

  const conflict = page.getByTestId("product-conflict");
  await expect(conflict).toBeVisible();
  await expect(conflict).toContainText("It is now at version 4.");
  await expect(conflict).toContainText("Your edits are still here.");
  await expect(conflict).not.toContainText("If-Match");
  await expect(page.locator("#product-description")).toHaveValue(
    "Industrial Bearing 6204 revised",
  );
  expect(product.version).toBe(4);

  // A second Save is the deliberate overwrite of the current version.
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => product.version).toBe(5);
  await expect(page.locator("#product-description")).toHaveValue(
    "Industrial Bearing 6204 revised",
  );
  await expect(page.getByTestId("product-conflict")).toHaveCount(0);
  await expect(page.getByText("Product updated.")).toBeVisible();
});

test("product save can discard edits by reloading after a version conflict", async ({
  page,
}) => {
  const product = { ...PRODUCT };
  await mockSession(page, EDIT_PERMISSIONS);
  await mockProductCategories(page);
  await mockProductTypes(page);
  await mockUoms(page);
  await mockWarehouses(page);
  await mockProductWarehouses(page);
  await mockProducts(page, [product]);

  await page.goto(`/inventory/products/${PRODUCT_ID}`);
  await expect(page.locator("#product-description")).toHaveValue(
    "Industrial Bearing 6204",
  );
  product.version = 4;
  product.description = "Industrial Bearing 6204 (server edit)";
  await page.locator("#product-description").fill("Unsaved local edit");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("product-conflict")).toContainText(
    "It is now at version 4.",
  );

  await page.getByRole("button", { name: "Reload record" }).click();
  await expect(page.locator("#product-description")).toHaveValue(
    "Industrial Bearing 6204 (server edit)",
  );
  await expect(page.getByTestId("product-conflict")).toHaveCount(0);
  expect(product.version).toBe(4);
});

test("product category list renders and create screen posts", async ({ page }) => {
  let postBody: Record<string, unknown> | null = null;
  await mockSession(page, EDIT_PERMISSIONS);
  await mockProductCategories(page, {
    onPost: (route) => {
      postBody = route.request().postDataJSON() as Record<string, unknown>;
    },
  });

  await page.goto("/master-data/product-categories");
  await expect(
    page.getByRole("heading", { name: "Product categories", exact: true }),
  ).toBeVisible();
  const table = page.locator(".data-table");
  await expect(table.getByText("BEA", { exact: true })).toBeVisible();
  await expect(table.getByText("Bearings", { exact: true })).toBeVisible();
  await expect(table.getByText("Rolling and plain bearings")).toBeVisible();

  await page.getByRole("link", { name: "New category" }).click();
  await page.locator("#product-category-code").fill("newcat");
  await page.locator("#product-category-name").fill("New Category");
  await page
    .locator("#product-category-description")
    .fill("Created from the Playwright suite");
  await page.getByRole("button", { name: "Save" }).click();

  await expect
    .poll(() => postBody)
    .not.toBeNull();
  expect(postBody).toMatchObject({
    code: "newcat",
    name: "New Category",
    description: "Created from the Playwright suite",
    is_active: true,
  });
  await expect(page).toHaveURL(/\/master-data\/product-categories$/);
});

test("product type list renders and create screen posts refrigeration flag", async ({
  page,
}) => {
  let postBody: Record<string, unknown> | null = null;
  await mockSession(page, EDIT_PERMISSIONS);
  await mockProductTypes(page, {
    onPost: (route) => {
      postBody = route.request().postDataJSON() as Record<string, unknown>;
    },
  });

  await page.goto("/master-data/product-types");
  await expect(
    page.getByRole("heading", { name: "Product types", exact: true }),
  ).toBeVisible();
  const table = page.locator(".data-table");
  await expect(table.getByText("FIN", { exact: true })).toBeVisible();
  await expect(table.getByText("Finished", { exact: true })).toBeVisible();
  await expect(table.getByText("COLD", { exact: true })).toBeVisible();
  await expect(table.getByText("Yes", { exact: true })).toBeVisible();
  await expect(table.getByText("No", { exact: true }).first()).toBeVisible();

  await page.getByRole("link", { name: "New type" }).click();
  await page.locator("#product-type-code").fill("newtype");
  await page.locator("#product-type-name").fill("New Type");
  await page.locator("#product-type-refrigeration").check();
  await page.getByRole("button", { name: "Save" }).click();

  await expect
    .poll(() => postBody)
    .not.toBeNull();
  expect(postBody).toMatchObject({
    code: "newtype",
    name: "New Type",
    requires_refrigeration: true,
    is_active: true,
  });
  await expect(page).toHaveURL(/\/master-data\/product-types$/);
});

test("immutable category code conflict is surfaced without losing the form", async ({
  page,
}) => {
  await mockSession(page, EDIT_PERMISSIONS);
  await mockProductCategories(page, {
    onPatch: async (route) => {
      await route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "conflict",
            message: "Product category code is immutable after use.",
            details: { field: "code" },
          },
        }),
      });
      return true;
    },
  });

  await page.goto(
    `/master-data/product-categories/${CATEGORY_BEARINGS_ID}`,
  );
  await page.locator("#product-category-code").fill("BEAR");
  await page.getByRole("button", { name: "Save" }).click();

  await expect(page.getByTestId("product-category-form-error")).toContainText(
    /IMMUTABLE AFTER USE/i,
  );
  await expect(page.locator("#product-category-code")).toHaveValue("BEAR");
  await expect(page).toHaveURL(
    new RegExp(`/master-data/product-categories/${CATEGORY_BEARINGS_ID}$`),
  );
});

test("a warehouse's goods-in instructions are saved, limited and cleared", async ({
  page,
}) => {
  let warehouse: Record<string, unknown> = {
    ...WAREHOUSE,
    goods_in_instructions: "Use bay 2.",
  };
  const bodies: Record<string, unknown>[] = [];
  await mockSession(page, EDIT_PERMISSIONS);
  await mockWarehouses(page);
  await page.route(`**/api/v1/warehouses/${WAREHOUSE_ID}`, async (route) => {
    if (route.request().method() === "PATCH") {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      bodies.push(body);
      warehouse = { ...warehouse, ...body };
    }
    return json(route, warehouse, 200, '"1"');
  });

  const instructions = page.getByLabel("Goods-in instructions");
  const save = page.getByRole("button", { name: "Save", exact: true });
  await page.goto(`/master-data/warehouses/${WAREHOUSE_ID}`);
  await expect(instructions).toHaveValue("Use bay 2.");
  await instructions.fill("x".repeat(501));
  await save.click();
  await expect(
    page.getByText("Goods-in instructions must be 500 characters or fewer."),
  ).toBeVisible();
  await instructions.fill("Book a slot first.\nUse bay 3.");
  await save.click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0]?.goods_in_instructions).toBe("Book a slot first.\nUse bay 3.");

  await page.goto(`/master-data/warehouses/${WAREHOUSE_ID}`);
  await expect(instructions).toHaveValue("Book a slot first.\nUse bay 3.");
  await instructions.fill("");
  await save.click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1]?.goods_in_instructions).toBeNull();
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
  await expect(page.getByRole("link", { name: "View" })).toBeVisible();
  await expect(page.getByRole("link", { name: "New warehouse" })).toHaveCount(0);

  await page.goto("/master-data/locations");
  const table = page.locator(".data-table");
  await expect(table.getByText("MAIN · Main Warehouse").first()).toBeVisible();
  await expect(table.getByText("A-01-03")).toBeVisible();
  await expect(table.locator("tbody").getByText("Sellable")).toBeVisible();
  await expect(table.getByText("Qa-hold")).toBeVisible();
  await expect(table.locator("tbody").getByText("Virtual")).toBeVisible();
});

test("view-only sessions get the no-permission state and read-only screens", async ({
  page,
}) => {
  await mockSession(page, VIEW_PERMISSIONS);
  await mockProductCategories(page);
  await mockProductTypes(page);
  await mockUoms(page);
  await mockWarehouses(page);
  await mockProductWarehouses(page);
  await mockProducts(page, [PRODUCT]);

  await page.goto("/inventory/products/new");
  await expect(page.getByText("No permission")).toBeVisible();
  await expect(page.getByText("catalog:product:edit")).toBeVisible();

  await page.goto("/inventory/products");
  await expect(page.getByTestId("product-list-read-only")).toBeVisible();
  await expect(page.getByRole("link", { name: "New product" })).toHaveCount(0);

  await page.goto(`/inventory/products/${PRODUCT_ID}`);
  await expect(page.getByTestId("product-read-only")).toBeVisible();
  await expect(page.locator("#product-sku")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0);

  await page.goto("/master-data/product-categories");
  await expect(
    page.getByTestId("product-category-list-read-only"),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "New category" }),
  ).toHaveCount(0);

  await page.goto(`/master-data/product-categories/${CATEGORY_BEARINGS_ID}`);
  await expect(page.getByTestId("product-category-read-only")).toBeVisible();
  await expect(page.locator("#product-category-code")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0);

  await page.goto("/master-data/product-types");
  await expect(page.getByTestId("product-type-list-read-only")).toBeVisible();
  await expect(page.getByRole("link", { name: "New type" })).toHaveCount(0);

  await page.goto(`/master-data/product-types/${TYPE_FINISHED_ID}`);
  await expect(page.getByTestId("product-type-read-only")).toBeVisible();
  await expect(page.locator("#product-type-code")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0);
});

test("product warehouse links show the default location code, never the raw id", async ({
  page,
}) => {
  await mockSession(page, EDIT_PERMISSIONS);
  await mockProductCategories(page);
  await mockProductTypes(page);
  await mockUoms(page);
  await mockWarehouses(page);
  await mockProducts(page, [PRODUCT]);
  await mockProductWarehouses(page, [
    {
      id: "00000000-0000-0000-0000-000000000701",
      product_id: PRODUCT_ID,
      warehouse_id: WAREHOUSE_ID,
      allow_negative_stock: false,
      default_location_id: LOCATION_SELLABLE_ID,
      default_location_code: "A-01-03",
      default_location_name: "Picking bay",
      version: 1,
      created_by: "MSBUK1",
      updated_by: "MSBUK1",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    },
    {
      id: "00000000-0000-0000-0000-000000000702",
      product_id: PRODUCT_ID,
      warehouse_id: WAREHOUSE_ID,
      allow_negative_stock: true,
      default_location_id: null,
      default_location_code: null,
      default_location_name: null,
      version: 1,
      created_by: "MSBUK1",
      updated_by: "MSBUK1",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    },
  ]);

  await page.goto(`/inventory/products/${PRODUCT_ID}`);

  const warehouses = page.locator("section[aria-labelledby='product-warehouses']");
  await expect(
    warehouses.getByText("Default location", { exact: true }),
  ).toBeVisible();
  await expect(warehouses.getByText("A-01-03 · Picking bay")).toBeVisible();
  await expect(warehouses.getByText(LOCATION_SELLABLE_ID)).toHaveCount(0);
  await expect(warehouses).not.toContainText(LOCATION_SELLABLE_ID);

  const rows = warehouses.getByRole("row");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(2)).toContainText("—");
  await expect(rows.nth(2)).not.toContainText("A-01-03");
});

test("product warehouse link save recovers when its version moved on", async ({
  page,
}) => {
  const link: Record<string, unknown> = {
    id: "00000000-0000-0000-0000-000000000701",
    product_id: PRODUCT_ID,
    warehouse_id: WAREHOUSE_ID,
    allow_negative_stock: false,
    default_location_id: null,
    default_location_code: null,
    default_location_name: null,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
  await mockSession(page, EDIT_PERMISSIONS);
  await mockProductCategories(page);
  await mockProductTypes(page);
  await mockUoms(page);
  await mockWarehouses(page);
  await mockLocations(page);
  await mockProducts(page, [{ ...PRODUCT }]);
  await mockProductWarehouses(page, [link]);

  await page.goto(`/inventory/products/${PRODUCT_ID}`);
  const section = page.locator("section[aria-labelledby='product-warehouses']");
  await section.getByRole("button", { name: "Edit" }).click();
  await expect(page.getByTestId("product-warehouse-edit")).toBeVisible();
  const allowNegative = page.locator("#pw-allow-negative");
  await expect(allowNegative).not.toBeChecked();

  link.version = 2;
  await allowNegative.check();
  await section.getByRole("button", { name: "Save link" }).click();
  const editor = page.getByTestId("product-warehouse-edit");
  await expect(editor).toContainText("It is now at version 2.");
  await expect(editor).toContainText("Your edits are still here.");
  await expect(editor).not.toContainText("If-Match");
  await expect(allowNegative).toBeChecked();
  expect(link.version).toBe(2);

  await section.getByRole("button", { name: "Save link" }).click();
  await expect.poll(() => link.version).toBe(3);
  await expect(page.getByTestId("product-warehouse-edit")).toHaveCount(0);
  expect(link.allow_negative_stock).toBe(true);
});

test("product form labels sit above their controls and stay close at compact density", async (
  { page },
  testInfo,
) => {
  const viewport = page.viewportSize() ?? { width: 0, height: 0 };
  if (viewport.width <= 980) {
    test.skip(
      true,
      `Inline labels are a desktop layout check; ${testInfo.project.name} runs at ${viewport.width}px.`,
    );
    return;
  }

  await mockSession(page, EDIT_PERMISSIONS);
  await mockProductCategories(page);
  await mockProductTypes(page);
  await mockUoms(page);
  await mockProducts(page, [PRODUCT]);

  await page.goto(`/inventory/products/${PRODUCT_ID}`);
  await expect(page.locator("#product-sku")).toBeVisible();

  await page.evaluate(() => {
    document.documentElement.dataset.density = "compact";
  });
  const labelBox = await page
    .locator("label[for='product-sku']")
    .boundingBox();
  const skuBox = await page.locator("#product-sku").boundingBox();
  const fieldBox = await page.locator(".field:has(#product-sku)").boundingBox();
  const measured = JSON.stringify({ labelBox, skuBox, fieldBox });

  expect(labelBox, `SKU label has a bounding box: ${measured}`).not.toBeNull();
  expect(skuBox, `SKU input has a bounding box: ${measured}`).not.toBeNull();
  const labelGap =
    (skuBox?.y ?? Number.POSITIVE_INFINITY) -
    ((labelBox?.y ?? 0) + (labelBox?.height ?? 0));
  expect(labelGap, `SKU label is above the control: ${measured}`).toBeGreaterThanOrEqual(0);
  expect(labelGap, `SKU label stays close to the control: ${measured}`).toBeLessThanOrEqual(8);
  expect(labelBox?.x, `SKU label lines up with the control: ${measured}`).toBe(skuBox?.x);
  expect(
    skuBox?.height ?? Number.POSITIVE_INFINITY,
    `SKU input height at form-section density (<= 32px): ${measured}`,
  ).toBeLessThanOrEqual(32);
});
