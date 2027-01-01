import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const ACCOUNT_CASH_ID = "00000000-0000-0000-0000-000000001002";
const ACCOUNT_COGS_ID = "00000000-0000-0000-0000-000000001005";
const CUSTOMER_ID = "00000000-0000-0000-0000-000000000801";
const TERM_30_ID = "00000000-0000-0000-0000-000000000901";
const GROUP_TRADE_ID = "00000000-0000-0000-0000-000000000a01";
const CATEGORY_BEARINGS_CODE = "BEA";

const DEPT_DIM_ID = "00000000-0000-0000-0000-000000004001";
const PROJECT_DIM_ID = "00000000-0000-0000-0000-000000004002";
const OPS_VALUE_ID = "00000000-0000-0000-0000-000000004011";
const SALES_VALUE_ID = "00000000-0000-0000-0000-000000004012";
const ALPHA_VALUE_ID = "00000000-0000-0000-0000-000000004021";
const NEW_DIM_ID = "00000000-0000-0000-0000-000000004099";
const NEW_VALUE_ID = "00000000-0000-0000-0000-000000004098";
const NEW_JOURNAL_ID = "00000000-0000-0000-0000-000000002099";
const TEMPLATE_DIM_TEST_ID = "00000000-0000-0000-0000-000000004301";

