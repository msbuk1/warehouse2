import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

/**
 * Post-build amendments for features 03/04/05/06 (frontend against the
 * fixed contract). Mocks follow the existing spec style: one branching
 * route handler per resource, mutable in-memory records where a refetch
 * must reflect a mutation.
 */

const UOM_EA_ID = "00000000-0000-0000-0000-000000000101";
const UOM_KG_ID = "00000000-0000-0000-0000-000000000102";
const WAREHOUSE_ID = "00000000-0000-0000-000000000201";
const PRODUCT_ID = "00000000-0000-0000-0000-000000000301";
const NEW_PRODUCT_ID = "00000000-0000-0000-0000-000000000302";
const SUPPLIER_ID = "00000000-0000-0000-0000-000000000701";
const CUSTOMER_ID = "00000000-0000-0000-0000-000000000801";
const TERM_30_ID = "00000000-0000-0000-0000-000000000901";
const GROUP_TRADE_ID = "00000000-0000-0000-0000-000000000a01";
const VAT_STD_ID = "00000000-0000-0000-0000-000000001101";
const VAT_PUR_ID = "00000000-0000-0000-0000-000000001102";
const ACCOUNT_ASSETS_ID = "00000000-0000-0000-0000-000000001001";
const ACCOUNT_CASH_ID = "00000000-0000-0000-0000-000000001002";
const ACCOUNT_NEW_ID = "00000000-0000-0000-0000-000000001099";
const PAYMENT_METHOD_BACS_ID = "00000000-0000-0000-0000-000000001201";
const PAYMENT_METHOD_CHEQUE_ID = "00000000-0000-0000-0000-000000001202";
const NEW_PAYMENT_METHOD_ID = "00000000-0000-0000-0000-000000001299";
const NEW_VAT_CODE_ID = "00000000-0000-0000-0000-000000001199";
const CUSTOMER_ACCOUNT_NUMBER = "87654321";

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

function errorJson(route: Route, status: number, message: string) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify({
      error: { code: "conflict", message, details: null },
    }),
  });
}

// ---------------------------------------------------------------------------
// Shared catalogue mocks
// ---------------------------------------------------------------------------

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
    id: "00000000-0000-0000-0000-000000000501",
    code: "BEA",
    name: "Bearings",
    description: "Rolling and plain bearings",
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
    id: "00000000-0000-0000-0000-000000000601",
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
];

const PRODUCT = {
  id: PRODUCT_ID,
  sku: "FG-001-01",
  description: "Industrial Bearing 6204",
  category_id: CATEGORIES[0].id,
  category_code: "BEA",
  category_name: "Bearings",
  type_id: PRODUCT_TYPES[0].id,
  type_code: "FIN",
  type_name: "Finished",
  uom_id: UOM_EA_ID,
  sales_uom_id: null,
  sales_uom_conversion: null,
  vat_code_id: null,
  expiry_tracked: false,
  default_supplier_id: null,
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
  address: null,
  is_active: true,
  version: 1,
  created_by: "MSBUK1",
  updated_by: "MSBUK1",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const VAT_CODES = [
  {
    id: VAT_STD_ID,
    code: "STD",
    name: "Standard",
    category: "standard",
    output_account_id: null,
    input_account_id: null,
    is_active: true,
    applies_to: "BOTH",
    rates: [],
  },
  {
    id: VAT_PUR_ID,
    code: "PUR",
    name: "Purchase Only",
    category: "standard",
    output_account_id: null,
    input_account_id: null,
    is_active: true,
    applies_to: "PURCHASE",
    rates: [],
  },
];

const SUPPLIER = {
  id: SUPPLIER_ID,
  code: "SUP-001",
  name: "Acme Bearings Ltd",
  is_active: true,
  payment_term_id: TERM_30_ID,
  vat_registration_number: "GB123456789",
  tax_status: "VAT REGISTERED",
  vat_code_id: null,
  currency: "GBP",
  email: "ap@acme.example",
  phone: "01234 567890",
  lead_time_days: 7,
  address_line1: null,
  address_line2: null,
  city: null,
  county: null,
  postcode: null,
  country_code: null,
  has_bank_details: true,
  account_number_masked: "****5678",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
};

const CUSTOMER = {
  id: CUSTOMER_ID,
  code: "CUS-001",
  name: "Northwind Traders",
  is_active: true,
  payment_term_id: TERM_30_ID,
  credit_limit: "10000.00",
  currency: "GBP",
  vat_registration_number: "GB987654321",
  tax_status: "VAT REGISTERED",
  vat_code_id: null,
  customer_group_id: GROUP_TRADE_ID,
  credit_hold: false,
  email: "orders@northwind.example",
  phone: "01999 000111",
  address_line1: null,
  address_line2: null,
  city: null,
  county: null,
  postcode: null,
  country_code: null,
  has_bank_details: true,
  account_number_masked: "****4321",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
};

const CUSTOMER_BANK = {
  customer_id: CUSTOMER_ID,
  account_name: "Northwind Traders",
  account_number: CUSTOMER_ACCOUNT_NUMBER,
  sort_code: "20-00-00",
  iban: "GB29 NWBK 6016 1331 9268 19",
  swift_bic: "NWBKGB2L",
};

async function mockSimpleList(
  page: Page,
  pattern: string,
  path: string,
  records: unknown[],
) {
  await page.route(pattern, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === path) {
      return json(route, JSON.parse(pagePayload(records)));
    }
    return route.fallback();
  });
}

