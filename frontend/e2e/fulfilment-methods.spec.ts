import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const STANDARD_ID = "119a358a-dbce-5b64-9c19-3a8b3805a239";
const SERVICE_ID = "204705db-a640-5a94-b676-eadea7cb45a1";
const MANUAL_ID = "ca1cba46-98f5-50c6-a2e6-22b14fcd08b7";
const WAREHOUSE_ID = "00000000-0000-0000-0000-000000005001";

const PERMISSIONS = [
  "dashboard:view",
  "sales:fulfilment-method:view",
  "sales:fulfilment-method:edit",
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

function json(route: Route, body: unknown, status = 200, etag?: string) {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: etag ? { ETag: etag } : undefined,
    body: JSON.stringify(body),
  });
}

function errorBody(message: string, code = "conflict") {
  return { error: { code, message, details: null, request_id: "test-req" } };
}

interface MethodRow {
  id: string;
  code: string;
  name: string;
  is_active: boolean;
  allocation_mode: string;
  ship_complete: boolean;
  non_stock_invoicing: string;
  invoice_timing: string;
  despatch_method_id: string | null;
  default_warehouse_id: string | null;
  version: number;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

function seedMethods(): MethodRow[] {
  const base = {
    despatch_method_id: null,
    default_warehouse_id: null,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
  return [
    {
      ...base,
      id: STANDARD_ID,
      code: "STANDARD",
      name: "Standard",
      is_active: true,
      allocation_mode: "AUTOMATIC",
      ship_complete: false,
      non_stock_invoicing: "WITH_GOODS",
      invoice_timing: "ON_DESPATCH",
    },
    {
      ...base,
      id: SERVICE_ID,
      code: "SERVICE",
      name: "Service",
      is_active: true,
      allocation_mode: "AUTOMATIC",
      ship_complete: false,
      non_stock_invoicing: "STRAIGHT_TO_INVOICE",
      invoice_timing: "ON_ACKNOWLEDGEMENT",
    },
    {
      ...base,
      id: MANUAL_ID,
      code: "MANUAL",
      name: "Manual allocation",
      is_active: true,
      allocation_mode: "MANUAL",
      ship_complete: false,
      non_stock_invoicing: "WITH_GOODS",
      invoice_timing: "ON_DESPATCH",
    },
  ];
}

interface SettingsState {
  methods: MethodRow[];
  defaultMethodId: string;
  createdBodies: Array<Record<string, unknown>>;
  patchBodies: Array<{ id: string; body: Record<string, unknown>; ifMatch?: string }>;
  defaultBodies: Array<Record<string, unknown>>;
  deletedIds: string[];
}

async function mockFulfilmentMethods(page: Page, state: SettingsState) {
  await page.route("**/api/v1/fulfilment-methods**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const path = url.pathname.replace("/api/v1/fulfilment-methods", "") || "";
    let body: Record<string, unknown> = {};
    if (method === "POST" || method === "PATCH") {
      body = (request.postDataJSON() as Record<string, unknown>) ?? {};
    }

    if (method === "GET" && path === "") {
      const search = (url.searchParams.get("search") ?? "").toLowerCase();
      const isActive = url.searchParams.get("is_active");
      let rows = state.methods;
      if (isActive === "true") rows = rows.filter((row) => row.is_active);
      if (isActive === "false") rows = rows.filter((row) => !row.is_active);
      if (search) {
        rows = rows.filter((row) =>
          `${row.code} ${row.name}`.toLowerCase().includes(search),
        );
      }
      return json(route, {
        data: rows,
        pagination: { page: 1, page_size: 20, total: rows.length, pages: 1 },
      });
    }

    if (path === "/company-default") {
      if (method === "GET") {
        const row = state.methods.find((m) => m.id === state.defaultMethodId)!;
        return json(route, row);
      }
      if (method === "PATCH") {
        state.defaultBodies.push(body);
        const target = state.methods.find(
          (m) => m.id === body.fulfilment_method_id,
        );
        if (!target) {
          return json(route, errorBody("Fulfilment method not found.", "not_found"), 404);
        }
        state.defaultMethodId = target.id;
        return json(route, target, 200, `"${target.version}"`);
      }
    }

    if (method === "POST" && path === "") {
      state.createdBodies.push(body);
      const duplicate = state.methods.some(
        (row) => row.code === String(body.code ?? ""),
      );
      if (duplicate) {
        return json(
          route,
          errorBody("A fulfilment method with this code already exists."),
          409,
        );
      }
      const row: MethodRow = {
        id: "00000000-0000-0000-0000-00000000f001",
        code: String(body.code ?? ""),
        name: String(body.name ?? ""),
        is_active: body.is_active !== false,
        allocation_mode: String(body.allocation_mode ?? "AUTOMATIC"),
        ship_complete: Boolean(body.ship_complete),
        non_stock_invoicing: String(body.non_stock_invoicing ?? "WITH_GOODS"),
        invoice_timing: String(body.invoice_timing ?? "ON_DESPATCH"),
        despatch_method_id: null,
        default_warehouse_id: (body.default_warehouse_id as string | null) ?? null,
        version: 1,
        created_by: "MSBUK1",
        updated_by: "MSBUK1",
        created_at: "2026-12-28T09:00:00Z",
        updated_at: "2026-12-28T09:00:00Z",
      };
      state.methods = [...state.methods, row];
      return json(route, row, 201, '"1"');
    }

    const deactivateMatch = path.match(/^\/([^/]+)\/deactivate$/);
    if (method === "POST" && deactivateMatch) {
      const row = state.methods.find((m) => m.id === deactivateMatch[1]);
      if (!row) {
        return json(route, errorBody("Fulfilment method not found.", "not_found"), 404);
      }
      if (row.id === state.defaultMethodId) {
        return json(
          route,
          errorBody("The company default fulfilment method cannot be deactivated."),
          409,
        );
      }
      row.is_active = false;
      row.version += 1;
      return json(route, row, 200, `"${row.version}"`);
    }

    const detailMatch = path.match(/^\/([^/]+)$/);
    if (detailMatch) {
      const row = state.methods.find((m) => m.id === detailMatch[1]);
      if (!row) {
        return json(route, errorBody("Fulfilment method not found.", "not_found"), 404);
      }
      if (method === "GET") {
        return json(route, row, 200, `"${row.version}"`);
      }
      if (method === "PATCH") {
        state.patchBodies.push({
          id: row.id,
          body,
          ifMatch: request.headers()["if-match"],
        });
        if (body.name !== undefined) row.name = String(body.name);
        if (body.allocation_mode !== undefined) {
          row.allocation_mode = String(body.allocation_mode);
        }
        if (body.ship_complete !== undefined) {
          row.ship_complete = Boolean(body.ship_complete);
        }
        if (body.non_stock_invoicing !== undefined) {
          row.non_stock_invoicing = String(body.non_stock_invoicing);
        }
        if (body.invoice_timing !== undefined) {
          row.invoice_timing = String(body.invoice_timing);
        }
        if (body.is_active !== undefined) row.is_active = Boolean(body.is_active);
        if (body.default_warehouse_id !== undefined) {
          row.default_warehouse_id =
            (body.default_warehouse_id as string | null) ?? null;
        }
        row.version += 1;
        row.updated_at = "2026-12-28T10:00:00Z";
        return json(route, row, 200, `"${row.version}"`);
      }
      if (method === "DELETE") {
        const inUse = row.id === state.defaultMethodId || row.id === STANDARD_ID;
        if (inUse) {
          return json(
            route,
            errorBody(
              "This fulfilment method is in use by customers or orders. Deactivate it instead.",
            ),
            409,
          );
        }
        state.deletedIds.push(row.id);
        state.methods = state.methods.filter((m) => m.id !== row.id);
        return route.fulfill({ status: 204, body: "" });
      }
    }

    return route.fallback();
  });
  await page.route("**/api/v1/warehouses**", (route) => {
    if (route.request().method() !== "GET") {
      return route.fallback();
    }
    return json(route, {
      data: [
        {
          id: WAREHOUSE_ID,
          code: "MAIN",
          name: "Main warehouse",
          is_active: true,
          version: 1,
        },
      ],
      pagination: { page: 1, page_size: 100, total: 1, pages: 1 },
    });
  });
}

async function setup(page: Page, permissions: string[] = PERMISSIONS) {
  const state: SettingsState = {
    methods: seedMethods(),
    defaultMethodId: STANDARD_ID,
    createdBodies: [],
    patchBodies: [],
    defaultBodies: [],
    deletedIds: [],
  };
  await mockSession(page, permissions);
  await mockFulfilmentMethods(page, state);
  return state;
}

test("fulfilment methods screen lists seeded methods and company default", async ({
  page,
}) => {
  await setup(page);
  await page.goto("/master-data/fulfilment-methods");
  await expect(
    page.getByRole("heading", { name: "Fulfilment methods", exact: true, level: 1 }),
  ).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "STANDARD" })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "SERVICE" })).toBeVisible();
  await expect(
    page.getByRole("row").filter({ hasText: "Manual allocation" }),
  ).toBeVisible();
  await expect(
    page.getByRole("row").filter({ hasText: "STANDARD" }),
  ).toContainText("Automatic allocation");
  await expect(page.locator("#company-default-fulfilment-method")).toHaveValue(
    "Standard",
  );
  await expect(page.getByTestId("company-default-summary")).toHaveText(
    "Automatic allocation · Part-shipments · Non-stock with goods · Invoice on despatch",
  );
  if (process.env.SCREENSHOT_DIR) {
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/01-settings-screen.png`,
      fullPage: true,
    });
  }
});

test("creating a fulfilment method validates required fields and saves", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto("/master-data/fulfilment-methods/new");
  await expect(
    page.getByRole("heading", { name: "New fulfilment method" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Code is required.")).toBeVisible();
  await expect(page.getByText("Name is required.")).toBeVisible();
  expect(state.createdBodies).toHaveLength(0);

  await page.locator("#method-code").fill("EXPRESS");
  await page.locator("#method-name").fill("Express dispatch");
  await page.locator("#method-allocation-mode").selectOption("MANUAL");
  await page.locator("#method-ship-complete").selectOption("true");
  await page.locator("#method-non-stock-invoicing").selectOption("WITH_GOODS");
  await page.locator("#method-invoice-timing").selectOption("ON_DESPATCH");
  await page.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => state.createdBodies.length).toBe(1);
  expect(state.createdBodies[0]).toMatchObject({
    code: "EXPRESS",
    name: "Express dispatch",
    allocation_mode: "MANUAL",
    ship_complete: true,
    non_stock_invoicing: "WITH_GOODS",
    invoice_timing: "ON_DESPATCH",
    is_active: true,
  });
  await expect(
    page.getByRole("heading", { name: "Fulfilment methods", exact: true, level: 1 }),
  ).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "EXPRESS" })).toBeVisible();
});

test("editing a fulfilment method sends If-Match and deactivating is guarded", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/master-data/fulfilment-methods/${MANUAL_ID}`);
  await expect(page.locator("#method-code")).toHaveValue("MANUAL");
  await expect(page.locator("#method-code")).toBeDisabled();
  await page.locator("#method-name").fill("Manual allocation desk");
  await page.locator("#method-ship-complete").selectOption("true");
  await page.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => state.patchBodies.length).toBe(1);
  expect(state.patchBodies[0]).toMatchObject({
    id: MANUAL_ID,
    ifMatch: '"1"',
    body: {
      name: "Manual allocation desk",
      allocation_mode: "MANUAL",
      ship_complete: true,
      non_stock_invoicing: "WITH_GOODS",
      invoice_timing: "ON_DESPATCH",
      is_active: true,
    },
  });
  await expect(
    page.getByRole("heading", { name: "Fulfilment methods", exact: true, level: 1 }),
  ).toBeVisible();
  await expect(
    page.getByRole("row").filter({ hasText: "Manual allocation desk" }),
  ).toBeVisible();

  // Deactivate through the UI.
  await page
    .getByRole("row")
    .filter({ hasText: "Manual allocation desk" })
    .getByRole("button", { name: "Deactivate" })
    .click();
  await page.getByRole("dialog").getByRole("button", { name: "Deactivate" }).click();
  await expect
    .poll(() => state.methods.find((m) => m.id === MANUAL_ID)?.is_active)
    .toBe(false);
});

test("company default method can be changed by picker", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/master-data/fulfilment-methods");
  await page.getByRole("button", { name: "Browse default fulfilment method" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Select company default fulfilment method" }),
  ).toBeVisible();
  await dialog.getByRole("row").filter({ hasText: "SERVICE" }).click();
  await expect.poll(() => state.defaultBodies.length).toBe(1);
  expect(state.defaultBodies[0]).toEqual({ fulfilment_method_id: SERVICE_ID });
  await expect(page.locator("#company-default-fulfilment-method")).toHaveValue(
    "Service",
  );
  await expect(page.getByTestId("company-default-summary")).toHaveText(
    "Automatic allocation · Part-shipments · Non-stock straight to invoice · Invoice on acknowledgement",
  );
});

test("a method in use cannot be deleted from the form", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/master-data/fulfilment-methods/${STANDARD_ID}`);
  await expect(page.locator("#method-code")).toHaveValue("STANDARD");
  await page.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(
    page.getByRole("dialog").getByText("in use by customers or orders"),
  ).toBeVisible();
  expect(state.deletedIds).toHaveLength(0);
});
