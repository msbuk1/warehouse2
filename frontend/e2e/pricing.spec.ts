import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const PRODUCT_ID = "00000000-0000-0000-0000-000000000301";
const PRODUCT_2_ID = "00000000-0000-0000-0000-000000000302";
const CUSTOMER_ID = "00000000-0000-0000-0000-000000000401";
const CATEGORY_ID = "00000000-0000-0000-0000-000000000501";
const TYPE_ID = "00000000-0000-0000-0000-000000000601";
const PRICE_LIST_ID = "00000000-0000-0000-0000-000000000701";
const NEW_PRICE_LIST_ID = "00000000-0000-0000-0000-000000000702";
const CUSTOMER_PRICE_ID = "00000000-0000-0000-0000-000000000801";
const NEW_CUSTOMER_PRICE_ID = "00000000-0000-0000-0000-000000000802";
const DISCOUNT_ID = "00000000-0000-0000-0000-000000000901";
const NEW_DISCOUNT_ID = "00000000-0000-0000-0000-000000000902";

const VIEW_PERMISSIONS = [
  "dashboard:view",
  "catalog:product:view",
  "partners:customer:view",
  "sales:pricing:view",
];

const EDIT_PERMISSIONS = [...VIEW_PERMISSIONS, "sales:pricing:edit"];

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

function product(id: string, sku: string, description: string) {
  return {
    id,
    sku,
    description,
    category_id: CATEGORY_ID,
    category_code: "BEA",
    category_name: "Bearings",
    type_id: TYPE_ID,
    type_code: "FIN",
    type_name: "Finished",
    uom_id: "00000000-0000-0000-0000-000000000101",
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
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-02T09:00:00Z",
    updated_at: "2026-01-03T14:22:00Z",
  };
}

const PRODUCTS = [
  product(PRODUCT_ID, "FG-001-01", "Industrial Bearing 6204"),
  product(PRODUCT_2_ID, "FG-001-02", "Industrial Bearing 6205"),
];