async function mockVatCodes(page: Page) {
  await mockSimpleList(page, "**/api/v1/vat-codes**", "/api/v1/vat-codes", VAT_CODES);
}

async function mockPaymentTermsAndGroups(page: Page) {
  await mockSimpleList(page, "**/api/v1/payment-terms**", "/api/v1/payment-terms", [
    {
      id: TERM_30_ID,
      code: "30D",
      name: "Net 30",
      days: 30,
      valid_from: null,
      valid_to: null,
      is_active: true,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    },
  ]);
  await mockSimpleList(
    page,
    "**/api/v1/customer-groups**",
    "/api/v1/customer-groups",
    [
      {
        id: GROUP_TRADE_ID,
        code: "TRADE",
        name: "Trade",
        is_active: true,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
    ],
  );
}

interface ProductAmendmentCapture {
  productPostBody: Record<string, unknown> | null;
  barcodePostBody: Record<string, unknown> | null;
  itemSupplierPostBody: Record<string, unknown> | null;
}

async function mockProductAmendments(
  page: Page,
  capture: ProductAmendmentCapture,
) {
  const barcodes: Record<string, unknown>[] = [];
  const itemSuppliers: Record<string, unknown>[] = [];
  await page.route("**/api/v1/products**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;

    if (request.method() === "GET" && path === "/api/v1/products") {
      return json(route, JSON.parse(pagePayload([PRODUCT])));
    }
    if (request.method() === "POST" && path === "/api/v1/products") {
      capture.productPostBody = request.postDataJSON() as Record<string, unknown>;
      const body = capture.productPostBody;
      return json(
        route,
        {
          ...PRODUCT,
          id: NEW_PRODUCT_ID,
          sku: body.sku,
          sales_uom_id: body.sales_uom_id ?? null,
          sales_uom_conversion: body.sales_uom_conversion ?? null,
          vat_code_id: body.vat_code_id ?? null,
          expiry_tracked: body.expiry_tracked ?? false,
          version: 1,
        },
        201,
        '"1"',
      );
    }
    const barcodeMatch = path.match(
      /^\/api\/v1\/products\/([^/]+)\/barcodes(?:\/([^/]+))?$/,
    );
    if (barcodeMatch) {
      if (request.method() === "GET") {
        return json(route, JSON.parse(pagePayload(barcodes)));
      }
      if (request.method() === "POST") {
        capture.barcodePostBody = request.postDataJSON() as Record<
          string,
          unknown
        >;
        const body = capture.barcodePostBody;
        const created = {
          id: "00000000-0000-0000-0000-000000000901",
          product_id: barcodeMatch[1],
          barcode: body.barcode,
          uom_id: body.uom_id ?? null,
          is_primary: body.is_primary ?? false,
        };
        barcodes.push(created);
        return json(route, created, 201);
      }
      if (request.method() === "DELETE") {
        const index = barcodes.findIndex((row) => row.id === barcodeMatch[2]);
        if (index >= 0) {
          barcodes.splice(index, 1);
        }
        return route.fulfill({ status: 204, body: "" });
      }
    }
    const supplierMatch = path.match(
      /^\/api\/v1\/products\/([^/]+)\/suppliers(?:\/([^/]+)(?:\/deactivate)?)?$/,
    );
    if (supplierMatch) {
      if (request.method() === "GET") {
        return json(route, JSON.parse(pagePayload(itemSuppliers)));
      }
      if (request.method() === "POST" && !supplierMatch[2]) {
        capture.itemSupplierPostBody = request.postDataJSON() as Record<
          string,
          unknown
        >;
        const body = capture.itemSupplierPostBody;
        const created = {
          id: "00000000-0000-0000-0000-000000000902",
          product_id: supplierMatch[1],
          supplier_id: body.supplier_id,
          supplier_part_number: body.supplier_part_number ?? null,
          lead_time_days: body.lead_time_days ?? null,
          unit_cost: body.unit_cost ?? null,
          moq: body.moq ?? null,
          order_multiple: body.order_multiple ?? null,
          is_default: body.is_default ?? false,
          is_active: true,
        };
        itemSuppliers.push(created);
        return json(route, created, 201);
      }
      if (request.method() === "PATCH") {
        const body = request.postDataJSON() as Record<string, unknown>;
        const row = itemSuppliers.find((entry) => entry.id === supplierMatch[2]);
        return json(route, { ...row, ...body });
      }
      if (request.method() === "POST") {
        const row = itemSuppliers.find((entry) => entry.id === supplierMatch[2]);
        if (row) {
          row.is_active = false;
        }
        return json(route, row ?? {});
      }
    }
    if (request.method() === "GET" && path !== "/api/v1/products/by-barcode" && /^\/api\/v1\/products\/[^/]+$/.test(path)) {
      const id = path.split("/").pop();
      const record =
        id === NEW_PRODUCT_ID ? { ...PRODUCT, id: NEW_PRODUCT_ID } : PRODUCT;
      return json(route, record, 200, `"${record.version}"`);
    }
    if (request.method() === "PATCH") {
      const body = request.postDataJSON() as Record<string, unknown>;
      return json(route, { ...PRODUCT, ...body }, 200, '"4"');
    }
    return route.fallback();
  });
  await mockSimpleList(page, "**/api/v1/suppliers**", "/api/v1/suppliers", [
    SUPPLIER,
  ]);
  await mockSimpleList(page, "**/api/v1/warehouses**", "/api/v1/warehouses", [
    WAREHOUSE,
  ]);
  await mockSimpleList(
    page,
    "**/api/v1/product-warehouses**",
    "/api/v1/product-warehouses",
    [],
  );
}

