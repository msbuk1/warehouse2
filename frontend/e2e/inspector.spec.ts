import { expect, test, type Page, type Route } from "@playwright/test";

/** Record inspector (feature 40): the switch, the edge tab, the panel and the Query popup. */

const CUSTOMER_ID = "00000000-0000-0000-0000-000000000801";
const TERM_ID = "00000000-0000-0000-0000-000000000901";
const ORDER_ID = "00000000-0000-0000-0000-000000000c01";
const RECEIPT_ID = "00000000-0000-0000-0000-0000000000b1";
const RECORD_PATH = `/api/v1/inspector/customer/${CUSTOMER_ID}`;

const REPORTING = [
  "dashboard:view",
  "identity:self",
  "partners:customer:view",
  "partners:customer:edit",
  "sales:order:view",
  "purchasing:order:view",
  "sales:invoice:view",
  "reports:query:view",
  "reports:query:run",
  "reports:query:save",
];

const CUSTOMER = {
  id: CUSTOMER_ID,
  code: "NOR-001",
  name: "Northwind Traders",
  is_active: true,
  payment_term_id: TERM_ID,
  credit_limit: "10000.00",
  currency: "GBP",
  vat_registration_number: null,
  tax_status: null,
  customer_group_id: null,
  credit_hold: false,
  email: "orders@northwind.example",
  phone: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
};

const field = (key: string, label: string, kind: string, value: unknown, link: unknown = null) => ({
  key,
  label,
  kind,
  access: "visible",
  content: { value, link },
});

const FIELDS = [
  field("id", "Customer ID", "id", CUSTOMER_ID),
  field("code", "Customer code", "text", "NOR-001"),
  field("name", "Customer name", "text", "Northwind Traders"),
  field("payment_term_id", "Payment terms", "id", TERM_ID, {
    table: "payment_term",
    code: "30D",
    name: "Net 30",
    can_open: true,
  }),
  field("vat_code_id", "Default VAT code", "id", ORDER_ID, {
    table: "vat_code",
    code: "STD",
    name: "Standard rate",
    can_open: false,
  }),
  field("credit_limit", "Credit limit", "money", "10000.0000"),
  field("credit_hold", "On credit hold", "boolean", false),
  field("phone", "Phone", "text", null),
  field("created_at", "Created", "timestamp", "2026-01-01T09:30:05.123456+00:00"),
  {
    key: "default_bank_account_id",
    label: "Default company bank account",
    kind: "id",
    access: "no_permission",
    content: null,
  },
  { key: "tax_status", label: "Tax status", kind: "text", access: "hidden", content: null },
];

const RECORD = {
  record_type: "customer",
  label: "Customer",
  id: CUSTOMER_ID,
  fields: FIELDS,
  related: [
    { key: "sales_orders", label: "Sales orders", count: 21 },
    { key: "shipments", label: "Shipments", count: 0 },
  ],
};

function relatedPage(page: number) {
  const numbers = Array.from({ length: 21 }, (_, index) => 21 - index);
  return {
    key: "sales_orders",
    label: "Sales orders",
    table: "sales_order",
    columns: [
      { key: "document_number", label: "Number", kind: "text" },
      { key: "status", label: "Status", kind: "status" },
      { key: "grand_total", label: "Total", kind: "money" },
    ],
    data: numbers.slice((page - 1) * 20, page * 20).map((number) => ({
      id: ORDER_ID,
      values: {
        document_number: { value: `SO-${number}`, link: null },
        status: { value: 60, link: null },
        grand_total: { value: "720.6000", link: null },
      },
    })),
    pagination: { page, page_size: 20, total: 21, pages: 2 },
  };
}

/** A receipt applied to the sales invoice, linked to the receipt's own page. */
const RECEIPT_ALLOCATIONS = {
  key: "receipt_allocations",
  label: "Receipts and credits applied",
  table: "payment_allocation",
  columns: [
    { key: "source_type", label: "Source", kind: "text" },
    { key: "payment_id", label: "Receipt", kind: "id" },
  ],
  data: [
    {
      id: "00000000-0000-0000-0000-0000000000a1",
      values: {
        source_type: { value: "CASH", link: null },
        payment_id: {
          value: RECEIPT_ID,
          link: { table: "payment", code: null, name: "RCT-4001", can_open: true },
        },
      },
    },
  ],
  pagination: { page: 1, page_size: 20, total: 1, pages: 1 },
};

