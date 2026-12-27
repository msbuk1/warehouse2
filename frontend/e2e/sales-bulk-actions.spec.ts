import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const CUSTOMER_ID = "00000000-0000-0000-0000-000000000101";
const WAREHOUSE_ID = "00000000-0000-0000-0000-000000005001";

const SO_ACK_ID = "00000000-0000-0000-0000-000000001001";
const SO_FAIL_ID = "00000000-0000-0000-0000-000000001002";
const SO_ALLOC_ID = "00000000-0000-0000-0000-000000001003";
const SO_ALLOCATED_ID = "00000000-0000-0000-0000-000000001004";

const SHP_1_ID = "00000000-0000-0000-0000-000000004001";
const SHP_2_ID = "00000000-0000-0000-0000-000000004002";

const TODAY = new Date().toISOString().slice(0, 10);

const FULL_PERMISSIONS = [
  "dashboard:view",
  "sales:order:view",
  "sales:order:create",
  "sales:order:acknowledge",
  "sales:allocation:view",
  "sales:allocation:allocate",
  "sales:shipment:view",
  "sales:shipment:create",
  "warehouse:ship:dispatch",
  "sales:invoice:issue",
];

const ACKNOWLEDGE_ONLY_PERMISSIONS = [
  "dashboard:view",
  "sales:order:view",
  "sales:order:acknowledge",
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
    break_glass: [],
    reauthenticated_until: null,
  };
}

type MockRecord = Record<string, unknown>;

interface BulkResultRow {
  id: string;
  document_number: string | null;
  outcome: "SUCCEEDED" | "FAILED" | "SKIPPED";
  message: string | null;
  created_document_numbers: string[];
}

interface BulkState {
  orders: MockRecord[];
  shipments: MockRecord[];
  requests: Array<{
    path: string;
    body: MockRecord;
    idempotencyKey: string | null;
  }>;
  listRequests: { orders: number; shipments: number };
}

function json(
  route: Route,
  body: unknown,
  status = 200,
  etag?: string,
): Promise<void> {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: etag ? { ETag: etag } : undefined,
    body: JSON.stringify(body),
  });
}

function emptyPage() {
  return {
    data: [],
    pagination: { page: 1, page_size: 100, total: 0, pages: 1 },
  };
}

function errorBody(message: string, code = "unprocessable") {
  return { error: { code, message, details: null, request_id: "test-req" } };
}

function orderRow(
  id: string,
  documentNumber: string,
  status: 20 | 30 | 40,
  requiredDate: string,
): MockRecord {
  const labels: Record<number, string> = {
    20: "ENTERED",
    30: "ACKNOWLEDGED",
    40: "ALLOCATED",
  };
  return {
    id,
    document_number: documentNumber,
    status,
    status_label: labels[status],
    version: 1,
    customer_id: CUSTOMER_ID,
    customer_code: "ACM-001",
    customer_name: "Acme Manufacturing",
    warehouse_id: WAREHOUSE_ID,
    warehouse_code: "MAIN",
    warehouse_name: "Main Warehouse",
    order_date: "2026-12-05",
    required_date: requiredDate,
    due_date: null,
    payment_term_id: null,
    price_list_id: null,
    reference: null,
    line_net_total: "100.00",
    line_vat_total: "20.00",
    charge_net_total: "0.00",
    charge_vat_total: "0.00",
    grand_total: "120.00",
    created_at: "2026-12-05T09:00:00Z",
    updated_at: "2026-12-05T09:00:00Z",
  };
}

function shipmentRow(
  id: string,
  documentNumber: string,
  salesOrderId: string,
  dispatched: boolean,
): MockRecord {
  return {
    id,
    document_type: "SHIPMENT",
    document_number: documentNumber,
    status: dispatched ? "DISPATCHED" : "PACKED",
    version: 1,
    sales_order_id: salesOrderId,
    customer_name: "Acme Manufacturing",
    warehouse_id: WAREHOUSE_ID,
    warehouse_code: "MAIN",
    carrier: dispatched ? "DHL" : null,
    tracking_number: dispatched ? "TRK-OLD" : null,
    dispatch_date: dispatched ? "2026-12-16" : null,
    stock_document_id: null,
    journal_entry_id: null,
    is_invoiceable: dispatched,
    created_at: "2026-12-14T09:00:00Z",
    updated_at: "2026-12-14T09:00:00Z",
  };
}