async function mockCatalogueBasics(page: Page) {
  await mockSimpleList(page, "**/api/v1/uoms**", "/api/v1/uoms", UOMS);
  await mockSimpleList(
    page,
    "**/api/v1/product-categories**",
    "/api/v1/product-categories",
    CATEGORIES,
  );
  await mockSimpleList(
    page,
    "**/api/v1/product-types**",
    "/api/v1/product-types",
    PRODUCT_TYPES,
  );
}

async function pickFromDialog(
  page: Page,
  browseLabel: string,
  heading: string,
  searchPlaceholder: string,
  search: string,
  rowText: string,
) {
  await page.getByRole("button", { name: browseLabel }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: heading }),
  ).toBeVisible();
  await dialog.getByPlaceholder(searchPlaceholder).fill(search);
  await dialog.getByRole("row").filter({ hasText: rowText }).click();
}

const PRODUCT_EDIT_PERMISSIONS = [
  "dashboard:view",
  "catalog:product:view",
  "catalog:product:edit",
  "catalog:supplier-price:edit",
  "catalog:uom:view",
  "warehouse:warehouse:view",
  "accounting:vat:view",
  "partners:supplier:view",
];

// ---------------------------------------------------------------------------
// 03 identity
// ---------------------------------------------------------------------------

test("user email field validates format and saves the address", async ({
  page,
}) => {
  const managerId = BASE_USER.id;
  let patchBody: Record<string, unknown> | null = null;
  await mockSession(page, [
    "identity:self",
    "identity:users:view",
    "identity:users:manage",
  ]);
  await page.route("**/api/v1/admin/roles", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" }),
  );
  await page.route("**/api/v1/admin/users**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const user = {
      id: managerId,
      login: "MSBUK1",
      display_name: "MSBUK1",
      email: null,
      is_active: true,
      mfa_required: false,
      mfa_enrolled: false,
      location_scope: null,
      theme: "standard",
      theme_mode: "dark",
      roles: [],
      permissions: [],
      explicit_permissions: [],
      break_glass: [],
      last_login_at: null,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };
    if (request.method() === "GET" && url.pathname === "/api/v1/admin/users") {
      return json(route, JSON.parse(pagePayload([user])));
    }
    if (request.method() === "PUT" && url.pathname.endsWith("/roles")) {
      return json(route, user);
    }
    if (request.method() === "PATCH") {
      patchBody = request.postDataJSON() as Record<string, unknown>;
      return json(route, { ...user, ...patchBody }, 200, '"2"');
    }
    if (request.method() === "GET") {
      return json(route, user, 200, '"1"');
    }
    return route.fallback();
  });

  await page.goto(`/admin/users/${managerId}`);
  await expect(page.locator("#user-email")).toBeVisible();
  await expect(page.locator("#user-email")).toHaveValue("");

  await page.locator("#user-email").fill("not-an-email");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(
    page.getByText(/Email must be a valid email address/),
  ).toBeVisible();
  expect(patchBody).toBeNull();

  await page.locator("#user-email").fill("alerts@example.com");
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => patchBody).not.toBeNull();
  expect(patchBody).toMatchObject({ email: "alerts@example.com" });
  await expect(page).toHaveURL(/\/admin\/users$/);
});

// ---------------------------------------------------------------------------
// 04 catalog / warehouse
// ---------------------------------------------------------------------------

