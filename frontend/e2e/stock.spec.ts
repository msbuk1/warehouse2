import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";
import { overlappingCells } from "./column-overlap";

const WAREHOUSE_MAIN_ID = "00000000-0000-0000-0000-000000005001";
const WAREHOUSE_NORTH_ID = "00000000-0000-0000-0000-000000005002";
const LOCATION_A1_ID = "00000000-0000-0000-0000-000000005101";
const LOCATION_QA_ID = "00000000-0000-0000-0000-000000005102";
const LOCATION_B1_ID = "00000000-0000-0000-0000-000000005201";
const PRODUCT_1_ID = "00000000-0000-0000-0000-000000006001";
const PRODUCT_2_ID = "00000000-0000-0000-0000-000000006002";
const DOCUMENT_1_ID = "00000000-0000-0000-0000-000000007001";
const DOCUMENT_REVERSAL_ID = "00000000-0000-0000-0000-000000007002";
const NEW_MOVEMENT_ID = "00000000-0000-0000-0000-000000007099";
const NEW_ADJUSTMENT_ID = "00000000-0000-0000-0000-000000007100";
const NEW_TRANSFER_ID = "00000000-0000-0000-0000-000000007101";

const FULL_PERMISSIONS = [
  "dashboard:view",
  "inventory:stock:view",
  "inventory:stock:post",
  "inventory:stock:adjust",
  "inventory:stock:capacity_override",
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

function locationRow(
  id: string,
  warehouseId: string,
  code: string,
  name: string | null,
  locationType: string,
) {
  return {
    id,
    warehouse_id: warehouseId,
    code,
    name,
    zone: "A",
    rack: "01",
    shelf: "03",
    capacity_weight_kg: null,
    capacity_volume_m3: null,
    is_virtual: ["DAMAGED", "QC_HOLD", "IN_TRANSIT"].includes(locationType),
    location_type: locationType,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

const LOCATIONS = [
  locationRow(LOCATION_A1_ID, WAREHOUSE_MAIN_ID, "A-01-03", "Picking bay", "STANDARD"),
  locationRow(LOCATION_QA_ID, WAREHOUSE_MAIN_ID, "QA-HOLD", "Quarantine", "QC_HOLD"),
  locationRow(LOCATION_B1_ID, WAREHOUSE_NORTH_ID, "B-01-01", "Reserve bay", "STANDARD"),
];

function productRow(id: string, sku: string, description: string) {
  return {
    id,
    sku,
    description,
    category_id: "00000000-0000-0000-0000-000000006101",
    category_code: "BEA",
    category_name: "Bearings",
    type_id: "00000000-0000-0000-0000-000000006102",
    type_code: "FIN",
    type_name: "Finished",
    uom_id: "00000000-0000-0000-0000-000000006103",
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
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

const PRODUCTS = [
  productRow(PRODUCT_1_ID, "FG-001-01", "Industrial Bearing 6204"),
  productRow(PRODUCT_2_ID, "FG-001-02", "Sealed Bearing 6205"),
];

const BALANCES = [
  {
    product_id: PRODUCT_1_ID,
    sku: "FG-001-01",
    product_name: "Industrial Bearing 6204",
    warehouse_id: WAREHOUSE_MAIN_ID,
    warehouse_code: "MAIN",
    location_id: LOCATION_A1_ID,
    location_code: "A-01-03",
    location_type: "STANDARD",
    on_hand: "12.5000",
    allocated: "2.5000",
    available: "10.0000",
  },
  {
    product_id: PRODUCT_2_ID,
    sku: "FG-001-02",
    product_name: "Sealed Bearing 6205",
    warehouse_id: WAREHOUSE_MAIN_ID,
    warehouse_code: "MAIN",
    location_id: LOCATION_QA_ID,
    location_code: "QA-HOLD",
    location_type: "QC_HOLD",
    on_hand: "-3.0000",
    allocated: "0.0000",
    available: "-3.0000",
  },
];

const VALUATION = {
  rows: [
    {
      product_id: PRODUCT_1_ID,
      sku: "FG-001-01",
      warehouse_id: WAREHOUSE_MAIN_ID,
      warehouse_code: "MAIN",
      location_id: LOCATION_A1_ID,
      location_code: "A-01-03",
      location_type: "STANDARD",
      on_hand: "12.5000",
      allocated: "2.5000",
      wac: "4.8200",
      value: "60.2500",
      negative_quantity: false,
    },
    {
      product_id: PRODUCT_2_ID,
      sku: "FG-001-02",
      warehouse_id: WAREHOUSE_MAIN_ID,
      warehouse_code: "MAIN",
      location_id: LOCATION_QA_ID,
      location_code: "QA-HOLD",
      location_type: "QC_HOLD",
      on_hand: "-3.0000",
      allocated: "0.0000",
      wac: "4.8200",
      value: "-14.4600",
      negative_quantity: true,
    },
  ],
  total: "45.7900",
};

const LOG_ROWS = [
  {
    id: "00000000-0000-0000-0000-000000007201",
    product_id: PRODUCT_1_ID,
    location_id: LOCATION_A1_ID,
    lot_id: null,
    quantity_delta: "12.5000",
    movement_type: "IN",
    stock_document_id: DOCUMENT_1_ID,
    stock_document_line_id: "00000000-0000-0000-0000-000000007211",
    unit_cost: "4.8200",
    source_type: null,
    source_id: null,
    created_by: "MSBUK1",
    created_at: "2026-04-01T09:00:00Z",
  },
];

function documentLines() {
  return [
    {
      id: "00000000-0000-0000-0000-000000007211",
      line_number: 1,
      product_id: PRODUCT_1_ID,
      source_location_id: null,
      destination_location_id: LOCATION_A1_ID,
      quantity: "12.5000",
      counted_quantity: null,
      unit_cost: "4.8200",
      lot_id: null,
      dimensions: [],
    },
  ];
}

function baseDocument(overrides: Record<string, unknown>) {
  return {
    id: DOCUMENT_1_ID,
    document_number: "STM-2026-001",
    document_type: "IN",
    status: "POSTED",
    warehouse_id: WAREHOUSE_MAIN_ID,
    source_type: null,
    source_id: null,
    source_document_number: null,
    reason: null,
    reverses_id: null,
    reversed_by_id: null,
    journal_entry_id: null,
    version: 1,
    created_by: "MSBUK1",
    created_at: "2026-04-01T09:00:00Z",
    updated_at: "2026-04-01T09:00:00Z",
    lines: documentLines(),
    ...overrides,
  };
}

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

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

async function mockMasterData(page: Page) {
  await page.route("**/api/v1/warehouses**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET" && url.pathname === "/api/v1/warehouses") {
      return json(route, JSON.parse(pagePayload(WAREHOUSES)));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/locations**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET" && url.pathname === "/api/v1/locations") {
      return json(route, JSON.parse(pagePayload(LOCATIONS)));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/products**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET" && url.pathname === "/api/v1/products") {
      return json(route, JSON.parse(pagePayload(PRODUCTS)));
    }
    return route.fallback();
  });
}

interface StockMockState {
  movementBody: Record<string, unknown> | null;
  adjustmentBody: Record<string, unknown> | null;
  transferBody: Record<string, unknown> | null;
  reverseId: string | null;
  documents: Map<string, Record<string, unknown>>;
}

function createdDocument(
  id: string,
  number: string,
  body: Record<string, unknown>,
  documentType: string,
) {
  const rawLines = (body.lines as Record<string, unknown>[]) ?? [];
  return baseDocument({
    id,
    document_number: number,
    document_type: documentType,
    warehouse_id: body.warehouse_id ?? WAREHOUSE_MAIN_ID,
    reason: (body.reason as string | undefined) ?? null,
    lines: rawLines.map((line, index) => ({
      id: `00000000-0000-0000-0000-0000000073${String(index).padStart(2, "0")}`,
      line_number: index + 1,
      product_id: line.product_id,
      source_location_id: line.source_location_id ?? null,
      destination_location_id:
        line.destination_location_id ?? line.location_id ?? null,
      quantity: line.quantity ?? line.counted_quantity ?? "0",
      counted_quantity: line.counted_quantity ?? null,
      unit_cost: line.unit_cost ?? null,
      lot_id: null,
      dimensions: [],
    })),
  });
}

async function mockStock(page: Page, state: StockMockState) {
  await page.route("**/api/v1/stock/balances**", async (route) => {
    if (route.request().method() === "GET") {
      return json(route, JSON.parse(pagePayload(BALANCES)));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/stock/valuation**", async (route) => {
    if (route.request().method() === "GET") {
      return json(route, VALUATION);
    }
    return route.fallback();
  });
  await page.route("**/api/v1/stock/log**", async (route) => {
    if (route.request().method() === "GET") {
      return json(route, JSON.parse(pagePayload(LOG_ROWS)));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/stock/movements**", async (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      state.movementBody = body;
      const created = createdDocument(
        NEW_MOVEMENT_ID,
        "STM-2026-099",
        body,
        String(body.movement_type ?? "IN"),
      );
      state.documents.set(NEW_MOVEMENT_ID, created);
      return json(route, created, 201);
    }
    return route.fallback();
  });
  await page.route("**/api/v1/stock/adjustments**", async (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      state.adjustmentBody = body;
      const created = createdDocument(
        NEW_ADJUSTMENT_ID,
        "STM-2026-100",
        body,
        "ADJUST",
      );
      state.documents.set(NEW_ADJUSTMENT_ID, created);
      return json(route, created, 201);
    }
    return route.fallback();
  });
  await page.route("**/api/v1/stock/transfers**", async (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      state.transferBody = body;
      const created = createdDocument(NEW_TRANSFER_ID, "STM-2026-101", body, "MOVE");
      state.documents.set(NEW_TRANSFER_ID, created);
      return json(route, created, 201);
    }
    return route.fallback();
  });
  await page.route("**/api/v1/stock/documents/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const reverseMatch = url.pathname.match(
      /^\/api\/v1\/stock\/documents\/([^/]+)\/reverse$/,
    );
    if (request.method() === "POST" && reverseMatch) {
      const id = reverseMatch[1] ?? "";
      state.reverseId = id;
      const original = state.documents.get(id) ?? baseDocument({});
      const reversal = baseDocument({
        id: DOCUMENT_REVERSAL_ID,
        document_number: "STM-2026-002",
        document_type: original.document_type,
        reverses_id: id,
        reason: `Reversal of ${String(original.document_number)}`,
      });
      state.documents.set(DOCUMENT_REVERSAL_ID, reversal);
      state.documents.set(id, {
        ...original,
        status: "REVERSED",
        reversed_by_id: DOCUMENT_REVERSAL_ID,
      });
      return json(route, reversal, 201);
    }
    if (
      request.method() === "GET" &&
      /^\/api\/v1\/stock\/documents\/[^/]+$/.test(url.pathname)
    ) {
      const id = url.pathname.split("/").pop() ?? "";
      const record = state.documents.get(id) ?? baseDocument({});
      return json(route, record);
    }
    return route.fallback();
  });
}