function createState(options: { shipped?: boolean } = {}): BulkState {
  const shipped = options.shipped ?? false;
  return {
    orders: [
      orderRow(SO_ACK_ID, "SO-20261205-001", 20, "2026-12-20"),
      orderRow(SO_FAIL_ID, "SO-20261205-002", 20, "2026-12-21"),
      orderRow(SO_ALLOC_ID, "SO-20261205-003", 30, "2026-12-18"),
      orderRow(SO_ALLOCATED_ID, "SO-20261205-004", 40, "2026-12-19"),
    ],
    shipments: [
      shipmentRow(SHP_1_ID, "SHP-20261214-001", SO_ACK_ID, shipped),
      shipmentRow(SHP_2_ID, "SHP-20261214-002", SO_FAIL_ID, shipped),
    ],
    requests: [],
    listRequests: { orders: 0, shipments: 0 },
  };
}

function summarize(results: BulkResultRow[]) {
  return {
    results,
    succeeded: results.filter((row) => row.outcome === "SUCCEEDED").length,
    failed: results.filter((row) => row.outcome === "FAILED").length,
    skipped: results.filter((row) => row.outcome === "SKIPPED").length,
  };
}

function recordBulk(
  route: Route,
  state: BulkState,
  path: string,
): MockRecord {
  const request = route.request();
  const body = (request.postDataJSON() ?? {}) as MockRecord;
  state.requests.push({
    path,
    body,
    idempotencyKey: request.headers()["idempotency-key"] ?? null,
  });
  return body;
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
    json(route, { status: "ok" }),
  );
}

async function mockListLookups(page: Page) {
  for (const pattern of [
    "**/api/v1/customers**",
    "**/api/v1/payment-terms**",
    "**/api/v1/warehouses**",
  ]) {
    await page.route(pattern, (route) => {
      if (route.request().method() === "GET") {
        return json(route, emptyPage());
      }
      return route.fallback();
    });
  }
}

async function mockSalesOrders(page: Page, state: BulkState) {
  await page.route("**/api/v1/sales-orders**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/v1\/sales-orders/, "") || "";
    const method = request.method();

    if (method === "POST" && path === "/bulk/acknowledge") {
      const body = recordBulk(
        route,
        state,
        "/api/v1/sales-orders/bulk/acknowledge",
      );
      const ids = Array.isArray(body.sales_order_ids)
        ? (body.sales_order_ids as string[])
        : [];
      const results: BulkResultRow[] = ids.map((id) => {
        const order = state.orders.find((row) => row.id === id);
        if (!order) {
          return {
            id,
            document_number: null,
            outcome: "FAILED",
            message: "SALES ORDER NOT FOUND.",
            created_document_numbers: [],
          };
        }
        if (id === SO_FAIL_ID) {
          return {
            id,
            document_number: String(order.document_number),
            outcome: "FAILED",
            message: "CREDIT LIMIT EXCEEDED.",
            created_document_numbers: [],
          };
        }
        order.status = 30;
        order.status_label = "ACKNOWLEDGED";
        return {
          id,
          document_number: String(order.document_number),
          outcome: "SUCCEEDED",
          message: null,
          created_document_numbers: [],
        };
      });
      return json(route, summarize(results));
    }

    if (method === "POST" && path === "/bulk/allocate") {
      const body = recordBulk(
        route,
        state,
        "/api/v1/sales-orders/bulk/allocate",
      );
      const ids = Array.isArray(body.sales_order_ids)
        ? (body.sales_order_ids as string[])
        : [];
      const results: BulkResultRow[] = ids.map((id) => {
        const order = state.orders.find((row) => row.id === id);
        if (!order) {
          return {
            id,
            document_number: null,
            outcome: "FAILED",
            message: "SALES ORDER NOT FOUND.",
            created_document_numbers: [],
          };
        }
        order.status = 40;
        order.status_label = "ALLOCATED";
        return {
          id,
          document_number: String(order.document_number),
          outcome: "SUCCEEDED",
          message: null,
          created_document_numbers: [],
        };
      });
      return json(route, summarize(results));
    }

    if (method === "POST" && path === "/bulk/create-shipments") {
      const body = recordBulk(
        route,
        state,
        "/api/v1/sales-orders/bulk/create-shipments",
      );
      const ids = Array.isArray(body.sales_order_ids)
        ? (body.sales_order_ids as string[])
        : [];
      const results: BulkResultRow[] = ids.map((id, index) => {
        const order = state.orders.find((row) => row.id === id);
        if (!order) {
          return {
            id,
            document_number: null,
            outcome: "FAILED",
            message: "SALES ORDER NOT FOUND.",
            created_document_numbers: [],
          };
        }
        return {
          id,
          document_number: String(order.document_number),
          outcome: "SUCCEEDED",
          message: null,
          created_document_numbers: [
            `SHP-BULK-${String(index + 1).padStart(3, "0")}`,
          ],
        };
      });
      return json(route, summarize(results));
    }

    if (method === "GET" && path === "") {
      state.listRequests.orders += 1;
      const statusParam = url.searchParams.get("status");
      const searchParam = url.searchParams.get("search")?.toLowerCase();
      let rows = state.orders;
      if (statusParam) {
        rows = rows.filter((row) => Number(row.status) === Number(statusParam));
      }
      if (searchParam) {
        rows = rows.filter((row) =>
          `${String(row.document_number)} ${String(row.customer_name ?? "")}`
            .toLowerCase()
            .includes(searchParam),
        );
      }
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("page_size") ?? "8");
      const paged = rows.slice(
        (pageNumber - 1) * pageSize,
        pageNumber * pageSize,
      );
      return json(route, {
        data: paged,
        pagination: {
          page: pageNumber,
          page_size: pageSize,
          total: rows.length,
          pages: Math.max(1, Math.ceil(rows.length / pageSize)),
        },
        summary: {
          open_so_count: rows.length,
          open_customer_count: 1,
          value_on_order: "120.00",
          overdue_count: 0,
        },
      });
    }

    const detail = /^\/([^/]+)$/.exec(path);
    if (method === "GET" && detail) {
      const order = state.orders.find((row) => row.id === detail[1]);
      if (!order) {
        return json(route, errorBody("Sales order not found.", "not_found"), 404);
      }
      return json(route, order, 200, `"${String(order.version)}"`);
    }

    return route.fallback();
  });
}

