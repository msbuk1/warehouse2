import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const WAREHOUSE_MAIN_ID = "00000000-0000-0000-0000-000000005001";
const WAREHOUSE_NORTH_ID = "00000000-0000-0000-0000-000000005002";
const LOCATION_A1_ID = "00000000-0000-0000-0000-000000005101";
const LOCATION_B1_ID = "00000000-0000-0000-0000-000000005201";
const PRODUCT_LOT_ID = "00000000-0000-0000-0000-000000006001";
const PRODUCT_SERIAL_ID = "00000000-0000-0000-0000-000000006002";
const PRODUCT_PLAIN_ID = "00000000-0000-0000-0000-000000006003";
const SUPPLIER_ID = "00000000-0000-0000-0000-000000008001";
const LOT_1_ID = "00000000-0000-0000-0000-000000009001";
const LOT_2_ID = "00000000-0000-0000-0000-000000009002";
const LOT_3_ID = "00000000-0000-0000-0000-000000009003";
const SERIAL_1_ID = "00000000-0000-0000-0000-000000009004";
const DOCUMENT_1_ID = "00000000-0000-0000-0000-000000007001";
const DOCUMENT_2_ID = "00000000-0000-0000-0000-000000007005";
const NEW_MOVEMENT_ID = "00000000-0000-0000-0000-000000007099";

const FULL_PERMISSIONS = [
  "dashboard:view",
  "inventory:lot:view",
  "inventory:lot:create",
  "inventory:lot:edit",
  "inventory:lot:override",
  "inventory:stock:view",
  "inventory:stock:post",
  "inventory:stock:adjust",
];

const VIEW_ONLY_PERMISSIONS = ["dashboard:view", "inventory:lot:view"];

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

function isoInDays(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.toISOString().slice(0, 10);
}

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