/** The three document pages, each with its number and the query it starts on. */
const DOCUMENTS = [
  {
    type: "sales_order",
    page: `/sales/sales-orders/${ORDER_ID}`,
    api: `/api/v1/sales-orders/${ORDER_ID}`,
    number: "SO-1001",
    status: { stored: 30, shown: "Acknowledged" },
    party: field("customer_name", "Customer name on the order", "text", "Northwind Traders"),
    views: ["Sales order lines", "Sales invoice lines"],
    sql: "SELECT * FROM reporting_sales_order_lines WHERE sales_order_id = :record_id",
  },
  {
    type: "purchase_order",
    page: `/purchasing/purchase-orders/${ORDER_ID}`,
    api: `/api/v1/purchase-orders/${ORDER_ID}`,
    number: "PO-2001",
    status: { stored: 30, shown: "Confirmed" },
    party: field("supplier_name", "Supplier name on the order", "text", "Mill Supplies"),
    views: ["Purchase order lines", "Purchase invoice lines"],
    sql: "SELECT * FROM reporting_purchase_order_lines WHERE purchase_order_id = :record_id",
  },
  {
    type: "sales_invoice",
    page: `/sales/sales-invoices/${ORDER_ID}`,
    api: `/api/v1/sales-invoices/${ORDER_ID}`,
    number: "SI-3001",
    status: { stored: "PARTIALLY_PAID", shown: "Partially paid" },
    party: field("customer_name", "Customer name on the invoice", "text", "Northwind Traders"),
    // Purchase invoice lines also have an invoice_id, but never this invoice's.
    views: ["Sales invoice lines", "Settlement allocations"],
    sql: "SELECT * FROM reporting_sales_invoice_lines WHERE invoice_id = :record_id",
  },
];

const documentRecord = ({ type, number, status, party }: (typeof DOCUMENTS)[number]) => ({
  record_type: type,
  label: sentence(type),
  id: ORDER_ID,
  fields: [
    field("document_number", "Number", "text", number),
    field("status", "Status", "status", status.stored),
    party,
    field("exchange_rate", "Exchange rate", "rate", "1.171500000000"),
  ],
  related: [
    { key: "lines", label: "Lines", count: 2 },
    ...(type === "sales_invoice"
      ? [{ key: "receipt_allocations", label: RECEIPT_ALLOCATIONS.label, count: 1 }]
      : []),
  ],
});

const sentence = (type: string) => type.replace("_", " ").replace(/^./, (c) => c.toUpperCase());

interface Mock {
  enabled: boolean;
  permissions: string[];
  preferences: unknown[];
  preferencesFail: boolean;
  recordRequests: number;
  configured: boolean;
  runs: Record<string, unknown>[];
  exports: unknown[];
  saves: unknown[];
}

/** A reporting view as the schema request describes it. */
const view = (name: string, ...columns: string[]) => ({
  name,
  columns: columns.map((column) => ({
    name: column,
    category: "text",
    data_type: "text",
    is_key: column.endsWith("_id"),
  })),
});

const VIEWS = [
  view("reporting_allocations", "allocation_id", "party_id", "sales_invoice_id", "amount"),
  view("reporting_stock_balances", "product_id", "on_hand"),
  view("reporting_sales_order_lines", "sales_order_id", "customer_id", "product_id"),
  view("reporting_customers", "customer_id", "customer_code", "credit_limit"),
  view("reporting_purchase_order_lines", "purchase_order_id", "supplier_id", "product_id"),
  view("reporting_purchase_invoice_lines", "invoice_id", "purchase_order_id", "supplier_id"),
  view("reporting_sales_invoice_lines", "invoice_id", "sales_order_id", "customer_id"),
];

