import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const PRODUCT_ID = "00000000-0000-0000-0000-000000000301";
const CATEGORY_ID = "00000000-0000-0000-0000-000000000501";
const TYPE_ID = "00000000-0000-0000-0000-000000000601";
const UOM_ID = "00000000-0000-0000-0000-000000000101";
const WAREHOUSE_ID = "00000000-0000-0000-0000-000000000201";
const SUPPLIER_ID = "00000000-0000-0000-0000-000000000701";
const CUSTOMER_ID = "00000000-0000-0000-0000-000000000801";
const GROUP_ID = "00000000-0000-0000-0000-000000000901";

const INV_ID = "00000000-0000-0000-0000-000000001101";
const INV_SPARES_ID = "00000000-0000-0000-0000-000000001102";
const HEADER_ID = "00000000-0000-0000-0000-000000001100";
const COGS_ID = "00000000-0000-0000-0000-000000001103";
const PPV_ID = "00000000-0000-0000-0000-000000001104";
const SAE_ID = "00000000-0000-0000-0000-000000001105";
const GRNI_ID = "00000000-0000-0000-0000-000000001106";
const VAT_OUT_ID = "00000000-0000-0000-0000-000000001107";
const VAT_IN_ID = "00000000-0000-0000-0000-000000001108";
const VAT_CLEAR_ID = "00000000-0000-0000-0000-000000001109";
const YE_ID = "00000000-0000-0000-0000-000000001110";

const RULE_ID = "00000000-0000-0000-0000-000000002101";
const COMPANY_RULE_ID = "00000000-0000-0000-0000-000000002102";
const UNRESOLVED_PRODUCT_ID = "00000000-0000-0000-0000-00000000dead";

const FULL_PERMISSIONS = [
  "dashboard:view",
  "catalog:product:view",
  "catalog:product:edit",
  "catalog:uom:view",
  "warehouse:warehouse:view",
  "partners:supplier:view",
  "accounting:account:view",
  "accounting:settings:view",
  "accounting:settings:edit",
  "accounting:determination:view",
  "accounting:determination:edit",
  "accounting:determination:simulate",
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

function account(
  id: string,
  code: string,
  name: string,
  accountType: string,
  flags: { is_header?: boolean; is_control?: boolean } = {},
) {
  return {
    id,
    code,
    name,
    account_type: accountType,
    parent_id: null,
    is_header: flags.is_header ?? false,
    is_control: flags.is_control ?? false,
    is_system: true,
    is_active: true,
    description: null,
  };
}

const ACCOUNTS = [
  account(HEADER_ID, "1000", "Assets", "ASSET", { is_header: true }),
  account(INV_ID, "1300", "Inventory", "ASSET", { is_control: true }),
  account(INV_SPARES_ID, "1310", "Inventory Spares", "ASSET", {
    is_control: true,
  }),
  account(COGS_ID, "5100", "Cost of Sales", "EXPENSE"),
  account(PPV_ID, "5150", "Purchase Price Variance", "EXPENSE"),
  account(SAE_ID, "5160", "Stock Adjustment", "EXPENSE"),
  account(GRNI_ID, "2150", "Goods Received Not Invoiced", "LIABILITY", {
    is_control: true,
  }),
  account(VAT_OUT_ID, "2200", "VAT Output", "LIABILITY"),
  account(VAT_IN_ID, "2300", "VAT Input", "ASSET"),
  account(VAT_CLEAR_ID, "2310", "VAT Clearing", "LIABILITY"),
  account(YE_ID, "3900", "Year-End Clearing", "EQUITY"),
];

const CATEGORY = {
  id: CATEGORY_ID,
  code: "BEA",
  name: "Bearings",
  description: "Rolling and plain bearings",
  is_active: true,
  version: 2,
  created_by: "MSBUK1",
  updated_by: "MSBUK1",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
};

const PRODUCT = {
  id: PRODUCT_ID,
  sku: "FG-001-01",
  description: "Industrial Bearing 6204",
  category_id: CATEGORY_ID,
  category_code: "BEA",
  category_name: "Bearings",
  type_id: TYPE_ID,
  type_code: "FIN",
  type_name: "Finished",
  uom_id: UOM_ID,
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
  version: 3,
  created_by: "MSBUK1",
  updated_by: "MSBUK1",
  created_at: "2026-01-02T09:00:00Z",
  updated_at: "2026-01-03T14:22:00Z",
};

const RULE = {
  id: RULE_ID,
  transaction_type: "GENERIC",
  role: "INVENTORY",
  warehouse_id: null,
  product_category_id: null,
  product_id: PRODUCT_ID,
  supplier_id: null,
  customer_id: null,
  customer_group_id: null,
  country: null,
  account_id: INV_ID,
  account_code: "1300",
  account_name: "Inventory",
  priority: 0,
  valid_from: null,
  valid_to: null,
  notes: null,
  is_active: true,
  version: 1,
  created_by: "MSBUK1",
  updated_by: "MSBUK1",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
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

async function mockAccounts(page: Page) {
  await page.route("**/api/v1/accounts**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/accounts") {
      return json(route, JSON.parse(pagePayload(ACCOUNTS)));
    }
    return route.fallback();
  });
}