function freshState(): StockMockState {
  return {
    movementBody: null,
    adjustmentBody: null,
    transferBody: null,
    reverseId: null,
    documents: new Map([
      [DOCUMENT_1_ID, baseDocument({})],
      [
        DOCUMENT_REVERSAL_ID,
        baseDocument({
          id: DOCUMENT_REVERSAL_ID,
          document_number: "STM-2026-002",
          reverses_id: DOCUMENT_1_ID,
          reason: "Reversal of STM-2026-001",
        }),
      ],
    ]),
  };
}

async function selectLineProduct(
  page: Page,
  lineNumber: number,
  sku: string,
  description: string,
) {
  await page
    .getByRole("button", { name: `Browse product for line ${lineNumber}` })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Select product" }),
  ).toBeVisible();
  await dialog.getByPlaceholder("Search SKU or description").fill(sku);
  await dialog.getByRole("row").filter({ hasText: description }).click();
  await expect(
    page.locator(`#stock-line-${lineNumber - 1}-product`),
  ).toHaveValue(`${sku} · ${description}`);
}

test("stock balances render on-hand, allocated, available and the valuation strip", async ({
  page,
}) => {
  await mockSession(page, FULL_PERMISSIONS);
  await mockMasterData(page);
  await mockStock(page, freshState());

  await page.goto("/inventory/stock");

  await expect(
    page.getByRole("heading", { name: "Stock", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("£45.79")).toBeVisible();
  await expect(page.getByTestId("stock-negative-callout")).toBeVisible();

  const table = page.locator(".data-table");
  const firstRow = table.locator("tbody tr").filter({ hasText: "FG-001-01" });
  await expect(firstRow.getByText("12.5", { exact: true })).toBeVisible();
  await expect(firstRow.getByText("2.5", { exact: true })).toBeVisible();
  await expect(firstRow.getByText("10", { exact: true })).toBeVisible();

  const holdRow = table.locator("tbody tr").filter({ hasText: "FG-001-02" });
  await expect(holdRow.getByText("QC hold")).toBeVisible();
  await expect(holdRow.getByText("-3", { exact: true }).first()).toBeVisible();
});

test("stock log lists movements with signed quantities and document links", async ({
  page,
}) => {
  await mockSession(page, FULL_PERMISSIONS);
  await mockMasterData(page);
  await mockStock(page, freshState());

  await page.goto("/inventory/movements");

  await expect(
    page.getByRole("heading", { name: "Movements", exact: true }),
  ).toBeVisible();
  const table = page.locator(".data-table");
  await expect(table.getByText("FG-001-01 · Industrial Bearing 6204")).toBeVisible();
  await expect(table.getByText("+12.5", { exact: true })).toBeVisible();
  await expect(
    table.getByRole("link", { name: new RegExp(DOCUMENT_1_ID) }),
  ).toBeVisible();
});

test("receipt movement requires unit cost and posts the payload", async ({ page }) => {
  const state = freshState();
  await mockSession(page, FULL_PERMISSIONS);
  await mockMasterData(page);
  await mockStock(page, state);

  await page.goto("/inventory/movements/new");
  await expect(
    page.getByRole("heading", { name: "New movement" }),
  ).toBeVisible();
  await expect(page.getByText(/receipt cost · Blends WAC/)).toBeVisible();
  await expect(page.locator("#stock-capacity-override")).toBeVisible();

  await page.locator("#stock-warehouse").selectOption(WAREHOUSE_MAIN_ID);
  await selectLineProduct(page, 1, "FG-001-01", "Industrial Bearing 6204");
  await page.locator("#stock-line-0-location").selectOption(LOCATION_A1_ID);
  await page.locator("#stock-line-0-quantity").fill("5");

  await expect(page.getByRole("button", { name: "Post" })).toBeDisabled();

  await page.locator("#stock-line-0-unit-cost").fill("4.82");
  await expect(page.getByRole("button", { name: "Post" })).toBeEnabled();
  await page.getByRole("button", { name: "Post" }).click();

  await expect.poll(() => state.movementBody).not.toBeNull();
  const body = state.movementBody as {
    movement_type: string;
    warehouse_id: string;
    lines: Record<string, unknown>[];
  };
  expect(body.movement_type).toBe("IN");
  expect(body.warehouse_id).toBe(WAREHOUSE_MAIN_ID);
  expect(body.lines[0]).toMatchObject({
    product_id: PRODUCT_1_ID,
    location_id: LOCATION_A1_ID,
    quantity: "5",
    unit_cost: "4.82",
  });
  await expect(page).toHaveURL(
    new RegExp(`/inventory/documents/${NEW_MOVEMENT_ID}$`),
  );
  await expect(
    page.getByRole("heading", { name: "STM-2026-099" }),
  ).toBeVisible();
});

for (const type of ["receipt", "transfer"]) {
  test(`${type} line columns never overlap (issue 111)`, async ({ page }) => {
    await mockSession(page, FULL_PERMISSIONS);
    await mockMasterData(page);
    await mockStock(page, freshState());
    await page.goto(`/inventory/movements/new?type=${type}`);
    await page.locator("#stock-warehouse").selectOption(WAREHOUSE_MAIN_ID);
    await selectLineProduct(page, 1, "FG-001-01", "Industrial Bearing 6204");
    for (const density of ["comfy", "compact"]) {
      await page
        .locator("html")
        .evaluate((root, value) => root.setAttribute("data-density", value), density);
      expect(await overlappingCells(page.locator(".doc-table"))).toEqual([]);
    }
  });
}

test("adjustment requires a reason, then posts counted quantities", async ({ page }) => {
  const state = freshState();
  await mockSession(page, FULL_PERMISSIONS);
  await mockMasterData(page);
  await mockStock(page, state);

  await page.goto("/inventory/movements/new?type=adjust");
  await expect(
    page.getByRole("heading", { name: "New movement" }),
  ).toBeVisible();

  await page.locator("#stock-warehouse").selectOption(WAREHOUSE_MAIN_ID);
  await selectLineProduct(page, 1, "FG-001-01", "Industrial Bearing 6204");
  await page.locator("#stock-line-0-location").selectOption(LOCATION_A1_ID);
  await page.locator("#stock-line-0-quantity").fill("3");

  // No reason yet: posting stays blocked.
  await expect(page.getByRole("button", { name: "Post" })).toBeDisabled();

  await page.locator("#stock-reason").fill("COUNT VARIANCE");
  await expect(page.getByRole("button", { name: "Post" })).toBeEnabled();
  await page.getByRole("button", { name: "Post" }).click();

  await expect.poll(() => state.adjustmentBody).not.toBeNull();
  const body = state.adjustmentBody as {
    warehouse_id: string;
    reason: string;
    lines: Record<string, unknown>[];
  };
  expect(body.reason).toBe("COUNT VARIANCE");
  expect(body.lines[0]).toMatchObject({
    product_id: PRODUCT_1_ID,
    location_id: LOCATION_A1_ID,
    counted_quantity: "3",
  });
  await expect(page).toHaveURL(
    new RegExp(`/inventory/documents/${NEW_ADJUSTMENT_ID}$`),
  );
  await expect(
    page.getByRole("heading", { name: "STM-2026-100" }),
  ).toBeVisible();
});

test("transfer form posts source and destination locations to transfers", async ({
  page,
}) => {
  const state = freshState();
  await mockSession(page, FULL_PERMISSIONS);
  await mockMasterData(page);
  await mockStock(page, state);

  await page.goto("/inventory/movements/new?type=transfer");
  await expect(
    page.getByRole("heading", { name: "New movement" }),
  ).toBeVisible();

  await page.locator("#stock-warehouse").selectOption(WAREHOUSE_MAIN_ID);
  await selectLineProduct(page, 1, "FG-001-01", "Industrial Bearing 6204");
  await page
    .locator("#stock-line-0-source-location")
    .selectOption(LOCATION_A1_ID);
  await page
    .locator("#stock-line-0-destination-warehouse")
    .selectOption(WAREHOUSE_NORTH_ID);
  await page
    .locator("#stock-line-0-destination-location")
    .selectOption(LOCATION_B1_ID);
  await page.locator("#stock-line-0-quantity").fill("2");

  await expect(page.getByRole("button", { name: "Post" })).toBeEnabled();
  await page.getByRole("button", { name: "Post" }).click();

  await expect.poll(() => state.transferBody).not.toBeNull();
  const body = state.transferBody as {
    warehouse_id: string;
    lines: Record<string, unknown>[];
  };
  expect(body.warehouse_id).toBe(WAREHOUSE_MAIN_ID);
  expect(body.lines[0]).toMatchObject({
    product_id: PRODUCT_1_ID,
    source_location_id: LOCATION_A1_ID,
    destination_location_id: LOCATION_B1_ID,
    quantity: "2",
  });
  await expect(page).toHaveURL(
    new RegExp(`/inventory/documents/${NEW_TRANSFER_ID}$`),
  );
});

for (const density of ["comfy", "compact"]) {
  test(`stock document columns never overlap in ${density} density (issue 111)`, async ({
    page,
  }) => {
    await mockSession(page, FULL_PERMISSIONS);
    await mockMasterData(page);
    await mockStock(page, freshState());

    await page.goto(`/inventory/documents/${DOCUMENT_1_ID}`);
    const table = page.locator(".doc-table");
    await expect(table).toContainText("FG-001-01 · Industrial Bearing 6204");
    await expect(table).toContainText("A-01-03");
    await page
      .locator("html")
      .evaluate((root, value) => root.setAttribute("data-density", value), density);
    expect(await overlappingCells(table)).toEqual([]);
  });
}

test("document detail reverses with confirmation and shows the reversal number", async ({
  page,
}) => {
  const state = freshState();
  await mockSession(page, FULL_PERMISSIONS);
  await mockMasterData(page);
  await mockStock(page, state);

  await page.goto(`/inventory/documents/${DOCUMENT_1_ID}`);

  await expect(
    page.getByRole("heading", { name: "STM-2026-001" }),
  ).toBeVisible();
  await expect(page.getByText("A-01-03")).toBeVisible();

  await page.getByRole("button", { name: "Reverse" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Reverse stock document" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Reverse" }).click();

  await expect.poll(() => state.reverseId).toBe(DOCUMENT_1_ID);
  await expect(page.locator(".status-pill", { hasText: "Reversed" }).first()).toBeVisible();
  await expect(page.getByText("STM-2026-002")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Reverse" }),
  ).toHaveCount(0);
});

test("stock document detail renders resolved dimension codes and source document number without raw UUIDs", async ({
  page,
}) => {
  const state = freshState();
  const documentId = "00000000-0000-0000-0000-000000007199";
  const sourceId = "00000000-0000-0000-0000-000000008888";
  const projectDimensionId = "00000000-0000-0000-0000-000000009101";
  const projectValueId = "00000000-0000-0000-0000-000000009102";
  const departmentDimensionId = "00000000-0000-0000-0000-000000009103";
  const departmentValueId = "00000000-0000-0000-0000-000000009104";
  state.documents.set(
    documentId,
    baseDocument({
      id: documentId,
      document_number: "STI-20261214-003",
      document_type: "IN",
      source_type: "GOODS_RECEIPT",
      source_id: sourceId,
      source_document_number: "GRN-20261214-003",
      lines: [
        {
          id: "00000000-0000-0000-0000-000000007211",
          line_number: 1,
          product_id: PRODUCT_1_ID,
          source_location_id: null,
          destination_location_id: LOCATION_A1_ID,
          quantity: "5.0000",
          counted_quantity: null,
          unit_cost: "4.8200",
          lot_id: null,
          dimensions: [
            {
              dimension_id: projectDimensionId,
              dimension_code: "PROJ",
              dimension_name: "Project",
              value_id: projectValueId,
              value_code: "PROJA",
              value_name: "Project Alpha",
            },
            {
              dimension_id: departmentDimensionId,
              dimension_code: "DEPT",
              dimension_name: "Department",
              value_id: departmentValueId,
              value_code: "PU",
              value_name: "Purchasing",
            },
          ],
        },
      ],
    }),
  );
  await mockSession(page, FULL_PERMISSIONS);
  await mockMasterData(page);
  await mockStock(page, state);

  await page.goto(`/inventory/documents/${documentId}`);

  await expect(
    page.getByRole("heading", { name: "STI-20261214-003" }),
  ).toBeVisible();
  await expect(page.getByText("Goods receipt · GRN-20261214-003")).toBeVisible();
  await expect(page.getByText("PROJ=PROJA")).toBeVisible();
  await expect(page.getByText("PROJ=PROJA")).toHaveAttribute(
    "title",
    "Project: Project Alpha",
  );
  await expect(page.getByText("DEPT=PU")).toBeVisible();
  const bodyText = await page.locator("body").innerText();
  for (const rawUuid of [
    sourceId,
    projectDimensionId,
    projectValueId,
    departmentDimensionId,
    departmentValueId,
  ]) {
    expect(bodyText).not.toContain(rawUuid);
  }
  expect(bodyText).not.toContain('"VALUE_ID"');
  expect(bodyText).not.toContain("VALUE_ID");
});