test("product sales UoM and conversion are required together and greater than zero", async ({
  page,
}) => {
  const capture: ProductAmendmentCapture = {
    productPostBody: null,
    barcodePostBody: null,
    itemSupplierPostBody: null,
  };
  await mockSession(page, PRODUCT_EDIT_PERMISSIONS);
  await mockCatalogueBasics(page);
  await mockVatCodes(page);
  await mockProductAmendments(page, capture);

  await page.goto("/inventory/products/new");
  await page.locator("#product-sku").fill("FG-300");
  await page.locator("#product-description").fill("Amendment product");
  await pickFromDialog(
    page,
    "Browse product categories",
    "Select product category",
    "Search code, name or description",
    "BEA",
    "Bearings",
  );
  await pickFromDialog(
    page,
    "Browse product types",
    "Select product type",
    "Search code or name",
    "FIN",
    "Finished",
  );
  await pickFromDialog(
    page,
    "Browse units of measure",
    "Select unit of measure",
    "Search code or description",
    "EA",
    "Each",
  );
  await pickFromDialog(
    page,
    "Browse sales units of measure",
    "Select sales unit of measure",
    "Search code or description",
    "KG",
    "Kilogram",
  );
  await expect(page.getByTestId("product-sales-uom-display")).toHaveValue(
    "KG · Kilogram",
  );

  await page.getByRole("button", { name: "Save" }).click();
  await expect(
    page.getByText(/sales UOM conversion is required/),
  ).toBeVisible();
  expect(capture.productPostBody).toBeNull();

  await page.locator("#product-sales-uom-conversion").fill("0");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(
    page.getByText(/Sales UOM conversion must be greater than zero/),
  ).toBeVisible();
  expect(capture.productPostBody).toBeNull();

  await page.locator("#product-sales-uom-conversion").fill("12.500");
  await page.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => capture.productPostBody).not.toBeNull();
  expect(capture.productPostBody).toMatchObject({
    sku: "FG-300",
    sales_uom_id: UOM_KG_ID,
    sales_uom_conversion: "12.500",
    vat_code_id: null,
    expiry_tracked: false,
  });
  await expect(page).toHaveURL(
    new RegExp(`/inventory/products/${NEW_PRODUCT_ID}$`),
  );
});

test("product barcode add posts the barcode and shows the primary row", async ({
  page,
}) => {
  const capture: ProductAmendmentCapture = {
    productPostBody: null,
    barcodePostBody: null,
    itemSupplierPostBody: null,
  };
  await mockSession(page, PRODUCT_EDIT_PERMISSIONS);
  await mockCatalogueBasics(page);
  await mockVatCodes(page);
  await mockProductAmendments(page, capture);

  await page.goto(`/inventory/products/${PRODUCT_ID}`);
  await expect(page.locator("#product-barcode-value")).toBeVisible();

  await page.locator("#product-barcode-value").fill("5012345678900");
  await page.locator("#product-barcode-primary").check();
  await page.getByRole("button", { name: "Add barcode" }).click();

  await expect.poll(() => capture.barcodePostBody).not.toBeNull();
  expect(capture.barcodePostBody).toMatchObject({
    barcode: "5012345678900",
    uom_id: null,
    is_primary: true,
  });
  await expect(page.getByText("5012345678900")).toBeVisible();
  await expect(page.getByText("Primary").first()).toBeVisible();
});

test("item supplier default toggle posts is_default with a decimal-string cost", async ({
  page,
}) => {
  const capture: ProductAmendmentCapture = {
    productPostBody: null,
    barcodePostBody: null,
    itemSupplierPostBody: null,
  };
  await mockSession(page, PRODUCT_EDIT_PERMISSIONS);
  await mockCatalogueBasics(page);
  await mockVatCodes(page);
  await mockProductAmendments(page, capture);

  await page.goto(`/inventory/products/${PRODUCT_ID}`);
  await expect(page.getByTestId("item-supplier-display")).toBeVisible();

  await pickFromDialog(
    page,
    "Browse suppliers",
    "Select supplier",
    "Search code or name",
    "SUP-001",
    "Acme Bearings Ltd",
  );
  await expect(page.getByTestId("item-supplier-display")).toHaveValue(
    "SUP-001 · Acme Bearings Ltd",
  );
  await page.locator("#item-supplier-part-number").fill("AB-6204");
  await page.locator("#item-supplier-cost").fill("4.5000");
  await page.locator("#item-supplier-default").check();
  await page.getByRole("button", { name: "Add supplier" }).click();

  await expect.poll(() => capture.itemSupplierPostBody).not.toBeNull();
  expect(capture.itemSupplierPostBody).toMatchObject({
    supplier_id: SUPPLIER_ID,
    supplier_part_number: "AB-6204",
    unit_cost: "4.5000",
    is_default: true,
  });
  expect(typeof capture.itemSupplierPostBody?.unit_cost).toBe("string");
  await expect(page.getByText("Default").first()).toBeVisible();
});