async function setUp(page: Pick<Page, "route">, options: Partial<Mock> = {}): Promise<Mock> {
  const mock: Mock = {
    enabled: true,
    permissions: REPORTING,
    preferences: [],
    preferencesFail: false,
    recordRequests: 0,
    configured: true,
    runs: [],
    exports: [],
    saves: [],
    ...options,
  };
  const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({
      status,
      contentType: "application/json",
      headers: { ETag: '"1"' },
      body: JSON.stringify(body),
    });
  const session = () => ({
    status: "authenticated",
    user: {
      id: "00000000-0000-0000-0000-000000000001",
      login: "sample.user",
      display_name: "Sample User",
      role: "REPORTING",
      roles: ["REPORTING"],
      permissions: mock.permissions,
      explicit_permissions: [],
      location_scope: null,
      theme: "standard",
      theme_mode: "light",
      density: "comfy",
      inspector_enabled: mock.enabled,
      break_glass: [],
      reauthenticated_until: null,
    },
  });
  await page.route("**/api/v1/**", (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/v1/auth/session") return json(route, session());
    if (path === "/api/v1/labels/languages") return json(route, []);
    if (path === "/api/v1/auth/preferences") {
      const body = route.request().postDataJSON() as { inspector_enabled?: boolean };
      mock.preferences.push(body);
      if (mock.preferencesFail) {
        return json(route, { error: { code: "internal_error", message: "Failed." } }, 500);
      }
      mock.enabled = body.inspector_enabled ?? mock.enabled;
      return json(route, session());
    }
    if (path === "/api/v1/health") {
      return json(route, { status: "ok", service: "x", version: "1", environment: "test" });
    }
    if (path === `/api/v1/customers/${CUSTOMER_ID}`) return json(route, CUSTOMER);
    if (path === RECORD_PATH) {
      mock.recordRequests += 1;
      return json(route, RECORD);
    }
    for (const document of DOCUMENTS) {
      if (path === `/api/v1/inspector/${document.type}/${ORDER_ID}`) {
        return json(route, documentRecord(document));
      }
      // The inspector reads the address, so the page itself can stay empty here.
      if (path === document.api) {
        return json(route, { error: { code: "not_found", message: "Not found." } }, 404);
      }
    }
    if (path === "/api/v1/reports/query/schema") {
      const limits = { default_limit: 1000, max_limit: 5000, timeout_ms: 30000 };
      return json(route, { views: VIEWS, limits, configured: mock.configured });
    }
    if (path === "/api/v1/reports/query/run") {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      mock.runs.push(body);
      if (String(body.sql).includes("app_user")) {
        const message = "Only approved reporting views can be queried.";
        const details = { error_code: "UNAPPROVED_RELATION" };
        return json(route, { error: { code: "unprocessable", message, details } }, 422);
      }
      return json(route, {
        run_id: "run-1",
        mode: "RAW",
        outcome: "SUCCEEDED",
        columns: ["customer_code", "credit_limit"],
        rows: [{ customer_code: "NOR-001", credit_limit: "10000.0000" }],
        truncated: true,
        row_count: 1,
        duration_ms: 4,
      });
    }
    if (path === "/api/v1/reports/query/export") {
      mock.exports.push(route.request().postDataJSON());
      return json(route, { export_id: "export-1", job_id: "job-1", status: "QUEUED" }, 202);
    }
    if (path === "/api/v1/reports/exports/export-1") {
      return json(route, { id: "export-1", status: "SUCCEEDED", rows: 1, progress: 100 });
    }
    if (path === "/api/v1/reports/query/saved" && route.request().method() === "POST") {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      mock.saves.push(body);
      return json(route, { id: "saved-1", name: body.name }, 201);
    }
    if (/^\/api\/v1\/reports\/query\/(saved|runs)$/.test(path)) return json(route, []);
    if (path === `${RECORD_PATH}/related/sales_orders`) {
      return json(route, relatedPage(Number(url.searchParams.get("page"))));
    }
    if (path === `/api/v1/inspector/sales_invoice/${ORDER_ID}/related/receipt_allocations`) {
      return json(route, RECEIPT_ALLOCATIONS);
    }
    return json(route, {
      data: [],
      pagination: { page: 1, page_size: 20, total: 0, pages: 0 },
    });
  });
  return mock;
}