const FULL_PERMISSIONS = [
  "dashboard:view",
  "accounting:account:view",
  "accounting:account:edit",
  "accounting:journal:view",
  "accounting:journal:create",
  "accounting:journal:post",
  "accounting:journal:reverse",
  "accounting:dimension:view",
  "accounting:dimension:edit",
  "accounting:dimension:value:view",
  "accounting:dimension:value:edit",
  "accounting:dimension:override",
  "partners:customer:view",
  "partners:customer:edit",
  "partners:payment-term:view",
  "partners:customer-group:view",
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

const ACCOUNTS = [
  {
    id: ACCOUNT_CASH_ID,
    code: "1100",
    name: "Cash at Bank",
    account_type: "ASSET",
    parent_id: null,
    is_header: false,
    is_control: false,
    is_system: true,
    is_active: true,
    description: null,
  },
  {
    id: ACCOUNT_COGS_ID,
    code: "5100",
    name: "Cost of Sales",
    account_type: "EXPENSE",
    parent_id: null,
    is_header: false,
    is_control: false,
    is_system: true,
    is_active: true,
    description: null,
  },
];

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
  customer_group_id: GROUP_TRADE_ID,
  credit_hold: false,
  email: "orders@northwind.example",
  phone: "01999 000111",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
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

interface DimensionRecord {
  id: string;
  code: string;
  name: string;
  required_for: string;
  default_value_id: string | null;
  is_active: boolean;
}

interface DimensionValueRecord {
  id: string;
  dimension_id: string;
  code: string;
  name: string;
  is_active: boolean;
}

interface DimensionMockState {
  dimensions: DimensionRecord[];
  values: DimensionValueRecord[];
  defaults: { dimension_id: string; value_id: string | null }[];
  createBody: Record<string, unknown> | null;
  patchBody: Record<string, unknown> | null;
  valueCreateBody: Record<string, unknown> | null;
  valuePatchBody: Record<string, unknown> | null;
  deactivateValueId: string | null;
  defaultsPutBody: Record<string, unknown> | null;
}

function seedDimensionState(): DimensionMockState {
  return {
    dimensions: [
      {
        id: DEPT_DIM_ID,
        code: "DEPT",
        name: "Department",
        required_for: "PL_ONLY",
        default_value_id: OPS_VALUE_ID,
        is_active: true,
      },
      {
        id: PROJECT_DIM_ID,
        code: "PROJECT",
        name: "Project",
        required_for: "NONE",
        default_value_id: null,
        is_active: true,
      },
    ],
    values: [
      {
        id: OPS_VALUE_ID,
        dimension_id: DEPT_DIM_ID,
        code: "OPS",
        name: "Operations",
        is_active: true,
      },
      {
        id: SALES_VALUE_ID,
        dimension_id: DEPT_DIM_ID,
        code: "SALES",
        name: "Sales",
        is_active: true,
      },
      {
        id: ALPHA_VALUE_ID,
        dimension_id: PROJECT_DIM_ID,
        code: "ALPHA",
        name: "Alpha",
        is_active: true,
      },
    ],
    defaults: [],
    createBody: null,
    patchBody: null,
    valueCreateBody: null,
    valuePatchBody: null,
    deactivateValueId: null,
    defaultsPutBody: null,
  };
}

async function mockDimensions(page: Page, state: DimensionMockState) {
  await page.route("**/api/v1/dimensions**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    // The defaults endpoints live under dimension-defaults; let their own
    // handler (registered separately) answer those.
    if (url.pathname.startsWith("/api/v1/dimension-defaults")) {
      return route.fallback();
    }
    if (
      request.method() === "POST" &&
      url.pathname === "/api/v1/dimensions/resolve"
    ) {
      return json(route, {
        value_id: OPS_VALUE_ID,
        value_code: "OPS",
        source: "LINE",
      });
    }
    if (request.method() === "GET" && url.pathname === "/api/v1/dimensions") {
      return json(route, JSON.parse(pagePayload(state.dimensions)));
    }
    if (request.method() === "POST" && url.pathname === "/api/v1/dimensions") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.createBody = body;
      const created: DimensionRecord = {
        id: NEW_DIM_ID,
        code: String(body.code ?? ""),
        name: String(body.name ?? ""),
        required_for: String(body.required_for ?? "NONE"),
        default_value_id:
          typeof body.default_value_id === "string"
            ? body.default_value_id
            : null,
        is_active: body.is_active !== false,
      };
      state.dimensions.push(created);
      return json(route, created, 201, '"1"');
    }
    const valueDeactivate = url.pathname.match(
      /^\/api\/v1\/dimensions\/([^/]+)\/values\/([^/]+)\/deactivate$/,
    );
    if (request.method() === "POST" && valueDeactivate) {
      const valueId = valueDeactivate[2] ?? "";
      state.deactivateValueId = valueId;
      const record = state.values.find((row) => row.id === valueId);
      if (record) {
        record.is_active = false;
      }
      return json(route, record ?? {});
    }
    const valueMatch = url.pathname.match(
      /^\/api\/v1\/dimensions\/([^/]+)\/values\/([^/]+)$/,
    );
    if (request.method() === "PATCH" && valueMatch) {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.valuePatchBody = body;
      const record = state.values.find((row) => row.id === valueMatch[2]);
      if (record) {
        if (typeof body.name === "string") {
          record.name = body.name;
        }
        if (typeof body.is_active === "boolean") {
          record.is_active = body.is_active;
        }
      }
      return json(route, record ?? {});
    }
    const valuesMatch = url.pathname.match(
      /^\/api\/v1\/dimensions\/([^/]+)\/values$/,
    );
    if (valuesMatch) {
      const dimensionId = valuesMatch[1] ?? "";
      if (request.method() === "GET") {
        const rows = state.values.filter(
          (row) => row.dimension_id === dimensionId,
        );
        return json(route, JSON.parse(pagePayload(rows)));
      }
      if (request.method() === "POST") {
        const body = request.postDataJSON() as Record<string, unknown>;
        state.valueCreateBody = body;
        const created: DimensionValueRecord = {
          id: NEW_VALUE_ID,
          dimension_id: dimensionId,
          code: String(body.code ?? ""),
          name: String(body.name ?? ""),
          is_active: body.is_active !== false,
        };
        state.values.push(created);
        return json(route, created, 201);
      }
    }
    const dimensionMatch = url.pathname.match(/^\/api\/v1\/dimensions\/([^/]+)$/);
    if (dimensionMatch) {
      const id = dimensionMatch[1] ?? "";
      const record = state.dimensions.find((row) => row.id === id);
      if (request.method() === "GET") {
        return json(route, record ?? state.dimensions[0], 200, '"1"');
      }
      if (request.method() === "PATCH") {
        const body = request.postDataJSON() as Record<string, unknown>;
        state.patchBody = body;
        if (record) {
          if (typeof body.name === "string") record.name = body.name;
          if (typeof body.required_for === "string") {
            record.required_for = body.required_for;
          }
          if ("default_value_id" in body) {
            record.default_value_id =
              typeof body.default_value_id === "string"
                ? body.default_value_id
                : null;
          }
          if (typeof body.is_active === "boolean") {
            record.is_active = body.is_active;
          }
        }
        return json(route, record ?? {}, 200, '"2"');
      }
    }
    const deactivateMatch = url.pathname.match(
      /^\/api\/v1\/dimensions\/([^/]+)\/deactivate$/,
    );
    if (request.method() === "POST" && deactivateMatch) {
      const record = state.dimensions.find(
        (row) => row.id === deactivateMatch[1],
      );
      if (record) {
        record.is_active = false;
      }
      return json(route, record ?? {});
    }
    return route.fallback();
  });
}

async function mockDimensionDefaults(page: Page, state: DimensionMockState) {
  await page.route("**/api/v1/dimension-defaults**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET") {
      return json(route, {
        owner_type: url.searchParams.get("owner_type") ?? "",
        owner_id: url.searchParams.get("owner_id") ?? "",
        defaults: state.defaults,
      });
    }
    if (request.method() === "PUT") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.defaultsPutBody = body;
      const defaults = (body.defaults ?? []) as {
        dimension_id: string;
        value_id: string | null;
      }[];
      state.defaults = defaults.filter((row) => row.value_id !== null);
      return json(route, body);
    }
    return route.fallback();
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