async function mockShipments(page: Page, state: BulkState) {
  await page.route("**/api/v1/shipments**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/v1\/shipments/, "") || "";
    const method = request.method();

    if (method === "POST" && path === "/bulk/dispatch") {
      const body = recordBulk(
        route,
        state,
        "/api/v1/shipments/bulk/dispatch",
      );
      const ids = Array.isArray(body.shipment_ids)
        ? (body.shipment_ids as string[])
        : [];
      const results: BulkResultRow[] = ids.map((id) => {
        const shipment = state.shipments.find((row) => row.id === id);
        if (!shipment) {
          return {
            id,
            document_number: null,
            outcome: "FAILED",
            message: "SHIPMENT NOT FOUND.",
            created_document_numbers: [],
          };
        }
        shipment.status = "DISPATCHED";
        shipment.is_invoiceable = true;
        shipment.dispatch_date = body.dispatch_date ?? null;
        shipment.carrier = body.carrier ?? null;
        shipment.tracking_number = body.tracking_number ?? null;
        return {
          id,
          document_number: String(shipment.document_number),
          outcome: "SUCCEEDED",
          message: null,
          created_document_numbers: [],
        };
      });
      return json(route, summarize(results));
    }

    if (method === "POST" && path === "/bulk/create-invoices") {
      const body = recordBulk(
        route,
        state,
        "/api/v1/shipments/bulk/create-invoices",
      );
      const ids = Array.isArray(body.shipment_ids)
        ? (body.shipment_ids as string[])
        : [];
      const results: BulkResultRow[] = ids.map((id, index) => {
        const shipment = state.shipments.find((row) => row.id === id);
        if (!shipment) {
          return {
            id,
            document_number: null,
            outcome: "FAILED",
            message: "SHIPMENT NOT FOUND.",
            created_document_numbers: [],
          };
        }
        if (index === 0) {
          shipment.is_invoiceable = false;
          return {
            id,
            document_number: String(shipment.document_number),
            outcome: "SUCCEEDED",
            message: null,
            created_document_numbers: ["SINV-20261217-001"],
          };
        }
        return {
          id,
          document_number: String(shipment.document_number),
          outcome: "SKIPPED",
          message: "NOTHING LEFT TO INVOICE.",
          created_document_numbers: [],
        };
      });
      return json(route, summarize(results));
    }

    if (method === "GET" && path === "") {
      state.listRequests.shipments += 1;
      const statusParam = url.searchParams.get("status");
      const searchParam = url.searchParams.get("search")?.toLowerCase();
      let rows = state.shipments;
      if (statusParam) {
        rows = rows.filter((row) => row.status === statusParam);
      }
      if (searchParam) {
        rows = rows.filter((row) =>
          `${String(row.document_number)} ${String(row.carrier ?? "")} ${String(row.tracking_number ?? "")}`
            .toLowerCase()
            .includes(searchParam),
        );
      }
      return json(route, {
        data: rows,
        pagination: { page: 1, page_size: 8, total: rows.length, pages: 1 },
      });
    }

    const detail = /^\/([^/]+)$/.exec(path);
    if (method === "GET" && detail) {
      const shipment = state.shipments.find((row) => row.id === detail[1]);
      if (!shipment) {
        return json(route, errorBody("Shipment not found.", "not_found"), 404);
      }
      return json(route, shipment, 200, `"${String(shipment.version)}"`);
    }

    return route.fallback();
  });
}