async function mockWarehouses(page: Page) {
  await page.route("**/api/v1/warehouses**", async (route) => {
    if (route.request().method() === "GET") {
      return json(
        route,
        JSON.parse(
          pagePayload([
            {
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
            },
          ]),
        ),
      );
    }
    return route.fallback();
  });
}

async function mockCategories(page: Page) {
  await page.route("**/api/v1/product-categories**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      request.method() === "GET" &&
      url.pathname === "/api/v1/product-categories"
    ) {
      return json(route, JSON.parse(pagePayload([CATEGORY])));
    }
    if (
      request.method() === "GET" &&
      /^\/api\/v1\/product-categories\/[^/]+$/.test(url.pathname)
    ) {
      return json(route, CATEGORY, 200, `"${CATEGORY.version}"`);
    }
    return route.fallback();
  });
}

async function mockProductsList(page: Page) {
  await page.route("**/api/v1/products**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/products") {
      return json(route, JSON.parse(pagePayload([PRODUCT])));
    }
    return route.fallback();
  });
}

async function mockPartners(page: Page) {
  const supplier = {
    id: SUPPLIER_ID,
    code: "SUP-001",
    name: "Acme Supplies",
    is_active: true,
  };
  const customer = {
    id: CUSTOMER_ID,
    code: "CUS-001",
    name: "Contoso",
    is_active: true,
  };
  const group = {
    id: GROUP_ID,
    code: "WHL",
    name: "Wholesale",
    is_active: true,
  };
  await page.route("**/api/v1/suppliers**", async (route) => {
    if (route.request().method() === "GET") {
      return json(route, JSON.parse(pagePayload([supplier])));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/customers**", async (route) => {
    if (route.request().method() === "GET") {
      return json(route, JSON.parse(pagePayload([customer])));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/customer-groups**", async (route) => {
    if (route.request().method() === "GET") {
      return json(route, JSON.parse(pagePayload([group])));
    }
    return route.fallback();
  });
}

async function mockDimensionLists(page: Page) {
  await mockWarehouses(page);
  await mockCategories(page);
  await mockProductsList(page);
  await mockPartners(page);
}

async function mockProductForm(page: Page) {
  await page.route("**/api/v1/products**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      request.method() === "GET" &&
      /^\/api\/v1\/products\/[^/]+\/(barcodes|suppliers)$/.test(url.pathname)
    ) {
      return json(route, JSON.parse(pagePayload([])));
    }
    if (request.method() === "GET" && url.pathname === "/api/v1/products") {
      return json(route, JSON.parse(pagePayload([PRODUCT])));
    }
    if (
      request.method() === "GET" &&
      /^\/api\/v1\/products\/[^/]+$/.test(url.pathname)
    ) {
      return json(route, PRODUCT, 200, `"${PRODUCT.version}"`);
    }
    return route.fallback();
  });
  await mockCategories(page);
  await page.route("**/api/v1/product-types**", async (route) => {
    if (route.request().method() === "GET") {
      return json(
        route,
        JSON.parse(
          pagePayload([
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
          ]),
        ),
      );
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
              id: UOM_ID,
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
          ]),
        ),
      );
    }
    return route.fallback();
  });
  await page.route("**/api/v1/product-warehouses**", async (route) => {
    if (route.request().method() === "GET") {
      return json(route, JSON.parse(pagePayload([])));
    }
    return route.fallback();
  });
  await mockWarehouses(page);
  await mockPartners(page);
}

interface DeterminationMockState {
  changed: boolean;
  createBody: Record<string, unknown> | null;
  createStatus: number;
  simulateBody: Record<string, unknown> | null;
  rules?: Record<string, unknown>[];
}

const AMBIGUITY_MESSAGE =
  "This rule would create an ambiguous account determination for the same transaction type, role and scope.";