interface JournalMockState {
  postBody: Record<string, unknown> | null;
}

function dimensionedJournal() {
  return {
    id: NEW_JOURNAL_ID,
    journal_number: "JE-2026-099",
    document_date: "2026-04-01",
    accounting_date: "2026-04-01",
    description: "Dimension test journal",
    status: "POSTED",
    is_closing: false,
    closing_fiscal_year_id: null,
    reverses_id: null,
    reversed_by_id: null,
    total_debit: "100.00",
    total_credit: "100.00",
    source_type: null,
    source_id: null,
    created_at: "2026-04-01T09:00:00Z",
    lines: [
      {
        id: "00000000-0000-0000-0000-000000002101",
        line_number: 1,
        account_id: ACCOUNT_CASH_ID,
        account_code: "1100",
        account_name: "Cash at Bank",
        debit: "100.00",
        credit: "0.00",
        description: "Receipt",
        dimensions: [],
      },
      {
        id: "00000000-0000-0000-0000-000000002102",
        line_number: 2,
        account_id: ACCOUNT_COGS_ID,
        account_code: "5100",
        account_name: "Cost of Sales",
        debit: "0.00",
        credit: "100.00",
        description: "Cost",
        dimensions: [
          {
            dimension_id: DEPT_DIM_ID,
            dimension_code: "DEPT",
            value_id: OPS_VALUE_ID,
            value_code: "OPS",
            source: "LINE",
          },
        ],
      },
    ],
  };
}

async function mockJournals(page: Page, state: JournalMockState) {
  await page.route("**/api/v1/journals**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith("/scheduled-reversal")) {
      return json(
        route,
        {
          error: {
            code: "not_found",
            message: "No scheduled reversal for this journal.",
            details: null,
            request_id: "test-404",
          },
        },
        404,
      );
    }
    if (request.method() === "POST" && url.pathname === "/api/v1/journals") {
      state.postBody = request.postDataJSON() as Record<string, unknown>;
      return json(route, dimensionedJournal(), 201);
    }
    if (
      request.method() === "GET" &&
      url.pathname === `/api/v1/journals/${NEW_JOURNAL_ID}`
    ) {
      return json(route, dimensionedJournal());
    }
    return route.fallback();
  });
}