async function setup(
  page: Page,
  permissions: string[] = FULL_PERMISSIONS,
  options: { shipped?: boolean } = {},
) {
  const state = createState(options);
  await mockSession(page, permissions);
  await mockListLookups(page);
  await mockSalesOrders(page, state);
  await mockShipments(page, state);
  return state;
}

async function selectRow(page: Page, documentNumber: string) {
  const row = page.getByRole("row").filter({ hasText: documentNumber });
  await expect(row).toBeVisible();
  await row.locator('input[type="checkbox"]').check();
}

test("sales order list bulk acknowledge posts selected ids and reports mixed results", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/sales/sales-orders");

  await expect(
    page.getByRole("heading", { name: "SALES ORDERS", exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId("bulk-action-bar")).toHaveCount(0);

  await selectRow(page, "SO-20261205-001");
  await selectRow(page, "SO-20261205-002");
  const bar = page.getByTestId("bulk-action-bar");
  await expect(bar).toBeVisible();
  await expect(bar).toContainText("SELECTED [ 2 ]");
  await expect(page.getByTestId("bulk-action-acknowledge")).toBeVisible();
  await expect(page.getByTestId("bulk-action-allocate")).toBeVisible();
  await expect(page.getByTestId("bulk-action-create-shipments")).toBeVisible();

  await page.getByTestId("bulk-action-acknowledge").click();
  const confirm = page.getByRole("dialog");
  await expect(confirm).toContainText("ACKNOWLEDGE SALES ORDERS");
  await expect(confirm).toContainText("2 SELECTED ORDERS");
  await confirm.getByRole("button", { name: "[ ACKNOWLEDGE ]" }).click();

  const result = page.getByTestId("bulk-result-dialog");
  await expect(result).toBeVisible();
  await expect(page.getByTestId("bulk-result-summary")).toHaveText(
    "SUCCEEDED 1 · FAILED 1 · SKIPPED 0",
  );
  const successRow = page.getByTestId("bulk-result-row-0");
  await expect(successRow).toContainText("SO-20261205-001");
  await expect(successRow).toContainText("[ SUCCEEDED ]");
  const failedRow = page.getByTestId("bulk-result-row-1");
  await expect(failedRow).toContainText("SO-20261205-002");
  await expect(failedRow).toContainText("[ FAILED ]");
  await expect(failedRow).toContainText("CREDIT LIMIT EXCEEDED.");

  const call = state.requests.find(
    (entry) => entry.path === "/api/v1/sales-orders/bulk/acknowledge",
  );
  expect(call?.body).toEqual({
    sales_order_ids: [SO_ACK_ID, SO_FAIL_ID],
  });
  expect(call?.idempotencyKey).toBeTruthy();

  await expect(page.getByTestId("bulk-action-bar")).toHaveCount(0);
  await expect(
    page.getByRole("row").filter({ hasText: "SO-20261205-001" }),
  ).toContainText("[ ACKNOWLEDGED ]");

  await page.getByTestId("bulk-result-close").click();
  await expect(result).toBeHidden();

  // Selection clears when the filter changes, so hidden rows cannot be submitted.
  await selectRow(page, "SO-20261205-004");
  await expect(page.getByTestId("bulk-action-bar")).toContainText(
    "SELECTED [ 1 ]",
  );
  await page.locator("#so-list-search").fill("NO-SUCH-ORDER");
  await page.getByRole("button", { name: "[ APPLY ]" }).click();
  await expect(page.getByTestId("bulk-action-bar")).toHaveCount(0);
  await page.getByRole("button", { name: "[ RESET ]" }).click();
  await expect(
    page.getByRole("row").filter({ hasText: "SO-20261205-004" }),
  ).toBeVisible();
  await expect(page.getByTestId("bulk-action-bar")).toHaveCount(0);
});

test("sales order bulk actions are permission gated", async ({ page }) => {
  await setup(page, ACKNOWLEDGE_ONLY_PERMISSIONS);
  await page.goto("/sales/sales-orders");

  await selectRow(page, "SO-20261205-001");
  await expect(page.getByTestId("bulk-action-bar")).toBeVisible();
  await expect(page.getByTestId("bulk-action-acknowledge")).toBeVisible();
  await expect(page.getByTestId("bulk-action-allocate")).toHaveCount(0);
  await expect(page.getByTestId("bulk-action-create-shipments")).toHaveCount(0);
});

test("allocation worklist bulk allocate and create shipments call the bulk endpoints", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/sales/allocations");

  await expect(
    page.getByRole("heading", { name: "ALLOCATIONS", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("row").filter({ hasText: "SO-20261205-003" }),
  ).toContainText("[ ACKNOWLEDGED ]");

  await selectRow(page, "SO-20261205-003");
  await selectRow(page, "SO-20261205-004");
  const bar = page.getByTestId("bulk-action-bar");
  await expect(bar).toContainText("SELECTED [ 2 ]");
  await expect(page.getByTestId("bulk-action-acknowledge")).toHaveCount(0);

  await page.getByTestId("bulk-action-allocate").click();
  const confirm = page.getByRole("dialog");
  await expect(confirm).toContainText("ALLOCATE SALES ORDERS");
  await confirm.getByRole("button", { name: "[ ALLOCATE ]" }).click();

  const result = page.getByTestId("bulk-result-dialog");
  await expect(result).toBeVisible();
  await expect(page.getByTestId("bulk-result-summary")).toHaveText(
    "SUCCEEDED 2 · FAILED 0 · SKIPPED 0",
  );
  await expect(page.getByTestId("bulk-result-row-0")).toContainText(
    "SO-20261205-003",
  );
  const allocateCall = state.requests.find(
    (entry) => entry.path === "/api/v1/sales-orders/bulk/allocate",
  );
  expect(allocateCall?.body).toEqual({
    sales_order_ids: [SO_ALLOC_ID, SO_ALLOCATED_ID],
  });
  expect(allocateCall?.idempotencyKey).toBeTruthy();
  await expect(
    page.getByRole("row").filter({ hasText: "SO-20261205-003" }),
  ).toContainText("[ ALLOCATED ]");
  await page.getByTestId("bulk-result-close").click();
  await expect(result).toBeHidden();
  await expect(page.getByTestId("bulk-action-bar")).toHaveCount(0);

  await selectRow(page, "SO-20261205-003");
  await page.getByTestId("bulk-action-create-shipments").click();
  const confirmShip = page.getByRole("dialog");
  await expect(confirmShip).toContainText("CREATE SHIPMENTS");
  await confirmShip
    .getByRole("button", { name: "[ CREATE SHIPMENTS ]" })
    .click();
  await expect(result).toBeVisible();
  await expect(page.getByTestId("bulk-result-summary")).toHaveText(
    "SUCCEEDED 1 · FAILED 0 · SKIPPED 0",
  );
  await expect(page.getByTestId("bulk-result-row-0")).toContainText(
    "CREATED SHP-BULK-001",
  );
  const shipCall = state.requests.find(
    (entry) => entry.path === "/api/v1/sales-orders/bulk/create-shipments",
  );
  expect(shipCall?.body).toEqual({ sales_order_ids: [SO_ALLOC_ID] });
  expect(shipCall?.idempotencyKey).toBeTruthy();
});

test("shipment list bulk dispatch defaults date and sends shared dispatch values", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/sales/shipments");

  await expect(
    page.getByRole("heading", { name: "SHIPMENTS", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("row").filter({ hasText: "SHP-20261214-001" }),
  ).toContainText("[ PACKED ]");

  await selectRow(page, "SHP-20261214-001");
  await selectRow(page, "SHP-20261214-002");
  await expect(page.getByTestId("bulk-action-bar")).toContainText(
    "SELECTED [ 2 ]",
  );
  await page.getByTestId("bulk-action-dispatch").click();

  const dialog = page.getByTestId("bulk-dispatch-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("DISPATCH SHIPMENTS");
  await expect(page.getByTestId("bulk-dispatch-date")).toHaveValue(TODAY);
  await expect(page.getByTestId("bulk-dispatch-carrier")).toHaveValue("");
  await expect(page.getByTestId("bulk-dispatch-tracking")).toHaveValue("");

  await page.getByTestId("bulk-dispatch-date").fill("2026-12-18");
  await page.getByTestId("bulk-dispatch-carrier").fill("DHL Express");
  await page.getByTestId("bulk-dispatch-tracking").fill("TRK-9001");
  await page.getByTestId("bulk-dispatch-submit").click();

  const result = page.getByTestId("bulk-result-dialog");
  await expect(result).toBeVisible();
  await expect(page.getByTestId("bulk-result-summary")).toHaveText(
    "SUCCEEDED 2 · FAILED 0 · SKIPPED 0",
  );
  const call = state.requests.find(
    (entry) => entry.path === "/api/v1/shipments/bulk/dispatch",
  );
  expect(call?.body).toEqual({
    shipment_ids: [SHP_1_ID, SHP_2_ID],
    dispatch_date: "2026-12-18",
    carrier: "DHL Express",
    tracking_number: "TRK-9001",
  });
  expect(call?.idempotencyKey).toBeTruthy();

  await page.getByTestId("bulk-result-close").click();
  await expect(result).toBeHidden();
  await expect(page.getByTestId("bulk-action-bar")).toHaveCount(0);
  await expect(
    page.getByRole("row").filter({ hasText: "SHP-20261214-001" }),
  ).toContainText("[ DISPATCHED ]");
});

test("dispatch dialog sends blank optional fields and cleared date as null", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/sales/shipments");

  await selectRow(page, "SHP-20261214-001");
  await page.getByTestId("bulk-action-dispatch").click();
  const dialog = page.getByTestId("bulk-dispatch-dialog");
  await expect(dialog).toBeVisible();
  await page.getByTestId("bulk-dispatch-date").fill("");
  await page.getByTestId("bulk-dispatch-submit").click();

  await expect(page.getByTestId("bulk-result-dialog")).toBeVisible();
  const call = state.requests.find(
    (entry) => entry.path === "/api/v1/shipments/bulk/dispatch",
  );
  expect(call?.body).toEqual({
    shipment_ids: [SHP_1_ID],
    dispatch_date: null,
    carrier: null,
    tracking_number: null,
  });
});

test("shipment list bulk create invoice defaults document date and reports skipped rows", async ({ page }) => {
  const state = await setup(page, FULL_PERMISSIONS, { shipped: true });
  await page.goto("/sales/shipments");

  await expect(
    page.getByRole("row").filter({ hasText: "SHP-20261214-001" }),
  ).toContainText("[ DISPATCHED ]");

  await selectRow(page, "SHP-20261214-001");
  await selectRow(page, "SHP-20261214-002");
  await expect(page.getByTestId("bulk-action-bar")).toContainText(
    "SELECTED [ 2 ]",
  );
  await page.getByTestId("bulk-action-create-invoice").click();

  const dialog = page.getByTestId("bulk-invoice-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(
    "ONE INVOICE PER SELECTED DISPATCHED SHIPMENT",
  );
  await expect(page.getByTestId("bulk-invoice-date")).toHaveValue(TODAY);
  await page.getByTestId("bulk-invoice-submit").click();

  const result = page.getByTestId("bulk-result-dialog");
  await expect(result).toBeVisible();
  await expect(page.getByTestId("bulk-result-summary")).toHaveText(
    "SUCCEEDED 1 · FAILED 0 · SKIPPED 1",
  );
  const okRow = page.getByTestId("bulk-result-row-0");
  await expect(okRow).toContainText("SHP-20261214-001");
  await expect(okRow).toContainText("[ SUCCEEDED ]");
  await expect(okRow).toContainText("SINV-20261217-001");
  const skippedRow = page.getByTestId("bulk-result-row-1");
  await expect(skippedRow).toContainText("SHP-20261214-002");
  await expect(skippedRow).toContainText("[ SKIPPED ]");
  await expect(skippedRow).toContainText("NOTHING LEFT TO INVOICE.");

  const call = state.requests.find(
    (entry) => entry.path === "/api/v1/shipments/bulk/create-invoices",
  );
  expect(call?.body).toEqual({
    shipment_ids: [SHP_1_ID, SHP_2_ID],
    document_date: TODAY,
  });
  expect(call?.idempotencyKey).toBeTruthy();

  await page.getByTestId("bulk-result-close").click();
  await expect(result).toBeHidden();
  await expect(page.getByTestId("bulk-action-bar")).toHaveCount(0);
});