async function mockDetermination(
  page: Page,
  state: DeterminationMockState,
) {
  await page.route("**/api/v1/account-determination/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      request.method() === "GET" &&
      url.pathname === "/api/v1/account-determination/effective"
    ) {
      const role = url.searchParams.get("role") ?? "";
      const base = {
        role,
        transaction_type: url.searchParams.get("transaction_type") ?? "GENERIC",
        trace: [],
      };
      if (role === "INVENTORY") {
        return json(
          route,
          state.changed
            ? {
                ...base,
                account_id: INV_SPARES_ID,
                code: "1310",
                name: "Inventory Spares",
                source: "RULE_PRODUCT",
                rule_id: RULE_ID,
              }
            : {
                ...base,
                account_id: INV_ID,
                code: "1300",
                name: "Inventory",
                source: "RULE_CATEGORY",
                rule_id: RULE_ID,
              },
        );
      }
      if (role === "COGS") {
        return json(route, {
          ...base,
          account_id: COGS_ID,
          code: "5100",
          name: "Cost of Sales",
          source: "COMPANY_DEFAULT",
          rule_id: COMPANY_RULE_ID,
        });
      }
      if (role === "PURCHASE_PRICE_VARIANCE") {
        return json(route, {
          ...base,
          account_id: PPV_ID,
          code: "5150",
          name: "Purchase Price Variance",
          source: "COMPANY_DEFAULT",
          rule_id: COMPANY_RULE_ID,
        });
      }
      return json(route, {
        ...base,
        account_id: null,
        code: null,
        name: null,
        source: "UNRESOLVED",
        rule_id: null,
      });
    }
    if (
      request.method() === "GET" &&
      url.pathname === "/api/v1/account-determination/rules"
    ) {
      return json(route, JSON.parse(pagePayload(state.rules ?? [RULE])));
    }
    if (
      request.method() === "POST" &&
      url.pathname === "/api/v1/account-determination/rules"
    ) {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.createBody = body;
      if (state.createStatus === 422) {
        return json(
          route,
          {
            error: {
              code: "unprocessable_entity",
              message: AMBIGUITY_MESSAGE,
              details: { field: "account_id" },
              request_id: "test-422",
            },
          },
          422,
        );
      }
      state.changed = true;
      const accountRow = ACCOUNTS.find((row) => row.id === body.account_id);
      return json(
        route,
        {
          ...RULE,
          transaction_type: body.transaction_type,
          role: body.role,
          product_id: body.product_id ?? null,
          product_category_id: body.product_category_id ?? null,
          warehouse_id: body.warehouse_id ?? null,
          supplier_id: body.supplier_id ?? null,
          customer_id: body.customer_id ?? null,
          account_id: body.account_id,
          account_code: accountRow?.code ?? "1300",
          account_name: accountRow?.name ?? "Inventory",
          priority: body.priority ?? 0,
        },
        201,
        '"1"',
      );
    }
    if (
      request.method() === "POST" &&
      url.pathname === "/api/v1/account-determination/simulate"
    ) {
      state.simulateBody = request.postDataJSON() as Record<
        string,
        unknown
      >;
      return json(route, {
        account_id: INV_ID,
        code: "1300",
        name: "Inventory",
        source: "RULE_CATEGORY",
        rule_id: RULE_ID,
        role: "INVENTORY",
        transaction_type: "GENERIC",
        trace: [
          {
            rule_id: RULE_ID,
            outcome: "SELECTED",
            source: "RULE_CATEGORY",
            account_id: INV_ID,
            specificity: 40,
            priority: 0,
            transaction_type: "GENERIC",
          },
          {
            rule_id: COMPANY_RULE_ID,
            outcome: "SUPERSEDED",
            source: "COMPANY_DEFAULT",
            account_id: INV_SPARES_ID,
            specificity: 0,
            priority: 0,
            transaction_type: "GENERIC",
          },
        ],
      });
    }
    return route.fallback();
  });
}

interface SettingsMockState {
  patchBody: Record<string, unknown> | null;
}

const SETTINGS = {
  fiscal_year_start_month: 4,
  ap_cutoff_days: 5,
  grni_account_id: null,
  vat_clearing_account_id: null,
  year_end_clearing_account_id: null,
  payment_run_sun: null,
  originating_sort_code: null,
  originating_account_number: null,
};