async function mockCustomerForm(page: Page) {
  await page.route("**/api/v1/customers**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/customers") {
      return json(route, JSON.parse(pagePayload([CUSTOMER])));
    }
    if (
      request.method() === "GET" &&
      /^\/api\/v1\/customers\/[^/]+$/.test(url.pathname)
    ) {
      return json(route, CUSTOMER, 200, '"1"');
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
              code: "30D",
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
  await page.route("**/api/v1/customer-groups**", async (route) => {
    if (route.request().method() === "GET") {
      return json(
        route,
        JSON.parse(
          pagePayload([
            {
              id: GROUP_TRADE_ID,
              code: "TRADE",
              name: "Trade",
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
}

const CATEGORY_BEARINGS = {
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

const GROUP_TRADE = {
  id: GROUP_TRADE_ID,
  code: "TRADE",
  name: "Trade",
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

// The dimension-defaults panel on these two forms is gated by the host
// form's own edit permission (catalog:product:edit /
// partners:customer-group:edit), mirroring the customer/product mounts.
const PANEL_PERMISSIONS = [
  ...FULL_PERMISSIONS,
  "catalog:product:view",
  "catalog:product:edit",
  "partners:customer-group:edit",
];

async function mockProductCategoryForm(page: Page) {
  await page.route("**/api/v1/product-categories**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      request.method() === "GET" &&
      url.pathname === `/api/v1/product-categories/${CATEGORY_BEARINGS_CODE}`
    ) {
      return json(route, CATEGORY_BEARINGS, 200, '"2"');
    }
    return route.fallback();
  });
}

async function mockCustomerGroupForm(page: Page) {
  await page.route("**/api/v1/customer-groups**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      request.method() === "GET" &&
      url.pathname === `/api/v1/customer-groups/${GROUP_TRADE_ID}`
    ) {
      return json(route, GROUP_TRADE, 200, '"1"');
    }
    return route.fallback();
  });
}

async function selectLineAccount(
  page: Page,
  lineNumber: number,
  code: string,
  name: string,
) {
  await page
    .getByRole("button", { name: `Browse account for line ${lineNumber}` })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Select account" }),
  ).toBeVisible();
  await dialog.getByPlaceholder("Search code or name").fill(code);
  await dialog.getByRole("row").filter({ hasText: name }).click();
  await expect(page.locator(`#journal-line-${lineNumber - 1}-account`)).toHaveValue(
    `${code} · ${name}`,
  );
}

async function selectEditorLineAccount(
  page: Page,
  idPrefix: string,
  lineNumber: number,
  code: string,
  name: string,
) {
  await page
    .getByRole("button", { name: `Browse account for line ${lineNumber}` })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Select account" }),
  ).toBeVisible();
  await dialog.getByPlaceholder("Search code or name").fill(code);
  await dialog.getByRole("row").filter({ hasText: name }).click();
  await expect(
    page.locator(`#${idPrefix}-${lineNumber - 1}-account`),
  ).toHaveValue(`${code} · ${name}`);
}

interface DimTemplateLineInput {
  account_id: string;
  debit: string;
  credit: string;
  description?: string | null;
  dimensions?: { dimension_id: string; value_id: string }[];
}

interface DimTemplateMockState {
  postBody: Record<string, unknown> | null;
}

function toDimTemplateLines(
  lines: DimTemplateLineInput[],
  dimState: DimensionMockState,
) {
  const accountById = (id: string) =>
    ACCOUNTS.find((row) => row.id === id) ?? ACCOUNTS[0];
  return lines.map((line, index) => ({
    id: `00000000-0000-0000-0000-000000004901${index}`,
    line_number: index + 1,
    account_id: line.account_id,
    account_code: accountById(line.account_id).code,
    account_name: accountById(line.account_id).name,
    description: line.description ?? null,
    debit: line.debit,
    credit: line.credit,
    dimensions: (line.dimensions ?? []).map((entry) => ({
      dimension_id: entry.dimension_id,
      dimension_code:
        dimState.dimensions.find((row) => row.id === entry.dimension_id)
          ?.code ?? entry.dimension_id,
      value_id: entry.value_id,
      value_code:
        dimState.values.find((row) => row.id === entry.value_id)?.code ??
        entry.value_id,
    })),
  }));
}

async function mockDimTemplates(
  page: Page,
  dimState: DimensionMockState,
  state: DimTemplateMockState,
) {
  let record: Record<string, unknown> | null = null;
  await page.route("**/api/v1/journal-templates**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      request.method() === "GET" &&
      url.pathname === "/api/v1/journal-templates"
    ) {
      return json(route, JSON.parse(pagePayload(record ? [record] : [])));
    }
    if (
      request.method() === "POST" &&
      url.pathname === "/api/v1/journal-templates"
    ) {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.postBody = body;
      record = {
        id: TEMPLATE_DIM_TEST_ID,
        name: body.name,
        description: body.description ?? null,
        is_active: true,
        lines: toDimTemplateLines(
          (body.lines ?? []) as DimTemplateLineInput[],
          dimState,
        ),
      };
      return json(route, record, 201);
    }
    const match = url.pathname.match(
      /^\/api\/v1\/journal-templates\/([^/]+)$/,
    );
    if (match && record) {
      if (request.method() === "GET") {
        return json(route, record);
      }
      if (request.method() === "PATCH") {
        const body = request.postDataJSON() as Record<string, unknown>;
        record = {
          ...record,
          ...body,
          lines: body.lines
            ? toDimTemplateLines(body.lines as DimTemplateLineInput[], dimState)
            : record.lines,
        };
        return json(route, record);
      }
    }
    return route.fallback();
  });
}

test("dimensions list renders registry with required-for and default value", async ({
  page,
}) => {
  const state = seedDimensionState();
  await mockSession(page, FULL_PERMISSIONS);
  await mockDimensions(page, state);

  await page.goto("/finance/dimensions");

  await expect(
    page.getByRole("heading", { name: "Dimensions", exact: true }),
  ).toBeVisible();
  const table = page.locator(".data-table");
  await expect(table.getByText("DEPT", { exact: true })).toBeVisible();
  await expect(table.getByText("Department")).toBeVisible();
  await expect(table.getByText("Revenue and expense lines")).toBeVisible();
  await expect(table.getByText("OPS · Operations")).toBeVisible();
  await expect(table.getByText("Project", { exact: true })).toBeVisible();
  await expect(table.getByText("Not set")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "New dimension" }),
  ).toBeVisible();
});

test("create dimension posts required_for/default, then its default value is set on edit", async ({
  page,
}) => {
  const state = seedDimensionState();
  await mockSession(page, FULL_PERMISSIONS);
  await mockDimensions(page, state);

  await page.goto("/finance/dimensions");
  await page.getByRole("link", { name: "New dimension" }).click();
  await expect(
    page.getByRole("heading", { name: "New dimension" }),
  ).toBeVisible();

  await page.locator("#dimension-code").fill("REGION");
  await page.locator("#dimension-name").fill("Region");
  await page.locator("#dimension-required-for").selectOption("PL_ONLY");
  await page.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => state.createBody).not.toBeNull();
  expect(state.createBody).toMatchObject({
    code: "REGION",
    name: "Region",
    required_for: "PL_ONLY",
    default_value_id: null,
  });
  await expect(page).toHaveURL(
    new RegExp(`/finance/dimensions/${NEW_DIM_ID}$`),
  );
  await expect(
    page.getByRole("heading", { name: "Region" }),
  ).toBeVisible();

  // Add a value, pick it as the dimension default, and save: the PATCH
  // carries required_for and the default value id.
  await page.locator("#dimension-value-code").fill("EU");
  await page.locator("#dimension-value-name").fill("Europe");
  await page.getByRole("button", { name: "Add value" }).click();
  await expect.poll(() => state.valueCreateBody).not.toBeNull();
  expect(state.valueCreateBody).toMatchObject({
    code: "EU",
    name: "Europe",
  });
  await expect(
    page.locator(".data-table").getByText("EU", { exact: true }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Browse default values" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Select default value" }),
  ).toBeVisible();
  await dialog.getByRole("row").filter({ hasText: "Europe" }).click();
  await expect(page.locator("#dimension-default-value")).toHaveValue(
    "EU · Europe",
  );

  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => state.patchBody).not.toBeNull();
  expect(state.patchBody).toMatchObject({
    required_for: "PL_ONLY",
    default_value_id: NEW_VALUE_ID,
  });
  await expect(page).toHaveURL(/\/finance\/dimensions$/);
  await expect(page.locator(".data-table").getByText("EU · Europe")).toBeVisible();
});