const openTab = (page: Page) => page.getByRole("button", { name: "Open record inspector" });
const panel = (page: Page) => page.locator("#inspector-panel");

async function openPanel(page: Page) {
  await page.goto(`/master-data/customers/${CUSTOMER_ID}`);
  await expect(page.locator("#customer-name")).toHaveValue("Northwind Traders");
  await openTab(page).click();
  await expect(panel(page).getByRole("heading", { name: "NOR-001" })).toBeVisible();
}

test("INS-01 the switch is only for people with the Reporting role", async ({ page }) => {
  await setUp(page, {
    enabled: false,
    permissions: REPORTING.filter((code) => !code.startsWith("reports:")),
  });
  await page.goto("/profile");
  await expect(page.getByRole("heading", { name: "Theme" })).toBeVisible();
  await expect(page.getByRole("switch")).toHaveCount(0);
});

test("INS-02 the switch adds and removes the tab at once", async ({ page }) => {
  const mock = await setUp(page, { enabled: false });
  const scripts: string[] = [];
  page.on("request", (request) => scripts.push(request.url()));
  await page.goto("/profile");
  const control = page.getByRole("switch", { name: "Record inspector" });
  await expect(control).toHaveAttribute("aria-checked", "false");
  await expect(openTab(page)).toHaveCount(0);
  expect(scripts.filter((url) => url.includes("/features/inspector/"))).toEqual([]);

  await control.click();
  await expect(openTab(page)).toBeVisible();
  await expect(control).toHaveAttribute("aria-checked", "true");
  await control.click();
  await expect(openTab(page)).toHaveCount(0);
  expect(mock.preferences).toEqual([{ inspector_enabled: true }, { inspector_enabled: false }]);
});

test("INS-02 a setting that cannot be saved does not change", async ({ page }) => {
  await setUp(page, { enabled: false, preferencesFail: true });
  await page.goto("/profile");
  await page.getByRole("switch").click();
  await expect(page.getByText("could not be saved, so it has not changed")).toBeVisible();
  await expect(page.getByRole("switch")).toHaveAttribute("aria-checked", "false");
  await expect(openTab(page)).toHaveCount(0);
});

test("INS-05 every field shows, with withheld fields named only", async ({ page }) => {
  await setUp(page);
  await openPanel(page);
  const row = (key: string) => panel(page).locator(`[data-field="${key}"]`);
  await expect(panel(page).locator("[data-field]")).toHaveCount(FIELDS.length);
  await expect(row("credit_limit")).toContainText("10000.0000");
  await expect(row("credit_hold")).toContainText("No");
  await expect(row("phone")).toContainText("Empty");
  await expect(row("created_at")).toContainText("2026-01-01 09:30:05 UTC");
  await expect(row("default_bank_account_id")).toContainText("No permission");
  await expect(row("tax_status")).toContainText("Hidden");
  await expect(row("tax_status").getByRole("button")).toHaveCount(0);
  await expect(row("payment_term_id").getByRole("link", { name: "30D · Net 30" })).toHaveAttribute(
    "href",
    `/master-data/payment-terms/${TERM_ID}`,
  );
  // This user may not open VAT codes, so the name is plain text.
  await expect(row("vat_code_id")).toContainText("STD · Standard rate");
  await expect(row("vat_code_id").getByRole("link")).toHaveCount(0);
});