test("location type select is saved on create", async ({ page }) => {
  let postBody: Record<string, unknown> | null = null;
  await mockSession(page, [
    "dashboard:view",
    "warehouse:warehouse:view",
    "warehouse:location:view",
    "warehouse:location:edit",
  ]);
  await mockSimpleList(page, "**/api/v1/warehouses**", "/api/v1/warehouses", [
    WAREHOUSE,
  ]);
  await page.route("**/api/v1/locations**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/locations") {
      return json(route, JSON.parse(pagePayload([])));
    }
    if (request.method() === "POST" && url.pathname === "/api/v1/locations") {
      postBody = request.postDataJSON() as Record<string, unknown>;
      return json(
        route,
        {
          id: "00000000-0000-0000-0000-000000000499",
          ...postBody,
          is_virtual: true,
          version: 1,
          created_by: "MSBUK1",
          updated_by: "MSBUK1",
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        },
        201,
        '"1"',
      );
    }
    return route.fallback();
  });

  await page.goto("/master-data/locations/new");
  await pickFromDialog(
    page,
    "Browse warehouses",
    "Select warehouse",
    "Search code or name",
    "MAIN",
    "Main Warehouse",
  );
  await page.locator("#location-code").fill("QA-01");
  await page.locator("#location-type").selectOption("QC_HOLD");
  await expect(page.locator("#location-type")).toHaveValue("QC_HOLD");
  await page.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => postBody).not.toBeNull();
  expect(postBody).toMatchObject({
    code: "QA-01",
    location_type: "QC_HOLD",
  });
  expect(postBody).not.toHaveProperty("is_virtual");
  await expect(page).toHaveURL(/\/master-data\/locations$/);
});

// ---------------------------------------------------------------------------
// 05 partners
// ---------------------------------------------------------------------------

const PARTNER_PERMISSIONS = [
  "dashboard:view",
  "partners:supplier:view",
  "partners:supplier:edit",
  "partners:customer:view",
  "partners:customer:edit",
  "partners:customer-group:view",
  "partners:payment-term:view",
  "accounting:vat:view",
];

async function mockSuppliersForAmendments(
  page: Page,
  capture: { patchBody: Record<string, unknown> | null },
) {
  const record = { ...SUPPLIER };
  await page.route("**/api/v1/suppliers**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/suppliers") {
      return json(route, JSON.parse(pagePayload([record])));
    }
    if (request.method() === "GET" && /^\/api\/v1\/suppliers\/[^/]+$/.test(url.pathname)) {
      return json(route, record, 200, '"1"');
    }
    if (request.method() === "PATCH") {
      capture.patchBody = request.postDataJSON() as Record<string, unknown>;
      return json(route, { ...record, ...capture.patchBody }, 200, '"2"');
    }
    return route.fallback();
  });
}

test("supplier address section and default VAT picker save together", async ({
  page,
}) => {
  const capture: { patchBody: Record<string, unknown> | null } = {
    patchBody: null,
  };
  await mockSession(page, PARTNER_PERMISSIONS);
  await mockSuppliersForAmendments(page, capture);
  await mockPaymentTermsAndGroups(page);
  await mockVatCodes(page);

  await page.goto(`/master-data/suppliers/${SUPPLIER_ID}`);
  await expect(page.locator("#supplier-address-line1")).toBeVisible();
  await expect(page.getByTestId("supplier-vat-code-display")).toBeVisible();

  await page.locator("#supplier-address-line1").fill("Unit 4, Bearing Way");
  await page.locator("#supplier-city").fill("Sheffield");
  await page.locator("#supplier-country-code").fill("gb");
  await pickFromDialog(
    page,
    "Browse VAT codes",
    "SELECT VAT CODE",
    "SEARCH CODE OR NAME",
    "STD",
    "Standard",
  );
  await expect(page.getByTestId("supplier-vat-code-display")).toHaveValue(
    "STD · Standard",
  );

  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => capture.patchBody).not.toBeNull();
  expect(capture.patchBody).toMatchObject({
    address_line1: "Unit 4, Bearing Way",
    city: "Sheffield",
    country_code: "GB",
    vat_code_id: VAT_STD_ID,
  });
});

async function mockCustomersForAmendments(
  page: Page,
  capture: { bankGetCount: number; bankPatchBody: Record<string, unknown> | null },
) {
  const record = { ...CUSTOMER };
  await page.route("**/api/v1/customers**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      request.method() === "GET" &&
      url.pathname === `/api/v1/customers/${CUSTOMER_ID}/bank-details`
    ) {
      capture.bankGetCount += 1;
      return json(route, CUSTOMER_BANK);
    }
    if (
      request.method() === "PATCH" &&
      url.pathname === `/api/v1/customers/${CUSTOMER_ID}/bank-details`
    ) {
      capture.bankPatchBody = request.postDataJSON() as Record<string, unknown>;
      return json(route, { ...CUSTOMER_BANK, ...capture.bankPatchBody });
    }
    if (request.method() === "GET" && url.pathname === "/api/v1/customers") {
      return json(route, JSON.parse(pagePayload([record])));
    }
    if (request.method() === "GET" && /^\/api\/v1\/customers\/[^/]+$/.test(url.pathname)) {
      return json(route, record, 200, '"1"');
    }
    if (request.method() === "PATCH") {
      return json(route, { ...record, ...(request.postDataJSON() as object) }, 200, '"2"');
    }
    return route.fallback();
  });
}