test("dimension values add, edit with immutable code, and deactivate", async ({
  page,
}) => {
  const state = seedDimensionState();
  await mockSession(page, FULL_PERMISSIONS);
  await mockDimensions(page, state);

  await page.goto(`/finance/dimensions/${DEPT_DIM_ID}`);
  await expect(
    page.getByRole("heading", { name: "Dept" }),
  ).toBeVisible();
  const table = page.locator(".data-table");
  await expect(table.getByText("Operations")).toBeVisible();
  await expect(page.locator("#dimension-code")).toBeDisabled();

  await page.locator("#dimension-value-code").fill("MKT");
  await page.locator("#dimension-value-name").fill("Marketing");
  await page.getByRole("button", { name: "Add value" }).click();
  await expect.poll(() => state.valueCreateBody).not.toBeNull();
  expect(state.valueCreateBody).toMatchObject({
    code: "MKT",
    name: "Marketing",
  });
  await expect(table.getByText("Marketing")).toBeVisible();

  await page.getByTestId("dimension-value-edit-OPS").click();
  const codeInput = page.locator("#dimension-value-code");
  await expect(codeInput).toHaveValue("OPS");
  await expect(codeInput).toBeDisabled();
  await page.locator("#dimension-value-name").fill("Operations Updated");
  await page.getByRole("button", { name: "Save value" }).click();
  await expect.poll(() => state.valuePatchBody).not.toBeNull();
  expect(state.valuePatchBody).toMatchObject({
    name: "Operations Updated",
  });
  expect(state.valuePatchBody).not.toHaveProperty("code");
  await expect(table.getByText("Operations Updated")).toBeVisible();

  await page.getByTestId("dimension-value-deactivate-MKT").click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Deactivate dimension value" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Deactivate" }).click();
  await expect.poll(() => state.deactivateValueId).toBe(NEW_VALUE_ID);
  const marketingRow = table.locator("tr").filter({ hasText: "Marketing" });
  await expect(marketingRow).toContainText("Inactive");
});

test("dimension defaults panel on the customer form saves the PUT shape", async ({
  page,
}) => {
  const state = seedDimensionState();
  await mockSession(page, FULL_PERMISSIONS);
  await mockCustomerForm(page);
  await mockDimensions(page, state);
  await mockDimensionDefaults(page, state);

  await page.goto(`/master-data/customers/${CUSTOMER_ID}`);

  const panel = page.getByTestId("dimension-defaults-panel");
  await expect(panel).toBeVisible();
  await expect(
    panel.getByRole("heading", { name: "Default dimensions" }),
  ).toBeVisible();

  await panel
    .getByLabel("Default Department (DEPT)")
    .selectOption(OPS_VALUE_ID);
  await panel.getByRole("button", { name: "Save defaults" }).click();

  await expect.poll(() => state.defaultsPutBody).not.toBeNull();
  expect(state.defaultsPutBody).toMatchObject({
    owner_type: "customer",
    owner_id: CUSTOMER_ID,
  });
  const defaults = state.defaultsPutBody?.defaults as {
    dimension_id: string;
    value_id: string | null;
  }[];
  expect(defaults).toHaveLength(2);
  expect(defaults).toEqual(
    expect.arrayContaining([
      { dimension_id: DEPT_DIM_ID, value_id: OPS_VALUE_ID },
      { dimension_id: PROJECT_DIM_ID, value_id: null },
    ]),
  );
  await expect(page.getByTestId("dimension-defaults-saved")).toBeVisible();
});