async function mockSettings(page: Page, state: SettingsMockState) {
  await page.route("**/api/v1/fiscal-years**", async (route) => {
    if (route.request().method() === "GET") {
      return json(route, []);
    }
    return route.fallback();
  });
  await page.route("**/api/v1/accounting-settings**", async (route) => {
    const request = route.request();
    if (request.method() === "GET") {
      return json(route, SETTINGS);
    }
    if (request.method() === "PATCH") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.patchBody = body;
      return json(route, { ...SETTINGS, ...body });
    }
    return route.fallback();
  });
}

test("posting accounts panel shows inherited source and CHANGE writes a product rule", async ({
  page,
}) => {
  const state: DeterminationMockState = {
    changed: false,
    createBody: null,
    createStatus: 201,
    simulateBody: null,
  };
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccounts(page);
  await mockProductForm(page);
  await mockDetermination(page, state);

  await page.goto(`/inventory/products/${PRODUCT_ID}`);

  const panel = page.getByTestId("posting-accounts-panel");
  await expect(panel).toBeVisible();
  const inventoryRow = panel
    .locator("tr")
    .filter({ hasText: "INVENTORY" })
    .first();
  await expect(inventoryRow).toContainText("1300 — Inventory");
  await expect(inventoryRow).toContainText("INHERITED FROM CATEGORY");
  await expect(panel.getByText("NOT SET").first()).toBeVisible();

  await inventoryRow.getByRole("button", { name: "[ CHANGE ]" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "SELECT INVENTORY ACCOUNT" }),
  ).toBeVisible();

  // Header accounts are never eligible for a posting role.
  await dialog.getByPlaceholder("SEARCH CODE OR NAME").fill("1000");
  await expect(dialog.getByText("NO ELIGIBLE ACCOUNTS")).toBeVisible();

  await dialog.getByPlaceholder("SEARCH CODE OR NAME").fill("1310");
  await dialog.getByRole("row").filter({ hasText: "Inventory Spares" }).click();

  await expect.poll(() => state.createBody).not.toBeNull();
  expect(state.createBody).toMatchObject({
    transaction_type: "GENERIC",
    role: "INVENTORY",
    product_id: PRODUCT_ID,
    account_id: INV_SPARES_ID,
  });

  await expect(inventoryRow).toContainText("1310 — Inventory Spares");
  await expect(inventoryRow).toContainText("SET HERE");
});