const CUSTOMERS = [
  {
    id: CUSTOMER_ID,
    code: "CUST-001",
    name: "Acme Distribution",
    is_active: true,
    payment_term_id: null,
    credit_limit: "5000.00",
    currency: "GBP",
    vat_registration_number: null,
    tax_status: null,
    vat_code_id: null,
    customer_group_id: null,
    credit_hold: false,
    email: null,
    phone: null,
    address_line1: null,
    address_line2: null,
    city: null,
    county: null,
    postcode: null,
    country_code: null,
    has_bank_details: false,
    account_number_masked: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const CATEGORIES = [
  {
    id: CATEGORY_ID,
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
    id: TYPE_ID,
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

interface MockPriceList {
  id: string;
  name: string;
  is_active: boolean;
  valid_from: string | null;
  valid_to: string | null;
  lines: Array<Record<string, unknown>>;
}

interface MockCustomerPrice {
  id: string;
  customer_id: string;
  customer_code: string | null;
  customer_name: string | null;
  product_id: string;
  product_code: string | null;
  product_name: string | null;
  min_qty: string;
  unit_price: string;
  valid_from: string | null;
  valid_to: string | null;
  is_active: boolean;
}

interface MockDiscount {
  id: string;
  scope_type: string;
  product_id: string | null;
  product_code: string | null;
  product_name: string | null;
  product_type_id: string | null;
  product_type_name: string | null;
  category_id: string | null;
  category_name: string | null;
  discount_pct: string;
  valid_from: string | null;
  valid_to: string | null;
  is_active: boolean;
}

interface PricingMockState {
  priceLists: MockPriceList[];
  customerPrices: MockCustomerPrice[];
  discounts: MockDiscount[];
  priceListPostBody: Record<string, unknown> | null;
  customerPricePostBody: Record<string, unknown> | null;
  discountPostBody: Record<string, unknown> | null;
  previewBody: Record<string, unknown> | null;
}

function newPricingState(): PricingMockState {
  return {
    priceLists: [
      {
        id: PRICE_LIST_ID,
        name: "Group Default",
        is_active: true,
        valid_from: "2026-01-01",
        valid_to: null,
        lines: [
          {
            id: "00000000-0000-0000-0000-000000000703",
            line_number: 1,
            product_id: PRODUCT_ID,
            product_code: "FG-001-01",
            product_name: "Industrial Bearing 6204",
            min_qty: "1",
            unit_price: "6.95",
            valid_from: null,
            valid_to: null,
          },
        ],
      },
    ],
    customerPrices: [
      {
        id: CUSTOMER_PRICE_ID,
        customer_id: CUSTOMER_ID,
        customer_code: "CUST-001",
        customer_name: "Acme Distribution",
        product_id: PRODUCT_ID,
        product_code: "FG-001-01",
        product_name: "Industrial Bearing 6204",
        min_qty: "50",
        unit_price: "5.25",
        valid_from: "2026-01-01",
        valid_to: null,
        is_active: true,
      },
    ],
    discounts: [
      {
        id: DISCOUNT_ID,
        scope_type: "CATEGORY",
        product_id: null,
        product_code: null,
        product_name: null,
        product_type_id: null,
        product_type_name: null,
        category_id: CATEGORY_ID,
        category_name: "Bearings",
        discount_pct: "5",
        valid_from: null,
        valid_to: null,
        is_active: true,
      },
    ],
    priceListPostBody: null,
    customerPricePostBody: null,
    discountPostBody: null,
    previewBody: null,
  };
}

async function mockPricing(page: Page, state: PricingMockState) {
  await page.route("**/api/v1/pricing/preview", async (route) => {
    if (route.request().method() === "POST") {
      state.previewBody = route.request().postDataJSON() as Record<
        string,
        unknown
      >;
      return json(route, {
        unit_price: "5.50",
        discount_pct: "10",
        line_total: "550.00",
        source: "GROUP_DEFAULT_PRICE_LIST",
        matched_min_qty: "100",
        price_list_id: PRICE_LIST_ID,
        customer_price_id: null,
      });
    }
    return route.fallback();
  });

  await page.route("**/api/v1/price-lists**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/price-lists") {
      return json(route, JSON.parse(pagePayload(state.priceLists)));
    }
    if (
      request.method() === "POST" &&
      url.pathname === "/api/v1/price-lists"
    ) {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.priceListPostBody = body;
      const created: MockPriceList = {
        id: NEW_PRICE_LIST_ID,
        name: String(body.name ?? ""),
        is_active: Boolean(body.is_active ?? true),
        valid_from: (body.valid_from as string | null) ?? null,
        valid_to: (body.valid_to as string | null) ?? null,
        lines: Array.isArray(body.lines)
          ? (body.lines as Array<Record<string, unknown>>).map(
              (line, index) => ({
                id: `00000000-0000-0000-0000-00000000071${index}`,
                line_number: index + 1,
                product_id: line.product_id,
                product_code: "FG-001-01",
                product_name: "Industrial Bearing 6204",
                min_qty: line.min_qty,
                unit_price: line.unit_price,
                valid_from: line.valid_from ?? null,
                valid_to: line.valid_to ?? null,
              }),
            )
          : [],
      };
      state.priceLists = [...state.priceLists, created];
      return json(route, created, 201, '"1"');
    }
    if (
      request.method() === "GET" &&
      /^\/api\/v1\/price-lists\/[^/]+$/.test(url.pathname)
    ) {
      const id = url.pathname.split("/").pop();
      const record =
        state.priceLists.find((row) => row.id === id) ?? state.priceLists[0];
      return json(route, record, 200, '"1"');
    }
    if (request.method() === "PATCH") {
      const id = url.pathname.split("/").pop();
      const record =
        state.priceLists.find((row) => row.id === id) ?? state.priceLists[0];
      const body = request.postDataJSON() as Record<string, unknown>;
      return json(route, { ...record, ...body }, 200, '"2"');
    }
    if (
      request.method() === "POST" &&
      url.pathname.endsWith("/deactivate")
    ) {
      return json(route, { ...state.priceLists[0], is_active: false });
    }
    return route.fallback();
  });

  await page.route("**/api/v1/customer-prices**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      request.method() === "GET" &&
      url.pathname === "/api/v1/customer-prices"
    ) {
      return json(route, JSON.parse(pagePayload(state.customerPrices)));
    }
    if (
      request.method() === "POST" &&
      url.pathname === "/api/v1/customer-prices"
    ) {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.customerPricePostBody = body;
      const created: MockCustomerPrice = {
        id: NEW_CUSTOMER_PRICE_ID,
        customer_id: String(body.customer_id ?? CUSTOMER_ID),
        customer_code: "CUST-001",
        customer_name: "Acme Distribution",
        product_id: String(body.product_id ?? PRODUCT_ID),
        product_code: "FG-001-01",
        product_name: "Industrial Bearing 6204",
        min_qty: String(body.min_qty ?? "1"),
        unit_price: String(body.unit_price ?? "0"),
        valid_from: (body.valid_from as string | null) ?? null,
        valid_to: (body.valid_to as string | null) ?? null,
        is_active: Boolean(body.is_active ?? true),
      };
      state.customerPrices = [...state.customerPrices, created];
      return json(route, created, 201, '"1"');
    }
    if (
      request.method() === "GET" &&
      /^\/api\/v1\/customer-prices\/[^/]+$/.test(url.pathname)
    ) {
      const id = url.pathname.split("/").pop();
      const record =
        state.customerPrices.find((row) => row.id === id) ??
        state.customerPrices[0];
      return json(route, record, 200, '"1"');
    }
    if (request.method() === "PATCH") {
      const id = url.pathname.split("/").pop();
      const record =
        state.customerPrices.find((row) => row.id === id) ??
        state.customerPrices[0];
      const body = request.postDataJSON() as Record<string, unknown>;
      return json(route, { ...record, ...body }, 200, '"2"');
    }
    if (request.method() === "POST" && url.pathname.endsWith("/deactivate")) {
      return json(route, { ...state.customerPrices[0], is_active: false });
    }
    return route.fallback();
  });

  await page.route("**/api/v1/discounts**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/discounts") {
      return json(route, JSON.parse(pagePayload(state.discounts)));
    }
    if (request.method() === "POST" && url.pathname === "/api/v1/discounts") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.discountPostBody = body;
      const created: MockDiscount = {
        id: NEW_DISCOUNT_ID,
        scope_type: String(body.scope_type ?? "PRODUCT"),
        product_id: (body.product_id as string | null) ?? null,
        product_code: body.product_id ? "FG-001-01" : null,
        product_name: body.product_id ? "Industrial Bearing 6204" : null,
        product_type_id: (body.product_type_id as string | null) ?? null,
        product_type_name: body.product_type_id ? "Finished" : null,
        category_id: (body.category_id as string | null) ?? null,
        category_name: body.category_id ? "Bearings" : null,
        discount_pct: String(body.discount_pct ?? "0"),
        valid_from: (body.valid_from as string | null) ?? null,
        valid_to: (body.valid_to as string | null) ?? null,
        is_active: Boolean(body.is_active ?? true),
      };
      state.discounts = [...state.discounts, created];
      return json(route, created, 201, '"1"');
    }
    if (
      request.method() === "GET" &&
      /^\/api\/v1\/discounts\/[^/]+$/.test(url.pathname)
    ) {
      const id = url.pathname.split("/").pop();
      const record =
        state.discounts.find((row) => row.id === id) ?? state.discounts[0];
      return json(route, record, 200, '"1"');
    }
    if (request.method() === "PATCH") {
      const id = url.pathname.split("/").pop();
      const record =
        state.discounts.find((row) => row.id === id) ?? state.discounts[0];
      const body = request.postDataJSON() as Record<string, unknown>;
      return json(route, { ...record, ...body }, 200, '"2"');
    }
    if (request.method() === "POST" && url.pathname.endsWith("/deactivate")) {
      return json(route, { ...state.discounts[0], is_active: false });
    }
    return route.fallback();
  });
}