test("PL_ONLY dimension on an expense line prompts but does not block POST", async ({
  page,
}) => {
  const state = seedDimensionState();
  const journalState: JournalMockState = { postBody: null };
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccounts(page);
  await mockDimensions(page, state);
  await mockJournals(page, journalState);

  await page.goto("/finance/journals/new");
  await expect(
    page.getByRole("heading", { name: "New journal" }),
  ).toBeVisible();

  await selectLineAccount(page, 1, "1100", "Cash at Bank");
  await selectLineAccount(page, 2, "5100", "Cost of Sales");
  await page.locator("#journal-line-0-debit").fill("100.00");
  await page.locator("#journal-line-1-credit").fill("100.00");

  // DIM-03: the applicable dimension is prompted with a non-blocking hint
  // (the server would fill the dimension default where configured), and
  // POST is already enabled before a value is chosen.
  const hints = page.getByTestId("journal-dimension-hints");
  await expect(hints).toContainText(
    "Line 2: DEPT (Department) applies here but is not set; the dimension default will be used where configured.",
  );
  await expect(hints).not.toContainText("Line 1:");
  await expect(
    page.getByRole("button", { name: "Post" }),
  ).toBeEnabled();

  // Issue 46: the line's dimensions live behind the summary button and open
  // in a modal — pick there, Confirm writes the choice back to the line.
  await page.getByTestId("journal-line-1-dimensions-button").click();
  const dimensionDialog = page.getByRole("dialog");
  await expect(
    dimensionDialog.getByRole("heading", { name: "Dimensions" }),
  ).toBeVisible();
  await dimensionDialog
    .getByLabel("Department (DEPT) for line 2")
    .selectOption(OPS_VALUE_ID);
  await dimensionDialog.getByRole("button", { name: "Confirm" }).click();
  await expect(dimensionDialog).toHaveCount(0);
  await expect(
    page.getByTestId("journal-line-1-dimension-chip-DEPT"),
  ).toContainText("DEPT=OPS");
  await expect(hints).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Post" }),
  ).toBeEnabled();

  await page.getByRole("button", { name: "Post" }).click();
  await expect.poll(() => journalState.postBody).not.toBeNull();
  const body = journalState.postBody as {
    lines: {
      account_id: string;
      dimensions?: { dimension_id: string; value_id: string }[];
    }[];
  };
  expect(body.lines[0]).not.toHaveProperty("dimensions");
  expect(body.lines[1]?.dimensions).toEqual([
    { dimension_id: DEPT_DIM_ID, value_id: OPS_VALUE_ID },
  ]);
  await expect(page).toHaveURL(
    new RegExp(`/finance/journals/${NEW_JOURNAL_ID}$`),
  );
});

test("journal detail shows the captured dimension and its source", async ({
  page,
}) => {
  const journalState: JournalMockState = { postBody: null };
  await mockSession(page, FULL_PERMISSIONS);
  await mockJournals(page, journalState);

  await page.goto(`/finance/journals/${NEW_JOURNAL_ID}`);

  await expect(
    page.getByRole("heading", { name: "JE-2026-099" }),
  ).toBeVisible();
  const chip = page.getByTestId("journal-line-dimension-DEPT");
  await expect(chip).toContainText("DEPT=OPS");
  await expect(chip).toContainText("Line");
});