test("customer bank reveal is gated without banking:view", async ({ page }) => {
  const capture = { bankGetCount: 0, bankPatchBody: null };
  await mockSession(page, PARTNER_PERMISSIONS);
  await mockCustomersForAmendments(page, capture);
  await mockPaymentTermsAndGroups(page);

  await page.goto(`/master-data/customers/${CUSTOMER_ID}`);
  await expect(page.getByTestId("customer-bank-masked")).toContainText("****4321");
  await expect(page.getByRole("button", { name: "Reveal", exact: true })).toHaveCount(0);
  await expect(page.getByText(CUSTOMER_ACCOUNT_NUMBER)).toHaveCount(0);
  expect(capture.bankGetCount).toBe(0);
});

test("customer bank reveal fetches, hide clears, and the edit dialog patches", async ({
  page,
}) => {
  const capture = { bankGetCount: 0, bankPatchBody: null };
  await mockSession(page, [
    ...PARTNER_PERMISSIONS,
    "partners:banking:view",
    "partners:banking:edit",
  ]);
  await mockCustomersForAmendments(page, capture);
  await mockPaymentTermsAndGroups(page);

  await page.goto(`/master-data/customers/${CUSTOMER_ID}`);
  await page.getByRole("button", { name: "Reveal", exact: true }).click();
  await expect(page.getByTestId("customer-bank-revealed")).toContainText(
    CUSTOMER_ACCOUNT_NUMBER,
  );
  expect(capture.bankGetCount).toBe(1);

  await page.getByRole("button", { name: "Hide", exact: true }).click();
  await expect(page.getByTestId("customer-bank-revealed")).toHaveCount(0);
  await expect(page.getByText(CUSTOMER_ACCOUNT_NUMBER)).toHaveCount(0);

  await page.getByRole("button", { name: "Edit bank details" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Edit bank details" }),
  ).toBeVisible();
  await page.locator("#bank-account-number").fill("99999999");
  await dialog.getByRole("button", { name: "Save bank details" }).click();
  await expect.poll(() => capture.bankPatchBody).not.toBeNull();
  expect(capture.bankPatchBody).toMatchObject({
    account_number: "99999999",
  });
});

const PAYMENT_METHODS = [
  { id: PAYMENT_METHOD_BACS_ID, code: "BACS", name: "Bank transfer (BACS)", is_active: true },
  { id: PAYMENT_METHOD_CHEQUE_ID, code: "CHEQUE", name: "Cheque", is_active: true },
];

async function mockPaymentMethods(
  page: Page,
  capture: { postBody: Record<string, unknown> | null },
) {
  await page.route("**/api/v1/payment-methods**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/payment-methods") {
      return json(route, JSON.parse(pagePayload(PAYMENT_METHODS)));
    }
    if (request.method() === "POST" && url.pathname === "/api/v1/payment-methods") {
      capture.postBody = request.postDataJSON() as Record<string, unknown>;
      return json(
        route,
        { id: NEW_PAYMENT_METHOD_ID, ...capture.postBody },
        201,
        '"1"',
      );
    }
    if (
      request.method() === "GET" &&
      /^\/api\/v1\/payment-methods\/[^/]+$/.test(url.pathname)
    ) {
      const id = url.pathname.split("/").pop();
      const record =
        PAYMENT_METHODS.find((row) => row.id === id) ?? PAYMENT_METHODS[0];
      return json(route, record, 200, '"1"');
    }
    return route.fallback();
  });
}

test("payment methods list renders the seeded BACS row and create posts", async ({
  page,
}) => {
  const capture: { postBody: Record<string, unknown> | null } = {
    postBody: null,
  };
  await mockSession(page, [
    "dashboard:view",
    "partners:payment-method:view",
    "partners:payment-method:edit",
  ]);
  await mockPaymentMethods(page, capture);

  await page.goto("/master-data/payment-methods");
  await expect(
    page.getByRole("heading", { name: "Payment methods", exact: true }),
  ).toBeVisible();
  const table = page.locator(".data-table");
  await expect(table.getByText("BACS", { exact: true })).toBeVisible();
  await expect(table.getByText("Bank transfer (BACS)")).toBeVisible();
  await expect(table.getByText("CHEQUE", { exact: true })).toBeVisible();

  await page.getByRole("link", { name: "New method" }).click();
  await page.locator("#payment-method-code").fill("CARD");
  await page.locator("#payment-method-name").fill("Card");
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => capture.postBody).not.toBeNull();
  expect(capture.postBody).toMatchObject({
    code: "CARD",
    name: "Card",
    is_active: true,
  });
  await expect(page).toHaveURL(/\/master-data\/payment-methods$/);
});

test("payment methods screen shows denied state without the view scope", async ({
  page,
}) => {
  const capture: { postBody: Record<string, unknown> | null } = {
    postBody: null,
  };
  await mockSession(page, ["dashboard:view"]);
  await mockPaymentMethods(page, capture);

  await page.goto("/master-data/payment-methods");
  await expect(page.getByText("No permission")).toBeVisible();
  await expect(page.getByText("partners:payment-method:view")).toBeVisible();
});

// ---------------------------------------------------------------------------
// 06 ledger (+ delete amendments)
// ---------------------------------------------------------------------------