async function mockCatalogs(page: Page) {
  await page.route("**/api/v1/products**", async (route) => {
    const url = new URL(route.request().url());
    if (
      route.request().method() === "GET" &&
      url.pathname === "/api/v1/products"
    ) {
      return json(route, JSON.parse(pagePayload(PRODUCTS)));
    }
    if (
      route.request().method() === "GET" &&
      /^\/api\/v1\/products\/[^/]+$/.test(url.pathname)
    ) {
      const id = url.pathname.split("/").pop();
      const record = PRODUCTS.find((row) => row.id === id) ?? PRODUCTS[0];
      return json(route, record, 200, '"1"');
    }
    return route.fallback();
  });
  await page.route("**/api/v1/customers**", async (route) => {
    const url = new URL(route.request().url());
    // "/api/v1/customer-prices" also matches this glob; hand it on.
    if (
      route.request().method() === "GET" &&
      url.pathname === "/api/v1/customers"
    ) {
      return json(route, JSON.parse(pagePayload(CUSTOMERS)));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/product-categories**", async (route) => {
    const url = new URL(route.request().url());
    if (
      route.request().method() === "GET" &&
      url.pathname === "/api/v1/product-categories"
    ) {
      return json(route, JSON.parse(pagePayload(CATEGORIES)));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/product-types**", async (route) => {
    const url = new URL(route.request().url());
    if (
      route.request().method() === "GET" &&
      url.pathname === "/api/v1/product-types"
    ) {
      return json(route, JSON.parse(pagePayload(PRODUCT_TYPES)));
    }
    return route.fallback();
  });
}

async function pickRow(
  page: Page,
  browseLabel: string,
  searchPlaceholder: string,
  searchText: string,
  rowText: string,
) {
  await page.getByRole("button", { name: browseLabel }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByPlaceholder(searchPlaceholder).fill(searchText);
  await dialog.getByRole("row").filter({ hasText: rowText }).first().click();
}

test("price-list form adds two break lines and posts the payload shape", async ({
  page,
}) => {
  const state = newPricingState();
  await mockSession(page, EDIT_PERMISSIONS);
  await mockCatalogs(page);
  await mockPricing(page, state);

  await page.goto("/sales/price-lists/new");
  await page.locator("#price-list-name").fill("Trade List");

  await pickRow(
    page,
    "Browse line 1 product",
    "SEARCH SKU OR DESCRIPTION",
    "FG-001-01",
    "Industrial Bearing 6204",
  );
  await expect(page.getByTestId("price-list-line-1-product-display")).toHaveValue(
    "FG-001-01 · Industrial Bearing 6204",
  );
  await page.getByTestId("price-list-line-1-min-qty").fill("1");
  await page.getByTestId("price-list-line-1-unit-price").fill("6.95");

  await page.getByRole("button", { name: "[ ADD LINE ]" }).click();

  await pickRow(
    page,
    "Browse line 2 product",
    "SEARCH SKU OR DESCRIPTION",
    "FG-001-01",
    "Industrial Bearing 6204",
  );
  await expect(page.getByTestId("price-list-line-2-product-display")).toHaveValue(
    "FG-001-01 · Industrial Bearing 6204",
  );
  await page.getByTestId("price-list-line-2-min-qty").fill("100");
  await page.getByTestId("price-list-line-2-unit-price").fill("5.50");

  await page.getByRole("button", { name: "[ SAVE ]" }).click();

  await expect.poll(() => state.priceListPostBody).not.toBeNull();
  expect(state.priceListPostBody).toMatchObject({
    name: "Trade List",
    is_active: true,
    valid_from: null,
    valid_to: null,
  });
  const lines = state.priceListPostBody?.lines as
    | Array<Record<string, unknown>>
    | undefined;
  expect(lines).toHaveLength(2);
  expect(lines?.[0]).toMatchObject({
    product_id: PRODUCT_ID,
    min_qty: "1",
    unit_price: "6.95",
    valid_from: null,
    valid_to: null,
    is_active: true,
  });
  expect(lines?.[1]).toMatchObject({
    product_id: PRODUCT_ID,
    min_qty: "100",
    unit_price: "5.50",
    valid_from: null,
    valid_to: null,
    is_active: true,
  });
  await expect(page).toHaveURL(/\/sales\/price-lists$/);
  await expect(page.getByText("Trade List")).toBeVisible();
});

test("customer-price form saves a negotiated price", async ({ page }) => {
  const state = newPricingState();
  await mockSession(page, EDIT_PERMISSIONS);
  await mockCatalogs(page);
  await mockPricing(page, state);

  await page.goto("/sales/customer-prices/new");

  await pickRow(
    page,
    "Browse customers",
    "SEARCH CODE OR NAME",
    "CUST-001",
    "Acme Distribution",
  );
  await expect(page.getByTestId("customer-price-customer-display")).toHaveValue(
    "CUST-001 · Acme Distribution",
  );
  await pickRow(
    page,
    "Browse products",
    "SEARCH SKU OR DESCRIPTION",
    "FG-001-01",
    "Industrial Bearing 6204",
  );
  await expect(page.getByTestId("customer-price-product-display")).toHaveValue(
    "FG-001-01 · Industrial Bearing 6204",
  );

  await page.locator("#customer-price-min-qty").fill("50");
  await page.locator("#customer-price-unit-price").fill("5.25");
  await page.locator("#customer-price-valid-from").fill("2026-01-01");

  await page.getByRole("button", { name: "[ SAVE ]" }).click();

  await expect.poll(() => state.customerPricePostBody).not.toBeNull();
  expect(state.customerPricePostBody).toMatchObject({
    customer_id: CUSTOMER_ID,
    product_id: PRODUCT_ID,
    min_qty: "50",
    unit_price: "5.25",
    valid_from: "2026-01-01",
    valid_to: null,
    is_active: true,
  });
  await expect(page).toHaveURL(/\/sales\/customer-prices$/);
  await expect(page.getByText(/£5\.25/)).toBeVisible();
});

test("discount scope switch swaps the picker and posts null scope targets", async ({
  page,
}) => {
  const state = newPricingState();
  await mockSession(page, EDIT_PERMISSIONS);
  await mockCatalogs(page);
  await mockPricing(page, state);

  await page.goto("/sales/discounts/new");

  await expect(page.getByTestId("discount-product-display")).toBeVisible();
  await pickRow(
    page,
    "Browse discount products",
    "SEARCH SKU OR DESCRIPTION",
    "FG-001-01",
    "Industrial Bearing 6204",
  );
  await expect(page.getByTestId("discount-product-display")).toHaveValue(
    "FG-001-01 · Industrial Bearing 6204",
  );

  await page.getByTestId("discount-scope-select").selectOption("CATEGORY");

  await expect(page.getByTestId("discount-product-display")).toHaveCount(0);
  await expect(page.getByTestId("discount-category-display")).toBeVisible();

  await pickRow(
    page,
    "Browse categories",
    "SEARCH CODE, NAME OR DESCRIPTION",
    "BEA",
    "Bearings",
  );
  await expect(page.getByTestId("discount-category-display")).toHaveValue(
    "BEA · Bearings",
  );

  await page.locator("#discount-pct").fill("12.5");
  await page.getByRole("button", { name: "[ SAVE ]" }).click();

  await expect.poll(() => state.discountPostBody).not.toBeNull();
  expect(state.discountPostBody).toMatchObject({
    scope_type: "CATEGORY",
    product_id: null,
    product_type_id: null,
    category_id: CATEGORY_ID,
    discount_pct: "12.5",
    is_active: true,
  });
  await expect(page).toHaveURL(/\/sales\/discounts$/);
  await expect(page.getByText("12.5%")).toBeVisible();
});

test("pricing preview panel resolves the group default source and break", async ({
  page,
}) => {
  const state = newPricingState();
  await mockSession(page, EDIT_PERMISSIONS);
  await mockCatalogs(page);
  await mockPricing(page, state);

  await page.goto("/sales/customer-prices/new");

  await pickRow(
    page,
    "Browse preview product",
    "SEARCH SKU OR DESCRIPTION",
    "FG-001-01",
    "Industrial Bearing 6204",
  );
  await expect(page.getByTestId("pricing-preview-product-display")).toHaveValue(
    "FG-001-01 · Industrial Bearing 6204",
  );
  await page.getByTestId("pricing-preview-quantity").fill("100");
  await page.getByRole("button", { name: "[ RESOLVE ]" }).click();

  await expect(page.getByTestId("pricing-preview-source")).toHaveText(
    "GROUP DEFAULT LIST",
  );
  await expect(page.getByTestId("pricing-preview-line-total")).toHaveText(
    "£550.00",
  );
  await expect(page.getByTestId("pricing-preview-matched-break")).toHaveText(
    "100",
  );
  await expect(page.getByText("£5.50")).toBeVisible();

  expect(state.previewBody).toMatchObject({
    product_id: PRODUCT_ID,
    customer_id: null,
    quantity: "100",
    header_price_list_id: null,
    line_override_price: null,
    line_override_discount_pct: null,
  });
  expect(typeof state.previewBody?.document_date).toBe("string");
  expect(state.previewBody?.document_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
});

test("pricing screens are denied without sales:pricing:view", async ({
  page,
}) => {
  await mockSession(page, [
    "dashboard:view",
    "catalog:product:view",
    "partners:customer:view",
  ]);
  const state = newPricingState();
  await mockCatalogs(page);
  await mockPricing(page, state);

  await page.goto("/sales/price-lists");
  await expect(page.getByText("NO PERMISSION")).toBeVisible();
  await expect(page.getByText("sales:pricing:view")).toBeVisible();

  await page.goto("/sales/customer-prices");
  await expect(page.getByText("NO PERMISSION")).toBeVisible();
  await expect(page.getByText("sales:pricing:view")).toBeVisible();

  await page.goto("/sales/discounts");
  await expect(page.getByText("NO PERMISSION")).toBeVisible();
  await expect(page.getByText("sales:pricing:view")).toBeVisible();
});