test("journal line summarises its dimensions behind a button that opens the modal", async (
  { page },
  testInfo,
) => {
  const state = seedDimensionState();
  const journalState: JournalMockState = { postBody: null };
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccounts(page);
  await mockDimensions(page, state);
  await mockJournals(page, journalState);

  await page.goto("/finance/journals/new");
  await expect(
    page.getByRole("heading", { name: "New journal" }),
  ).toBeVisible();

  // Issue 46: the inline dimension selects are gone from the line — one
  // summary control per line, and every dimension (however many) lives in
  // the modal behind it.
  const summary = page.getByTestId("journal-line-0-dimensions-button");
  await expect(summary).toBeVisible();
  await expect(summary).toContainText("No dimensions set");
  await expect(
    page.getByTestId("journal-line-1-dimensions-button"),
  ).toContainText("No dimensions set");
  await expect(
    page.locator("select[id^='journal-line-0-dimension-']"),
  ).toHaveCount(0);

  await summary.click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Dimensions" }),
  ).toBeVisible();
  // No account picked yet: both dimensions are offered on the line.
  const deptSelect = dialog.locator("#journal-line-0-dimension-DEPT");
  const projectSelect = dialog.locator("#journal-line-0-dimension-PROJECT");
  await expect(deptSelect).toBeVisible();
  await expect(projectSelect).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Confirm" }),
  ).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeVisible();

  const viewport = page.viewportSize() ?? { width: 0, height: 0 };
  if (viewport.width <= 980) {
    // Modal layout is a desktop assertion; on narrow viewports the dialog
    // stacks. Both selects are checked visible above, so a regression that
    // drops them cannot hide behind a skip (mirrors the shell drawer test).
    test.skip(
      true,
      `Dimension modal layout is a desktop assertion; ${testInfo.project.name} runs at ${viewport.width}px.`,
    );
    return;
  }

  const deptBox = await deptSelect.boundingBox();
  const projectBox = await projectSelect.boundingBox();
  const dialogBox = await dialog.boundingBox();
  expect(deptBox, "DEPT select has a bounding box").not.toBeNull();
  expect(projectBox, "PROJECT select has a bounding box").not.toBeNull();
  expect(dialogBox, "the modal has a bounding box").not.toBeNull();
  const boxes = JSON.stringify({ deptBox, projectBox, dialogBox });
  // One row per dimension, stacked inside the dialog panel rather than
  // crammed into the line's table cell.
  expect(
    Math.abs(deptBox!.y - projectBox!.y),
    `dimension rows stack inside the modal: ${boxes}`,
  ).toBeGreaterThan(0);
  expect(
    deptBox!.y - dialogBox!.y,
    `first dimension row sits inside the modal: ${boxes}`,
  ).toBeGreaterThanOrEqual(0);
  expect(
    projectBox!.y + projectBox!.height - dialogBox!.y,
    `last dimension row sits inside the modal: ${boxes}`,
  ).toBeLessThanOrEqual(dialogBox!.height);
});

test("template line dimension saves in the payload, reopens selected, and shows on the recurring snapshot", async ({
  page,
}) => {
  const dimState = seedDimensionState();
  const templateState: DimTemplateMockState = { postBody: null };
  await mockSession(page, [
    ...FULL_PERMISSIONS,
    "accounting:template:view",
    "accounting:template:edit",
    "accounting:recurring:view",
    "accounting:recurring:edit",
  ]);
  await mockAccounts(page);
  await mockDimensions(page, dimState);
  await mockDimTemplates(page, dimState, templateState);

  await page.goto("/finance/templates/new");
  await expect(
    page.getByRole("heading", { name: "New template" }),
  ).toBeVisible();

  await page.locator("#template-name").fill("Dimension accrual");
  await selectEditorLineAccount(page, "template-line", 1, "1100", "Cash at Bank");
  await selectEditorLineAccount(
    page,
    "template-line",
    2,
    "5100",
    "Cost of Sales",
  );
  await page.locator("#template-line-0-debit").fill("100.00");
  await page.locator("#template-line-1-credit").fill("100.00");

  // DEPT is PL_ONLY and line 2 is an expense, but a missing required
  // dimension does not block saving a template (enforced at posting).
  await expect(page.locator(".journal-balanced")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Save" }),
  ).toBeEnabled();
  // Issue 46: dimensions open behind the line's summary button.
  const dimensionsButton = page.getByTestId(
    "template-line-1-dimensions-button",
  );
  await expect(dimensionsButton).toBeVisible();
  await expect(page.locator("#template-line-1-dimension-DEPT")).toHaveCount(0);
  await dimensionsButton.click();
  const deptSelect = page
    .getByRole("dialog")
    .locator("#template-line-1-dimension-DEPT");
  await expect(deptSelect).toBeVisible();

  await deptSelect.selectOption(OPS_VALUE_ID);
  await page.getByTestId("template-line-dimensions-confirm").click();
  await expect(
    page.getByTestId("template-line-1-dimension-chip-DEPT"),
  ).toContainText("DEPT=OPS");

  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => templateState.postBody).not.toBeNull();
  const body = templateState.postBody as {
    lines: {
      account_id: string;
      dimensions?: { dimension_id: string; value_id: string }[];
    }[];
  };
  expect(body.lines[0]).not.toHaveProperty("dimensions");
  expect(body.lines[1]?.dimensions).toEqual([
    { dimension_id: DEPT_DIM_ID, value_id: OPS_VALUE_ID },
  ]);
  await expect(page).toHaveURL(/\/finance\/templates$/);
  await expect(page.getByText("Dimension accrual")).toBeVisible();

  // Reopening the template shows the saved selection.
  await page.getByRole("link", { name: "Edit" }).first().click();
  await expect(
    page.getByTestId("template-line-1-dimension-chip-DEPT"),
  ).toContainText("DEPT=OPS");
  await page.getByTestId("template-line-1-dimensions-button").click();
  await expect(
    page.getByRole("dialog").locator("#template-line-1-dimension-DEPT"),
  ).toHaveValue(OPS_VALUE_ID);
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();

  // The recurring template-mode snapshot shows the dimension chip.
  await page.goto("/finance/recurring/new");
  await expect(
    page.getByRole("heading", { name: "New recurring journal" }),
  ).toBeVisible();
  await page.locator("#recurring-source-template").check();
  await page
    .locator("#recurring-template")
    .selectOption(TEMPLATE_DIM_TEST_ID);
  await expect(
    page.getByTestId("template-line-1-dimension-DEPT"),
  ).toContainText("DEPT=OPS");
});