test("determination rules list renders and the form shows the ambiguity error verbatim", async ({
  page,
}) => {
  const state: DeterminationMockState = {
    changed: false,
    createBody: null,
    createStatus: 422,
    simulateBody: null,
  };
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccounts(page);
  await mockDimensionLists(page);
  await mockDetermination(page, state);

  await page.goto("/finance/determination");

  await expect(
    page.getByRole("heading", { name: "ACCOUNT DETERMINATION", exact: true }),
  ).toBeVisible();
  const table = page.locator(".data-table");
  await expect(table.getByText("INVENTORY", { exact: true })).toBeVisible();
  await expect(table.getByText("1300 — Inventory")).toBeVisible();
  await expect(table.getByText(/FG-001-01/)).toBeVisible();

  await page.getByRole("link", { name: "[ NEW RULE ]" }).click();
  await expect(
    page.getByRole("heading", { name: "NEW DETERMINATION RULE" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Browse account" }).click();
  const accountDialog = page.getByRole("dialog");
  await expect(
    accountDialog.getByRole("heading", { name: "SELECT ACCOUNT" }),
  ).toBeVisible();
  await accountDialog.getByPlaceholder("SEARCH CODE OR NAME").fill("1300");
  await accountDialog
    .getByRole("row")
    .filter({ hasText: "Inventory" })
    .click();
  await expect(
    page.getByTestId("determination-account-display"),
  ).toHaveValue("1300 · Inventory");

  await page.getByRole("button", { name: "Browse products" }).click();
  const productDialog = page.getByRole("dialog");
  await expect(
    productDialog.getByRole("heading", { name: "SELECT PRODUCT" }),
  ).toBeVisible();
  await productDialog
    .getByPlaceholder("SEARCH SKU OR DESCRIPTION")
    .fill("FG-001-01");
  await productDialog
    .getByRole("row")
    .filter({ hasText: "FG-001-01" })
    .click();
  await expect(page.getByTestId("determination-product-display")).toHaveValue(
    "FG-001-01 · Industrial Bearing 6204",
  );

  await page.getByRole("button", { name: "[ SAVE ]" }).click();

  await expect
    .poll(() => state.createBody)
    .not.toBeNull();
  expect(state.createBody).toMatchObject({
    transaction_type: "GENERIC",
    role: "INVENTORY",
    product_id: PRODUCT_ID,
    account_id: INV_ID,
  });
  await expect(
    page.getByTestId("determination-form-error"),
  ).toContainText(AMBIGUITY_MESSAGE);
});

test("determination rules list shows no raw UUID when a scope master is unresolved", async ({
  page,
}) => {
  const state: DeterminationMockState = {
    changed: false,
    createBody: null,
    createStatus: 201,
    simulateBody: null,
    rules: [
      {
        ...RULE,
        id: "00000000-0000-0000-0000-000000002199",
        product_id: UNRESOLVED_PRODUCT_ID,
      },
    ],
  };
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccounts(page);
  await mockDimensionLists(page);
  await mockDetermination(page, state);

  await page.goto("/finance/determination");

  const table = page.locator(".data-table");
  const row = table.locator("tbody tr").first();
  await expect(row).toContainText("PRODUCT UNKNOWN");
  await expect(row).not.toContainText(UNRESOLVED_PRODUCT_ID);
  await expect(row).not.toContainText("00000000-0000-0000-0000");
});

test("simulate posting shows the resolved account and the rule trace", async ({
  page,
}) => {
  const state: DeterminationMockState = {
    changed: false,
    createBody: null,
    createStatus: 201,
    simulateBody: null,
  };
  await mockSession(page, FULL_PERMISSIONS);
  await mockDimensionLists(page);
  await mockDetermination(page, state);

  await page.goto("/finance/simulate");

  await expect(
    page.getByRole("heading", { name: "SIMULATE POSTING" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Browse products" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "SELECT PRODUCT" }),
  ).toBeVisible();
  await dialog
    .getByPlaceholder("SEARCH SKU OR DESCRIPTION")
    .fill("FG-001-01");
  await dialog.getByRole("row").filter({ hasText: "FG-001-01" }).click();
  await expect(page.getByTestId("simulate-product-display")).toHaveValue(
    "FG-001-01 · Industrial Bearing 6204",
  );

  await page.getByRole("button", { name: "[ SIMULATE ]" }).click();

  await expect.poll(() => state.simulateBody).not.toBeNull();
  expect(state.simulateBody).toMatchObject({
    role: "INVENTORY",
    transaction_type: "GENERIC",
    product_id: PRODUCT_ID,
  });

  const result = page.getByTestId("simulate-result");
  await expect(result.getByTestId("simulate-account")).toContainText(
    "1300 — Inventory",
  );
  await expect(result).toContainText("INHERITED FROM CATEGORY");
  await expect(result).toContainText("SELECTED");
  await expect(result).toContainText("SUPERSEDED");

  const cancelLink = page.getByRole("link", { name: "[ CANCEL ]" });
  await expect(cancelLink).toBeVisible();
  await cancelLink.click();

  await expect(page).toHaveURL(/\/finance\/determination$/);
  await expect(
    page.getByRole("heading", { name: "ACCOUNT DETERMINATION", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".data-table").getByText("1300 — Inventory")).toBeVisible();
});

test("company settings GRNI picker and payment-run fields save together", async ({
  page,
}) => {
  const state: SettingsMockState = { patchBody: null };
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccounts(page);
  await mockSettings(page, state);

  await page.goto("/system/settings");

  await expect(page.locator("#settings-grni-account")).toBeVisible();
  await page.getByRole("button", { name: "Browse GRNI account" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "SELECT ACCOUNT" }),
  ).toBeVisible();
  await dialog.getByPlaceholder("SEARCH CODE OR NAME").fill("2150");
  await dialog
    .getByRole("row")
    .filter({ hasText: "Goods Received Not Invoiced" })
    .click();
  await expect(page.locator("#settings-grni-account")).toHaveValue(
    "2150 · Goods Received Not Invoiced",
  );

  await page.locator("#settings-payment-run-sun").fill("SUN12345");
  await page.locator("#settings-originating-sort-code").fill("123456");

  await page.getByRole("button", { name: "[ SAVE SETTINGS ]" }).click();

  await expect.poll(() => state.patchBody).not.toBeNull();
  expect(state.patchBody).toMatchObject({
    fiscal_year_start_month: 4,
    ap_cutoff_days: 5,
    grni_account_id: GRNI_ID,
    vat_clearing_account_id: null,
    year_end_clearing_account_id: null,
    payment_run_sun: "SUN12345",
    originating_sort_code: "123456",
    originating_account_number: null,
  });
  await expect(page.getByText("ACCOUNTING SETTINGS SAVED.")).toBeVisible();
});