test("the filter, hide empty and copy work", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await setUp(page);
  await openPanel(page);
  const rows = panel(page).locator("[data-field]");
  const search = panel(page).getByRole("searchbox");

  await search.fill("net 30");
  await expect(rows).toHaveCount(1);
  await expect(panel(page).getByText("1 of 11 fields")).toBeVisible();
  await search.fill("hidden");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Tax status");
  await search.fill("no permission");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Default company bank account");
  await search.fill("nothing like this");
  await expect(panel(page).getByText("No fields match")).toBeVisible();
  await search.fill("");
  await panel(page).getByRole("checkbox", { name: "Hide empty fields" }).check();
  await expect(rows).toHaveCount(FIELDS.length - 1);

  await panel(page).getByRole("button", { name: "Copy Customer ID" }).click();
  await expect(page.getByText("Customer ID copied.")).toBeVisible();
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  expect(await clipboard()).toBe(CUSTOMER_ID);
  // Every value copies as it is shown.
  for (const [label, text] of [
    ["Payment terms", "30D · Net 30"],
    ["On credit hold", "No"],
    ["Credit limit", "10000.0000"],
    ["Created", "2026-01-01 09:30:05 UTC"],
  ]) {
    await panel(page).getByRole("button", { name: `Copy ${label}`, exact: true }).click();
    await expect(page.getByText(`${label} copied.`)).toBeVisible();
    expect(await clipboard()).toBe(text);
  }
});

test("INS-03 related records open in pages and link to their own page", async ({ page }) => {
  await setUp(page);
  await openPanel(page);
  await panel(page).getByRole("button", { name: "Related records" }).click();
  await expect(panel(page).getByRole("button", { name: /Shipments/ })).toBeDisabled();
  await panel(page).getByRole("button", { name: /Sales orders/ }).click();
  await expect(panel(page).getByRole("link", { name: "SO-21", exact: true })).toHaveAttribute(
    "href",
    `/sales/sales-orders/${ORDER_ID}`,
  );
  await expect(panel(page).getByText("Shipped").first()).toBeVisible();
  await panel(page).getByRole("button", { name: "Next" }).click();
  await expect(panel(page).getByRole("link")).toHaveText(["SO-1"]);
});

test("INS-04 opening the panel keeps unsaved edits and says so", async ({ page }) => {
  await setUp(page);
  await page.goto(`/master-data/customers/${CUSTOMER_ID}`);
  const name = page.locator("#customer-name");
  await expect(name).toHaveValue("Northwind Traders");
  await name.fill("Edited name");
  await openTab(page).click();
  await expect(panel(page).getByText("This page has unsaved changes")).toBeVisible();
  await expect(panel(page).locator('[data-field="name"]')).toContainText("Northwind Traders");
  const link = panel(page).getByRole("link", { name: /30D/ });
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await page.keyboard.press("Escape");
  await expect(name).toHaveValue("Edited name");
});