const LEDGER_PERMISSIONS = [
  "dashboard:view",
  "accounting:account:view",
  "accounting:account:edit",
  "accounting:vat:view",
  "accounting:vat:edit",
];

const ACCOUNTS = [
  {
    id: ACCOUNT_ASSETS_ID,
    code: "1000",
    name: "Assets",
    account_type: "ASSET",
    parent_id: null,
    description: null,
    is_header: true,
    is_control: false,
    is_system: false,
    is_active: true,
  },
  {
    id: ACCOUNT_CASH_ID,
    code: "1100",
    name: "Cash at Bank",
    account_type: "ASSET",
    parent_id: ACCOUNT_ASSETS_ID,
    description: null,
    is_header: false,
    is_control: false,
    is_system: true,
    is_active: true,
  },
];

async function mockAccountsAmendments(
  page: Page,
  options: {
    deleteConflict?: boolean;
    postBody?: { current: Record<string, unknown> | null };
    deleteIds?: string[];
  } = {},
) {
  const records = ACCOUNTS.map((row) => ({ ...row }));
  await page.route("**/api/v1/accounts**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/accounts") {
      return json(route, JSON.parse(pagePayload(records)));
    }
    if (request.method() === "POST" && url.pathname === "/api/v1/accounts") {
      const body = request.postDataJSON() as Record<string, unknown>;
      if (options.postBody) {
        options.postBody.current = body;
      }
      return json(
        route,
        { id: ACCOUNT_NEW_ID, ...body, parent_id: body.parent_id ?? null, is_system: false },
        201,
        '"1"',
      );
    }
    if (request.method() === "DELETE" && /^\/api\/v1\/accounts\/[^/]+$/.test(url.pathname)) {
      const id = url.pathname.split("/").pop() ?? "";
      options.deleteIds?.push(id);
      if (options.deleteConflict) {
        return errorJson(
          route,
          409,
          "Account 1000 has journal lines and cannot be deleted.",
        );
      }
      const index = records.findIndex((row) => row.id === id);
      if (index >= 0) {
        records.splice(index, 1);
      }
      return route.fulfill({ status: 204, body: "" });
    }
    if (request.method() === "GET" && /^\/api\/v1\/accounts\/[^/]+$/.test(url.pathname)) {
      const id = url.pathname.split("/").pop();
      const record = records.find((row) => row.id === id) ?? records[0];
      return json(route, record, 200, '"1"');
    }
    if (request.method() === "PATCH") {
      const body = request.postDataJSON() as Record<string, unknown>;
      return json(route, { ...records[0], ...body }, 200, '"2"');
    }
    return route.fallback();
  });
}

test("account description field saves on create", async ({ page }) => {
  const postBody: { current: Record<string, unknown> | null } = { current: null };
  await mockSession(page, LEDGER_PERMISSIONS);
  await mockAccountsAmendments(page, { postBody });

  await page.goto("/finance/accounts/new");
  await page.locator("#account-code").fill("1190");
  await page.locator("#account-name").fill("Petty Cash");
  await expect(page.locator("#account-description")).toBeVisible();
  await page.locator("#account-description").fill("Everyday spending account");
  await page.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => postBody.current).not.toBeNull();
  expect(postBody.current).toMatchObject({
    code: "1190",
    description: "Everyday spending account",
  });
});