test("dimensions route denies a session without the view scope", async ({
  page,
}) => {
  await mockSession(page, ["dashboard:view"]);

  await page.goto("/finance/dimensions");

  await expect(page.getByText("No permission")).toBeVisible();
  await expect(page.getByText("accounting:dimension:view")).toBeVisible();
});

test("dimension defaults panel on the product-category form saves the PUT shape", async ({
  page,
}) => {
  const state = seedDimensionState();
  state.defaults = [{ dimension_id: DEPT_DIM_ID, value_id: OPS_VALUE_ID }];
  await mockSession(page, PANEL_PERMISSIONS);
  await mockProductCategoryForm(page);
  await mockDimensions(page, state);
  await mockDimensionDefaults(page, state);

  await page.goto(`/master-data/product-categories/${CATEGORY_BEARINGS_CODE}`);

  const panel = page.getByTestId("dimension-defaults-panel");
  await expect(panel).toBeVisible();
  await expect(
    panel.getByRole("heading", { name: "Default dimensions" }),
  ).toBeVisible();
  const deptSelect = panel.getByLabel("Default Department (DEPT)");
  await expect(deptSelect).toHaveValue(OPS_VALUE_ID);

  await deptSelect.selectOption(SALES_VALUE_ID);
  await panel.getByRole("button", { name: "Save defaults" }).click();

  await expect.poll(() => state.defaultsPutBody).not.toBeNull();
  expect(state.defaultsPutBody).toMatchObject({
    owner_type: "product_category",
    owner_id: CATEGORY_BEARINGS_CODE,
  });
  const defaults = state.defaultsPutBody?.defaults as {
    dimension_id: string;
    value_id: string | null;
  }[];
  expect(defaults).toEqual(
    expect.arrayContaining([
      { dimension_id: DEPT_DIM_ID, value_id: SALES_VALUE_ID },
      { dimension_id: PROJECT_DIM_ID, value_id: null },
    ]),
  );
  await expect(page.getByTestId("dimension-defaults-saved")).toBeVisible();
});

test("dimension defaults panel on the customer-group form saves the PUT shape", async ({
  page,
}) => {
  const state = seedDimensionState();
  state.defaults = [{ dimension_id: DEPT_DIM_ID, value_id: OPS_VALUE_ID }];
  await mockSession(page, PANEL_PERMISSIONS);
  await mockCustomerGroupForm(page);
  await mockDimensions(page, state);
  await mockDimensionDefaults(page, state);

  await page.goto(`/master-data/customer-groups/${GROUP_TRADE_ID}`);

  const panel = page.getByTestId("dimension-defaults-panel");
  await expect(panel).toBeVisible();
  await expect(
    panel.getByRole("heading", { name: "Default dimensions" }),
  ).toBeVisible();
  const deptSelect = panel.getByLabel("Default Department (DEPT)");
  await expect(deptSelect).toHaveValue(OPS_VALUE_ID);

  await deptSelect.selectOption(SALES_VALUE_ID);
  await panel.getByRole("button", { name: "Save defaults" }).click();

  await expect.poll(() => state.defaultsPutBody).not.toBeNull();
  expect(state.defaultsPutBody).toMatchObject({
    owner_type: "customer_group",
    owner_id: GROUP_TRADE_ID,
  });
  const defaults = state.defaultsPutBody?.defaults as {
    dimension_id: string;
    value_id: string | null;
  }[];
  expect(defaults).toEqual(
    expect.arrayContaining([
      { dimension_id: DEPT_DIM_ID, value_id: SALES_VALUE_ID },
      { dimension_id: PROJECT_DIM_ID, value_id: null },
    ]),
  );
  await expect(page.getByTestId("dimension-defaults-saved")).toBeVisible();
});