test("the panel works from the keyboard", async ({ page }) => {
  await setUp(page);
  await page.goto(`/master-data/customers/${CUSTOMER_ID}`);
  await openTab(page).focus();
  await page.keyboard.press("Enter");
  await expect(panel(page).getByRole("heading", { level: 2 })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(panel(page).getByRole("button", { name: "Refresh" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(openTab(page)).toBeFocused();

  await openTab(page).click();
  await panel(page).getByRole("button", { name: "Close" }).click();
  await expect(openTab(page)).toBeFocused();
});

const popup = (page: Page) => page.getByRole("dialog", { name: /^Query/ });

async function openQuery(page: Page) {
  await openPanel(page);
  await panel(page).getByRole("button", { name: "Query" }).click();
  await expect(popup(page).getByRole("heading", { name: "Query NOR-001" })).toBeVisible();
}

test("INS-06 the popup starts on the record and runs through Query Writer", async ({ page }) => {
  const mock = await setUp(page);
  await openQuery(page);
  const views = popup(page).getByRole("navigation").getByRole("button");
  // Only views that hold the customer's ID, its own view first.
  await expect(views.locator("code")).toHaveText([
    "reporting_customers",
    "reporting_allocations",
    "reporting_sales_order_lines",
    "reporting_sales_invoice_lines",
  ]);
  await expect(popup(page).getByLabel(":record_id")).toHaveValue(CUSTOMER_ID);

  await popup(page).getByLabel("Row limit").fill("10");
  await popup(page).getByRole("button", { name: "Run" }).click();
  await expect(popup(page).getByRole("table")).toContainText("10000.0000");
  await expect(popup(page).getByText("Only the first 1 row is shown.")).toBeVisible();
  expect(mock.runs).toEqual([
    {
      mode: "RAW",
      sql: "SELECT * FROM reporting_customers\nWHERE customer_id = :record_id",
      params: { record_id: CUSTOMER_ID },
      limit: 10,
      saved_query_id: null,
    },
  ]);

  await popup(page).getByRole("button", { name: "Export to CSV" }).click();
  await expect(popup(page).getByText("Export ready")).toBeVisible();
  expect(mock.exports).toEqual([
    { mode: "RAW", sql: mock.runs[0].sql, params: { record_id: CUSTOMER_ID } },
  ]);

  await views.filter({ hasText: "reporting_allocations" }).click();
  await expect(popup(page).getByLabel("SQL query")).toContainText("WHERE party_id = :record_id");
});

test("INS-06 a refused query shows the server's reason", async ({ page }) => {
  await setUp(page);
  await openQuery(page);
  await popup(page).getByLabel("SQL query").fill("SELECT * FROM app_user");
  await popup(page).getByRole("button", { name: "Run" }).click();
  await expect(popup(page).getByRole("alert")).toContainText("UNAPPROVED_RELATION");
  await expect(popup(page).getByRole("button", { name: "Export to CSV" })).toBeDisabled();
});

test("the editor suggests names, and Escape closes one layer at a time", async ({ page }) => {
  await setUp(page);
  await openQuery(page);
  const editor = popup(page).getByLabel("SQL query");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("SELECT * FROM reporting_cu");
  const suggestions = page.locator(".cm-tooltip-autocomplete");
  await expect(suggestions).toContainText("reporting_customers");
  await page.keyboard.type("stomers WHERE credit");
  await expect(editor.locator(".cm-line")).toHaveText("SELECT * FROM reporting_customers WHERE credit");
  await expect(suggestions).toContainText("credit_limit");
  await page.keyboard.press("Escape");
  await expect(suggestions).toHaveCount(0);
  await expect(popup(page)).toBeVisible();
  // Tab leaves the editor.
  await page.keyboard.press("Tab");
  await expect(editor).not.toBeFocused();

  await page.keyboard.press("Escape");
  await expect(popup(page)).toHaveCount(0);
  await expect(panel(page).getByRole("button", { name: "Query" })).toBeFocused();
  // What was written is still there.
  await page.keyboard.press("Enter");
  await expect(popup(page).getByLabel("SQL query")).toContainText("reporting_cu");
});

test("a query can be saved, and opened in Query Writer in a new tab", async ({ page, context }) => {
  // On the context, so the new tab gets the same replies.
  const mock = await setUp(context);
  await openQuery(page);
  await popup(page).getByRole("button", { name: "Save" }).click();
  await popup(page).getByLabel("Query name").fill("One customer");
  await page.keyboard.press("Enter");
  await expect(popup(page).getByText("Saved as “One customer”")).toBeVisible();
  const sql = "SELECT * FROM reporting_customers\nWHERE customer_id = :record_id";
  expect(mock.saves).toEqual([{ name: "One customer", mode: "RAW", sql_text: sql }]);

  const opened = context.waitForEvent("page");
  await popup(page).getByRole("button", { name: "Open in Query Writer" }).click();
  const tab = await opened;
  await expect(tab.getByLabel("Raw SQL query")).toContainText("customer_id = :record_id");
  await expect(tab.getByTestId("qw-param-record_id")).toHaveValue(CUSTOMER_ID);
  await expect(popup(page)).toBeVisible();
});

test("a page without a record opens the popup with every view", async ({ page }) => {
  const mock = await setUp(page);
  await page.goto("/master-data/customers");
  await openTab(page).click();
  await expect(popup(page).getByRole("navigation").getByRole("button")).toHaveCount(VIEWS.length);
  await popup(page).getByRole("button", { name: "Run" }).click();
  await expect(popup(page).getByRole("alert")).toContainText("Choose a view");
  await popup(page).getByRole("button", { name: /reporting_stock_balances/ }).click();
  await popup(page).getByRole("button", { name: "Run" }).click();
  await expect(popup(page).getByRole("table")).toBeVisible();
  expect(mock.runs.map((run) => run.sql)).toEqual(["SELECT * FROM reporting_stock_balances"]);
  expect(mock.recordRequests).toBe(0);
});

test("without the reporting login the popup says so and the panel still works", async ({ page }) => {
  await setUp(page, { configured: false });
  await openPanel(page);
  await panel(page).getByRole("button", { name: "Query" }).click();
  await expect(popup(page).getByRole("alert")).toContainText("Queries are not set up");
  await popup(page).getByRole("button", { name: "Close query" }).click();
  await expect(panel(page).locator("[data-field]")).toHaveCount(FIELDS.length);
});

test("the tab covers no control, fits the screen and does not print", async ({ page }) => {
  await setUp(page);
  await page.goto(`/master-data/customers/${CUSTOMER_ID}`);
  await expect(openTab(page)).toBeVisible();
  const layout = await page.evaluate(() => {
    const tab = document.querySelector(".inspector-tab")!.getBoundingClientRect();
    const covered = [...document.querySelectorAll("#main :is(a, button, input, select, textarea)")]
      .map((element) => element.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.right > tab.left).length;
    return { covered, sideways: document.documentElement.scrollWidth > window.innerWidth };
  });
  expect(layout).toEqual({ covered: 0, sideways: false });

  await openTab(page).click();
  const box = await panel(page).boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(30);
  await page.emulateMedia({ media: "print" });
  await expect(page.locator(".inspector-tab")).toBeHidden();
  await expect(panel(page)).toBeHidden();
});

for (const document of DOCUMENTS) {
  test(`INS-03 the ${document.type} page has its own panel and query`, async ({ page }) => {
    const mock = await setUp(page);
    await page.goto(document.page);
    await openTab(page).click();
    await expect(panel(page).getByRole("heading", { name: document.number })).toBeVisible();
    await expect(panel(page).locator("header")).toContainText(String(document.party.content.value));
    await expect(panel(page).locator('[data-field="status"]')).toContainText(
      document.status.shown,
    );
    await panel(page).getByRole("searchbox").fill(document.status.shown);
    await expect(panel(page).locator("[data-field]")).toHaveCount(1);

    await panel(page).getByRole("button", { name: "Query" }).click();
    const views = popup(page).getByRole("navigation").getByRole("button");
    await expect(views).toHaveCount(document.views.length);
    for (const [index, title] of document.views.entries()) {
      await expect(views.nth(index)).toContainText(title);
    }
    await popup(page).getByRole("button", { name: "Run" }).click();
    await expect(popup(page).getByRole("table")).toBeVisible();
    expect(String(mock.runs[0].sql).replace(/\s+/g, " ")).toBe(document.sql);
    expect(mock.runs[0].params).toEqual({ record_id: ORDER_ID });
  });
}

test("INS-06 the settlements query finds an invoice or a credit note", async ({ page }) => {
  const mock = await setUp(page);
  await page.goto(`/sales/sales-invoices/${ORDER_ID}`);
  await openTab(page).click();
  await panel(page).getByRole("button", { name: "Query" }).click();
  await popup(page).getByRole("button", { name: "Settlement allocations" }).click();
  await popup(page).getByRole("button", { name: "Run" }).click();
  await expect(popup(page).getByRole("table")).toBeVisible();
  // An applied credit note is the allocation itself, not its sales_invoice_id.
  expect(String(mock.runs[0].sql).replace(/\s+/g, " ")).toBe(
    "SELECT * FROM reporting_allocations " +
      "WHERE sales_invoice_id = :record_id OR allocation_id = :record_id",
  );
  expect(mock.runs[0].params).toEqual({ record_id: ORDER_ID });
});

test("INS-03 a receipt applied to an invoice links to the receipt", async ({ page }) => {
  await setUp(page);
  await page.goto(`/sales/sales-invoices/${ORDER_ID}`);
  await openTab(page).click();
  await panel(page).getByRole("button", { name: "Related records" }).click();
  await panel(page).getByRole("button", { name: RECEIPT_ALLOCATIONS.label }).click();
  await expect(panel(page).getByRole("link", { name: "RCT-4001" })).toHaveAttribute(
    "href",
    `/sales/customer-receipts/${RECEIPT_ID}`,
  );
});