test("account delete is absent on system rows and confirm deletes a normal account", async ({
  page,
}) => {
  const deleteIds: string[] = [];
  await mockSession(page, LEDGER_PERMISSIONS);
  await mockAccountsAmendments(page, { deleteIds });

  await page.goto("/finance/accounts");
  const table = page.locator(".data-table");
  const systemRow = table.getByRole("row").filter({ hasText: "1100" });
  await expect(systemRow.getByRole("button", { name: "Delete" })).toHaveCount(0);
  const normalRow = table.getByRole("row").filter({ hasText: "Assets" });
  await expect(
    normalRow.getByRole("button", { name: "Delete" }),
  ).toBeVisible();

  await normalRow.getByRole("button", { name: "Delete" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Delete account" }),
  ).toBeVisible();
  await expect(dialog.getByText(/permanent/)).toBeVisible();
  await dialog.getByRole("button", { name: "Delete" }).click();

  await expect.poll(() => deleteIds).toEqual([ACCOUNT_ASSETS_ID]);
  await expect(dialog).toBeHidden();
  await expect(page.locator(".data-table").getByText("1000")).toHaveCount(0);
});

test("account delete 409 surfaces the server message and keeps the row", async ({
  page,
}) => {
  await mockSession(page, LEDGER_PERMISSIONS);
  await mockAccountsAmendments(page, { deleteConflict: true });

  await page.goto("/finance/accounts");
  const table = page.locator(".data-table");
  await table
    .getByRole("row")
    .filter({ hasText: "Assets" })
    .getByRole("button", { name: "Delete" })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Delete" }).click();

  await expect(dialog.getByText(/has journal lines/)).toBeVisible();
  await expect(table.getByText("1000")).toBeVisible();
});

async function mockVatCodesAmendments(
  page: Page,
  options: {
    deleteConflict?: boolean;
    postBody?: { current: Record<string, unknown> | null };
    deleteIds?: string[];
  } = {},
) {
  const records = VAT_CODES.map((row) => ({
    ...row,
    rates:
      row.id === VAT_STD_ID
        ? [
            {
              id: "00000000-0000-0000-0000-000000001151",
              rate_pct: "20",
              valid_from: null,
              valid_to: null,
            },
            {
              id: "00000000-0000-0000-0000-000000001152",
              rate_pct: "5",
              valid_from: null,
              valid_to: null,
            },
          ]
        : [],
  }));
  await page.route("**/api/v1/vat-codes**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/vat-codes") {
      return json(route, JSON.parse(pagePayload(records)));
    }
    if (request.method() === "POST" && url.pathname === "/api/v1/vat-codes") {
      const body = request.postDataJSON() as Record<string, unknown>;
      if (options.postBody) {
        options.postBody.current = body;
      }
      return json(
        route,
        {
          id: NEW_VAT_CODE_ID,
          ...body,
          output_account_id: body.output_account_id ?? null,
          input_account_id: body.input_account_id ?? null,
          rates: [],
        },
        201,
        '"1"',
      );
    }
    if (request.method() === "DELETE" && /^\/api\/v1\/vat-codes\/[^/]+$/.test(url.pathname)) {
      const id = url.pathname.split("/").pop() ?? "";
      options.deleteIds?.push(id);
      if (options.deleteConflict) {
        return errorJson(
          route,
          409,
          "VAT code cannot be deleted because a product references it.",
        );
      }
      const index = records.findIndex((row) => row.id === id);
      if (index >= 0) {
        records.splice(index, 1);
      }
      return route.fulfill({ status: 204, body: "" });
    }
    if (request.method() === "GET" && /^\/api\/v1\/vat-codes\/[^/]+$/.test(url.pathname)) {
      const id = url.pathname.split("/").pop();
      const record =
        records.find((row) => row.id === id) ??
        records[0] ?? { ...VAT_CODES[0], id: NEW_VAT_CODE_ID, rates: [] };
      return json(route, record, 200, '"1"');
    }
    if (request.method() === "PATCH") {
      const body = request.postDataJSON() as Record<string, unknown>;
      return json(route, { ...records[0], ...body }, 200, '"2"');
    }
    return route.fallback();
  });
  await mockSimpleList(page, "**/api/v1/accounts**", "/api/v1/accounts", ACCOUNTS);
}

test("VAT code applies-to select saves on create", async ({ page }) => {
  const postBody: { current: Record<string, unknown> | null } = { current: null };
  await mockSession(page, LEDGER_PERMISSIONS);
  await mockVatCodesAmendments(page, { postBody });

  await page.goto("/finance/vat-codes/new");
  await page.locator("#vat-code").fill("NEWS");
  await page.locator("#vat-name").fill("News");
  await expect(page.locator("#vat-applies-to")).toHaveValue("BOTH");
  await page.locator("#vat-applies-to").selectOption("PURCHASE");
  await page.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => postBody.current).not.toBeNull();
  expect(postBody.current).toMatchObject({
    code: "NEWS",
    applies_to: "PURCHASE",
  });
});

test("VAT code delete cascades rates: DELETE called and row gone", async ({
  page,
}) => {
  const deleteIds: string[] = [];
  await mockSession(page, LEDGER_PERMISSIONS);
  await mockVatCodesAmendments(page, { deleteIds });

  await page.goto("/finance/vat-codes");
  const table = page.locator(".data-table");
  await expect(table.getByText("STD", { exact: true })).toBeVisible();
  // The mocked STD code carries two rates; deleting it must still succeed.
  const stdRow = table.getByRole("row").filter({ hasText: "STD" });
  await expect(stdRow.getByText("02")).toBeVisible();
  await stdRow.getByRole("button", { name: "Delete" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Delete VAT code" }),
  ).toBeVisible();
  await expect(dialog.getByText(/All its rates are deleted too/)).toBeVisible();
  await dialog.getByRole("button", { name: "Delete" }).click();

  await expect.poll(() => deleteIds).toEqual([VAT_STD_ID]);
  await expect(dialog).toBeHidden();
  await expect(table.getByText("STD", { exact: true })).toHaveCount(0);
});

test("VAT code delete 409 on product reference surfaces the server message and keeps the row", async ({
  page,
}) => {
  await mockSession(page, LEDGER_PERMISSIONS);
  await mockVatCodesAmendments(page, { deleteConflict: true });

  await page.goto("/finance/vat-codes");
  const table = page.locator(".data-table");
  await table
    .getByRole("row")
    .filter({ hasText: "STD" })
    .getByRole("button", { name: "Delete" })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Delete" }).click();

  await expect(dialog.getByText(/a product references it/)).toBeVisible();
  await expect(table.getByText("STD", { exact: true })).toBeVisible();
});