function locationRow(id: string, warehouseId: string, code: string, name: string) {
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
    is_virtual: false,
    location_type: "STANDARD",
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

const LOCATIONS = [
  locationRow(LOCATION_A1_ID, WAREHOUSE_MAIN_ID, "A-01-03", "Picking bay"),
  locationRow(LOCATION_B1_ID, WAREHOUSE_NORTH_ID, "B-01-01", "Reserve bay"),
];

function productRow(
  id: string,
  sku: string,
  description: string,
  flags: { lotTracked?: boolean; serialTracked?: boolean; expiryTracked?: boolean },
) {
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
    lot_tracked: flags.lotTracked ?? false,
    lot_policy: flags.lotTracked ? "FEFO" : null,
    serial_tracked: flags.serialTracked ?? false,
    expiry_tracked: flags.expiryTracked ?? false,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

const PRODUCTS = [
  productRow(PRODUCT_LOT_ID, "FG-001-01", "Industrial Bearing 6204", {
    lotTracked: true,
    expiryTracked: true,
  }),
  productRow(PRODUCT_SERIAL_ID, "FG-001-02", "Sealed Bearing 6205", {
    serialTracked: true,
  }),
  productRow(PRODUCT_PLAIN_ID, "FG-001-03", "Plain Washer", {}),
];

const SUPPLIERS = [
  {
    id: SUPPLIER_ID,
    code: "SUP-1",
    name: "Acme Supplies",
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

interface LotFixture {
  id: string;
  product_id: string;
  lot_number: string | null;
  serial_number: string | null;
  expiry_date: string | null;
  supplier_id: string | null;
  received_date: string;
  status: string;
  version: number;
  balances: { id: string; warehouse_id: string; warehouse_code: string; location_id: string; location_code: string; qty: string }[];
}

function lotFixtures(): LotFixture[] {
  return [
    {
      id: LOT_1_ID,
      product_id: PRODUCT_LOT_ID,
      lot_number: "LOT-2026-A",
      serial_number: null,
      expiry_date: isoInDays(10),
      supplier_id: SUPPLIER_ID,
      received_date: isoInDays(-20),
      status: "SELLABLE",
      version: 1,
      balances: [
        {
          id: "00000000-0000-0000-0000-000000009101",
          warehouse_id: WAREHOUSE_MAIN_ID,
          warehouse_code: "MAIN",
          location_id: LOCATION_A1_ID,
          location_code: "A-01-03",
          qty: "8.0000",
        },
        {
          id: "00000000-0000-0000-0000-000000009102",
          warehouse_id: WAREHOUSE_NORTH_ID,
          warehouse_code: "NORTH",
          location_id: LOCATION_B1_ID,
          location_code: "B-01-01",
          qty: "4.0000",
        },
      ],
    },
    {
      id: LOT_2_ID,
      product_id: PRODUCT_LOT_ID,
      lot_number: "LOT-2026-OLD",
      serial_number: null,
      expiry_date: isoInDays(-3),
      supplier_id: null,
      received_date: isoInDays(-90),
      status: "EXPIRED",
      version: 1,
      balances: [
        {
          id: "00000000-0000-0000-0000-000000009103",
          warehouse_id: WAREHOUSE_MAIN_ID,
          warehouse_code: "MAIN",
          location_id: LOCATION_A1_ID,
          location_code: "A-01-03",
          qty: "3.0000",
        },
      ],
    },
    {
      id: LOT_3_ID,
      product_id: PRODUCT_LOT_ID,
      lot_number: "LOT-2026-QC",
      serial_number: null,
      expiry_date: isoInDays(90),
      supplier_id: null,
      received_date: isoInDays(-5),
      status: "QC_HOLD",
      version: 1,
      balances: [
        {
          id: "00000000-0000-0000-0000-000000009104",
          warehouse_id: WAREHOUSE_MAIN_ID,
          warehouse_code: "MAIN",
          location_id: LOCATION_A1_ID,
          location_code: "A-01-03",
          qty: "2.0000",
        },
      ],
    },
    {
      id: SERIAL_1_ID,
      product_id: PRODUCT_SERIAL_ID,
      lot_number: null,
      serial_number: "SER-001",
      expiry_date: null,
      supplier_id: null,
      received_date: isoInDays(-5),
      status: "SELLABLE",
      version: 1,
      balances: [
        {
          id: "00000000-0000-0000-0000-000000009105",
          warehouse_id: WAREHOUSE_MAIN_ID,
          warehouse_code: "MAIN",
          location_id: LOCATION_A1_ID,
          location_code: "A-01-03",
          qty: "1.0000",
        },
      ],
    },
  ];
}

function lotOut(lot: LotFixture) {
  return {
    id: lot.id,
    product_id: lot.product_id,
    lot_number: lot.lot_number,
    serial_number: lot.serial_number,
    expiry_date: lot.expiry_date,
    supplier_id: lot.supplier_id,
    received_date: lot.received_date,
    status: lot.status,
    version: lot.version,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

function lotDetail(lot: LotFixture) {
  return {
    ...lotOut(lot),
    balances: lot.balances.map((balance) => ({
      ...balance,
      lot_id: lot.id,
    })),
  };
}

const TRACE = {
  documents: [
    {
      id: DOCUMENT_1_ID,
      document_number: "STM-2026-001",
      document_type: "IN",
      status: "POSTED",
      warehouse_id: WAREHOUSE_MAIN_ID,
      source_type: null,
      source_id: null,
      source_document_number: null,
      reverses_id: null,
      created_by: "MSBUK1",
      created_at: "2026-04-01T09:00:00Z",
    },
    {
      id: DOCUMENT_2_ID,
      document_number: "STM-2026-005",
      document_type: "OUT",
      status: "POSTED",
      warehouse_id: WAREHOUSE_MAIN_ID,
      source_type: "SHIPMENT",
      source_id: "00000000-0000-0000-0000-000000007777",
      source_document_number: "SHP-9",
      reverses_id: null,
      created_by: "MSBUK1",
      created_at: "2026-04-02T09:00:00Z",
    },
  ],
  movements: [
    {
      id: "00000000-0000-0000-0000-000000007301",
      movement_type: "IN",
      quantity_delta: "12.0000",
      location_id: LOCATION_A1_ID,
      location_code: "A-01-03",
      lot_id: LOT_1_ID,
      stock_document_id: DOCUMENT_1_ID,
      document_number: "STM-2026-001",
      source_type: null,
      source_id: null,
      unit_cost: "4.8200",
      created_by: "MSBUK1",
      created_at: "2026-04-01T09:00:00Z",
    },
    {
      id: "00000000-0000-0000-0000-000000007302",
      movement_type: "OUT",
      quantity_delta: "-2.0000",
      location_id: LOCATION_A1_ID,
      location_code: "A-01-03",
      lot_id: LOT_1_ID,
      stock_document_id: DOCUMENT_2_ID,
      document_number: "STM-2026-005",
      source_type: "SHIPMENT",
      source_id: "00000000-0000-0000-0000-000000007777",
      unit_cost: null,
      created_by: "MSBUK1",
      created_at: "2026-04-02T09:00:00Z",
    },
  ],
};

const RECONCILIATION = {
  rows: [
    {
      product_id: PRODUCT_LOT_ID,
      sku: "FG-001-01",
      location_id: LOCATION_A1_ID,
      location_code: "A-01-03",
      inventory_on_hand: "10.0000",
      lot_on_hand: "8.0000",
      difference: "-2.0000",
    },
  ],
  checked: 4,
  mismatches: 1,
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

function pagePayloadWith<T>(data: T[], url: URL) {
  const page = Number(url.searchParams.get("page") ?? "1");
  const pageSize = Number(url.searchParams.get("page_size") ?? "20");
  const total = data.length;
  const slice = data.slice((page - 1) * pageSize, page * pageSize);
  return {
    data: slice,
    pagination: {
      page,
      page_size: pageSize,
      total,
      pages: Math.max(1, Math.ceil(total / pageSize)),
    },
  };
}

function json(route: Route, body: unknown, status = 200, headers?: Record<string, string>) {
  return route.fulfill({
    status,
    headers,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

function errorBody(code: string, message: string, details: Record<string, unknown> | null = null) {
  return {
    error: { code, message, details, request_id: "test-request" },
  };
}

interface LotsMockState {
  lots: LotFixture[];
  patchBody: Record<string, unknown> | null;
  patchIfMatch: string | null;
  movementBody: Record<string, unknown> | null;
}

async function mockMasterData(page: Page) {
  await page.route("**/api/v1/warehouses**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET" && url.pathname === "/api/v1/warehouses") {
      return json(route, pagePayloadWith(WAREHOUSES, url));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/locations**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET" && url.pathname === "/api/v1/locations") {
      return json(route, pagePayloadWith(LOCATIONS, url));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/products**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET" && url.pathname === "/api/v1/products") {
      return json(route, pagePayloadWith(PRODUCTS, url));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/suppliers**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET" && url.pathname === "/api/v1/suppliers") {
      return json(route, pagePayloadWith(SUPPLIERS, url));
    }
    return route.fallback();
  });
}

async function mockLots(page: Page, state: LotsMockState) {
  await page.route("**/api/v1/lots**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;

    if (path === "/api/v1/lots/reconciliation") {
      return json(route, RECONCILIATION);
    }

    const traceMatch = path.match(/^\/api\/v1\/lots\/([^/]+)\/trace$/);
    if (traceMatch && request.method() === "GET") {
      const lot = state.lots.find((row) => row.id === traceMatch[1]);
      if (!lot) {
        return json(route, errorBody("not_found", "Lot not found."), 404);
      }
      return json(route, {
        lot: lotOut(lot),
        balances: lotDetail(lot).balances,
        documents: lot.id === LOT_1_ID ? TRACE.documents : [],
        movements: lot.id === LOT_1_ID ? TRACE.movements : [],
      });
    }

    const lotMatch = path.match(/^\/api\/v1\/lots\/([^/]+)$/);
    if (lotMatch) {
      const lot = state.lots.find((row) => row.id === lotMatch[1]);
      if (!lot) {
        return json(route, errorBody("not_found", "Lot not found."), 404);
      }
      if (request.method() === "GET") {
        return json(route, lotDetail(lot), 200, {
          ETag: `"${lot.version}"`,
        });
      }
      if (request.method() === "PATCH") {
        state.patchBody = request.postDataJSON() as Record<string, unknown>;
        state.patchIfMatch = request.headers()["if-match"] ?? null;
        lot.status = String(state.patchBody.status ?? lot.status);
        lot.version += 1;
        return json(route, lotOut(lot), 200, { ETag: `"${lot.version}"` });
      }
      return route.fallback();
    }

    if (path === "/api/v1/lots" && request.method() === "GET") {
      const status = url.searchParams.get("status");
      const productId = url.searchParams.get("product_id");
      let rows = state.lots;
      if (status) {
        rows = rows.filter((lot) => lot.status === status);
      }
      if (productId) {
        rows = rows.filter((lot) => lot.product_id === productId);
      }
      return json(route, pagePayloadWith(rows.map(lotOut), url));
    }

    return route.fallback();
  });

  await page.route("**/api/v1/serials/**", async (route) => {
    const url = new URL(route.request().url());
    const serial = decodeURIComponent(url.pathname.replace("/api/v1/serials/", ""));
    const productId = url.searchParams.get("product_id");
    const serialLot = state.lots.find((lot) => lot.id === SERIAL_1_ID);
    if (!serialLot) {
      return route.fallback();
    }
    if (serial === "SER-001") {
      return json(route, lotDetail(serialLot), 200, { ETag: '"1"' });
    }
    if (serial === "SER-AMBIG") {
      if (productId === PRODUCT_SERIAL_ID) {
        return json(route, lotDetail(serialLot), 200, { ETag: '"1"' });
      }
      return json(
        route,
        errorBody(
          "conflict",
          "This serial number exists for more than one product; specify product_id to disambiguate.",
          {
            field: "serial",
            reason: "ambiguous_serial",
            matches: 2,
            product_ids: [PRODUCT_LOT_ID, PRODUCT_SERIAL_ID],
          },
        ),
        409,
      );
    }
    return json(route, errorBody("not_found", "Serial number not found."), 404);
  });

  await page.route("**/api/v1/stock/movements**", async (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      state.movementBody = body;
      const rawLines = (body.lines as Record<string, unknown>[]) ?? [];
      return json(route, {
        id: NEW_MOVEMENT_ID,
        document_number: "STM-2026-099",
        document_type: body.movement_type ?? "IN",
        status: "POSTED",
        warehouse_id: body.warehouse_id ?? WAREHOUSE_MAIN_ID,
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
        lines: rawLines.map((line, index) => ({
          id: `00000000-0000-0000-0000-0000000073${String(index).padStart(2, "0")}`,
          line_number: index + 1,
          product_id: line.product_id,
          source_location_id: null,
          destination_location_id: line.location_id ?? null,
          quantity: line.quantity ?? "0",
          counted_quantity: null,
          unit_cost: line.unit_cost ?? null,
          lot_id: null,
          dimensions: [],
        })),
      }, 201);
    }
    return route.fallback();
  });

  await page.route(
    new RegExp(`/api/v1/stock/documents/${NEW_MOVEMENT_ID}$`),
    async (route) => {
      if (route.request().method() === "GET") {
        const body = state.movementBody ?? { lines: [] };
        const rawLines = (body.lines as Record<string, unknown>[]) ?? [];
        return json(route, {
          id: NEW_MOVEMENT_ID,
          document_number: "STM-2026-099",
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
          lines: rawLines.map((line, index) => ({
            id: `00000000-0000-0000-0000-0000000073${String(index).padStart(2, "0")}`,
            line_number: index + 1,
            product_id: line.product_id,
            source_location_id: null,
            destination_location_id: line.location_id ?? null,
            quantity: line.quantity ?? "0",
            counted_quantity: null,
            unit_cost: line.unit_cost ?? null,
            lot_id: null,
            dimensions: [],
          })),
        });
      }
      return route.fallback();
    },
  );
}

function freshState(): LotsMockState {
  return {
    lots: lotFixtures(),
    patchBody: null,
    patchIfMatch: null,
    movementBody: null,
  };
}

async function selectLineProduct(page: Page, sku: string, description: string) {
  await page.getByRole("button", { name: "Browse product for line 1" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "SELECT PRODUCT" })).toBeVisible();
  await dialog.getByPlaceholder("SEARCH SKU OR DESCRIPTION").fill(sku);
  await dialog.getByRole("row").filter({ hasText: description }).click();
  await expect(page.locator("#stock-line-0-product")).toHaveValue(
    `${sku} · ${description}`,
  );
}

test("lot list shows products, totals, expiry warnings and the reconciliation mismatch", async ({
  page,
}) => {
  await mockSession(page, FULL_PERMISSIONS);
  await mockMasterData(page);
  await mockLots(page, freshState());

  await page.goto("/inventory/lots");

  await expect(page.getByRole("heading", { name: "LOTS", exact: true })).toBeVisible();

  const lotsPanel = page.getByRole("region", { name: "LOTS AND SERIALS" });
  const lotRow = lotsPanel.locator("tbody tr").filter({ hasText: "LOT-2026-A" });
  await expect(lotRow.getByText("FG-001-01 · Industrial Bearing 6204")).toBeVisible();
  await expect(lotRow.getByText("[ SELLABLE ]")).toBeVisible();
  await expect(lotRow.getByText("12", { exact: true })).toBeVisible();

  const expiryPanel = page.getByTestId("expiry-warning-panel");
  await expect(expiryPanel.getByText("LOT-2026-OLD")).toBeVisible();
  await expect(expiryPanel.getByText("LOT-2026-A")).toBeVisible();

  await expect(page.getByText(/4 CHECKED · 1 MISMATCHES/)).toBeVisible();
  const reconciliationPanel = page.getByRole("region", {
    name: "LOT RECONCILIATION",
  });
  const mismatchRow = reconciliationPanel
    .locator("tbody tr")
    .filter({ hasText: "FG-001-01" });
  await expect(mismatchRow.getByText("-2", { exact: true })).toBeVisible();
});

test("lot detail shows facts, balances by location and the trace", async ({ page }) => {
  await mockSession(page, FULL_PERMISSIONS);
  await mockMasterData(page);
  await mockLots(page, freshState());

  await page.goto(`/inventory/lots/${LOT_1_ID}`);

  await expect(page.getByRole("heading", { name: "LOT-2026-A" })).toBeVisible();
  await expect(page.getByText("FG-001-01 · Industrial Bearing 6204").first()).toBeVisible();
  await expect(page.getByText("SUP-1 · Acme Supplies")).toBeVisible();

  const balanceRows = page.locator("tbody tr").filter({ hasText: "B-01-01" });
  await expect(balanceRows.getByText("4", { exact: true })).toBeVisible();
  await expect(page.locator("tbody tr").filter({ hasText: "A-01-03" }).first()).toBeVisible();

  // Traceability: origin document, forward OUT movement with its source.
  await expect(page.getByRole("link", { name: "STM-2026-001" })).toBeVisible();
  await expect(page.getByRole("link", { name: "STM-2026-005" })).toBeVisible();
  await expect(page.getByText("SHIPMENT", { exact: true }).first()).toBeVisible();
  const bodyText = await page.locator("body").innerText();
  expect(bodyText).not.toContain("00000000-0000-0000-0000-000000007777");
  expect(bodyText).not.toContain("SHP-9");
  await expect(page.getByText("-2", { exact: true }).last()).toBeVisible();
});

test("lot status change sends PATCH with If-Match when permitted", async ({ page }) => {
  const state = freshState();
  await mockSession(page, FULL_PERMISSIONS);
  await mockMasterData(page);
  await mockLots(page, state);

  await page.goto(`/inventory/lots/${LOT_1_ID}`);
  await expect(page.getByRole("heading", { name: "LOT-2026-A" })).toBeVisible();

  await page.locator("#lot-new-status").selectOption("QC_HOLD");
  await page.getByRole("button", { name: "[ CHANGE STATUS ]" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "CHANGE LOT STATUS" })).toBeVisible();
  await dialog.getByRole("button", { name: "[ CHANGE STATUS ]" }).click();

  await expect.poll(() => state.patchBody).not.toBeNull();
  expect(state.patchBody).toMatchObject({ status: "QC_HOLD" });
  expect(state.patchIfMatch).toBe('"1"');
  await expect(page.getByText("[ QC HOLD ]").first()).toBeVisible();
});

test("lot status change is read-only without inventory:lot:edit", async ({ page }) => {
  await mockSession(page, VIEW_ONLY_PERMISSIONS);
  await mockMasterData(page);
  await mockLots(page, freshState());

  await page.goto(`/inventory/lots/${LOT_1_ID}`);

  await expect(page.getByRole("heading", { name: "LOT-2026-A" })).toBeVisible();
  await expect(page.getByTestId("lot-status-read-only")).toBeVisible();
  await expect(page.locator("#lot-new-status")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "[ CHANGE STATUS ]" })).toHaveCount(0);
});

test("serial lookup shows the unit, then reports not found", async ({ page }) => {
  await mockSession(page, FULL_PERMISSIONS);
  await mockMasterData(page);
  await mockLots(page, freshState());

  await page.goto("/inventory/serials");
  await expect(page.getByRole("heading", { name: "SERIAL LOOKUP" })).toBeVisible();

  await page.locator("#serial-number").fill("SER-001");
  await page.getByRole("button", { name: "[ LOOKUP ]" }).click();

  const result = page.getByTestId("serial-result");
  await expect(result).toBeVisible();
  await expect(result.getByText("FG-001-02 · Sealed Bearing 6205")).toBeVisible();
  await expect(result.getByText("SER-001")).toBeVisible();
  await expect(result.getByText("1", { exact: true }).last()).toBeVisible();
  await expect(
    page.getByRole("link", { name: "[ VIEW LOT AND TRACE ]" }),
  ).toBeVisible();

  await page.locator("#serial-number").fill("SER-404");
  await page.getByRole("button", { name: "[ LOOKUP ]" }).click();
  await expect(page.getByTestId("serial-lookup-error")).toContainText(
    "SERIAL NUMBER NOT FOUND",
  );
});

test("ambiguous serial offers a product picker and resolves on choice", async ({ page }) => {
  await mockSession(page, FULL_PERMISSIONS);
  await mockMasterData(page);
  await mockLots(page, freshState());

  await page.goto("/inventory/serials");
  await page.locator("#serial-number").fill("SER-AMBIG");
  await page.getByRole("button", { name: "[ LOOKUP ]" }).click();

  await expect(page.getByTestId("serial-lookup-error")).toContainText(
    "MORE THAN ONE PRODUCT",
  );
  await page.getByTestId("serial-ambiguous-product-1").click();

  await expect(page.getByTestId("serial-result")).toBeVisible();
  await expect(page.getByTestId("serial-result")).toContainText("FG-001-02");
});

test("receipt of a tracked product sends lot number and expiry", async ({ page }) => {
  const state = freshState();
  await mockSession(page, FULL_PERMISSIONS);
  await mockMasterData(page);
  await mockLots(page, state);

  await page.goto("/inventory/movements/new");
  await expect(page.getByRole("heading", { name: "NEW MOVEMENT" })).toBeVisible();

  await page.locator("#stock-warehouse").selectOption(WAREHOUSE_MAIN_ID);
  await selectLineProduct(page, "FG-001-01", "Industrial Bearing 6204");
  await page.locator("#stock-line-0-location").selectOption(LOCATION_A1_ID);
  await page.locator("#stock-line-0-quantity").fill("5");
  await page.locator("#stock-line-0-unit-cost").fill("4.82");

  // Lot data is required for this tracked product: posting stays blocked.
  await expect(page.getByRole("button", { name: "[ POST ]" })).toBeDisabled();
  await page.locator("#stock-line-0-lot-number").fill("LOT-2026-B");
  await page.locator("#stock-line-0-expiry-date").fill(isoInDays(60));
  await expect(page.getByRole("button", { name: "[ POST ]" })).toBeEnabled();
  await page.getByRole("button", { name: "[ POST ]" }).click();

  await expect.poll(() => state.movementBody).not.toBeNull();
  const body = state.movementBody as {
    movement_type: string;
    lines: Record<string, unknown>[];
  };
  expect(body.movement_type).toBe("IN");
  expect(body.lines[0]).toMatchObject({
    product_id: PRODUCT_LOT_ID,
    lot_number: "LOT-2026-B",
    expiry_date: isoInDays(60),
  });
});
