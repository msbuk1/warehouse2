import { expect, test, type Page, type Route } from "@playwright/test";

/** Record inspector (feature 40, slice 4): the switch, the edge tab and the All data panel. */

const CUSTOMER_ID = "00000000-0000-0000-0000-000000000801";
const TERM_ID = "00000000-0000-0000-0000-000000000901";
const ORDER_ID = "00000000-0000-0000-0000-000000000c01";
const RECORD_PATH = `/api/v1/inspector/customer/${CUSTOMER_ID}`;

const REPORTING = [
  "dashboard:view",
  "identity:self",
  "partners:customer:view",
  "partners:customer:edit",
  "reports:query:view",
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

interface Mock {
  enabled: boolean;
  permissions: string[];
  preferences: unknown[];
  preferencesFail: boolean;
  recordRequests: number;
}

async function setUp(page: Page, options: Partial<Mock> = {}): Promise<Mock> {
  const mock: Mock = {
    enabled: true,
    permissions: REPORTING,
    preferences: [],
    preferencesFail: false,
    recordRequests: 0,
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
    if (path === `${RECORD_PATH}/related/sales_orders`) {
      return json(route, relatedPage(Number(url.searchParams.get("page"))));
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
    permissions: REPORTING.filter((code) => code !== "reports:query:view"),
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

test("a page without a record says what to open", async ({ page }) => {
  const mock = await setUp(page);
  await page.goto("/master-data/customers");
  await openTab(page).click();
  await expect(panel(page).getByText("No record on this page")).toBeVisible();
  expect(mock.recordRequests).toBe(0);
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
