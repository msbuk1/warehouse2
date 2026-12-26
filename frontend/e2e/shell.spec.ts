import { expect, test, type Page } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const HEALTH_PAYLOAD = {
  status: "ok",
  service: "Warehouse 2 API",
  version: "9.9.9-mock",
  environment: "test",
};

const ADMIN_PERMISSIONS = [
  "dashboard:view",
  "identity:self",
  "audit:view",
  "identity:users:view",
  "identity:users:manage",
  "identity:roles:view",
  "identity:roles:manage",
  "identity:permissions:view",
  "identity:grants:manage",
  "identity:mfa:reset",
  "identity:sessions:manage",
  "identity:break_glass:request",
  "identity:break_glass:view",
  "approvals:view",
  "approvals:decide",
  "approvals:request",
  "approvals:thresholds:manage",
  "purchasing:order:create",
  "purchasing:order:approve",
  "sales:order:create",
  "sales:order:approve",
  "accounting:journal:post",
  "finance:receipt:view",
  "finance:receipt:post",
  "reports:view",
];

const ADMIN_USER: AuthUser = {
  id: "00000000-0000-0000-0000-000000000001",
  login: "MSBUK1",
  displayName: "MSBUK1",
  role: "ADMINISTRATOR",
  roles: ["ADMINISTRATOR"],
  permissions: ADMIN_PERMISSIONS,
  explicitPermissions: [],
  locationScope: null,
  theme: "cobalt",
  themeMode: "dark",
  breakGlass: [],
  reauthenticatedUntil: null,
};

interface ThemeTokens {
  screen: string;
  screenDeep: string;
  ink: string;
  primary: string;
}

interface ThemeCase {
  theme: string;
  label: string;
  light: ThemeTokens;
  dark: ThemeTokens;
}

// Expected values are copied from the token blocks in `src/styles/globals.css`.
const COBALT_THEME: ThemeCase = {
  theme: "cobalt",
  label: "COBALT",
  light: {
    screen: "#f4f4f4",
    screenDeep: "#e0e0e0",
    ink: "#161616",
    primary: "#0043ce",
  },
  dark: {
    screen: "#161616",
    screenDeep: "#000000",
    ink: "#f4f4f4",
    primary: "#78a9ff",
  },
};

const PETROL_THEME: ThemeCase = {
  theme: "petrol",
  label: "PETROL",
  light: {
    screen: "#f7f3f2",
    screenDeep: "#e5e0df",
    ink: "#171414",
    primary: "#005d5d",
  },
  dark: {
    screen: "#171414",
    screenDeep: "#000000",
    ink: "#f7f3f2",
    primary: "#3ddbd9",
  },
};

const THEME_CASES: ThemeCase[] = [COBALT_THEME, PETROL_THEME];

const LIMITED_USER: AuthUser = {
  ...ADMIN_USER,
  id: "00000000-0000-0000-0000-000000000002",
  login: "NOACCESS",
  displayName: "NOACCESS",
  role: "NO ROLE",
  roles: [],
  permissions: ["reports:view"],
  theme: "petrol",
  themeMode: "light",
};

const NULL_PREFERENCE_USER: AuthUser = {
  ...ADMIN_USER,
  id: "00000000-0000-0000-0000-000000000003",
  login: "NULLPREF",
  displayName: "NULLPREF",
  role: "DASHBOARD",
  roles: [],
  permissions: ["dashboard:view"],
  explicitPermissions: [],
  theme: null,
  themeMode: null,
};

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

function authenticated(user: AuthUser) {
  return { status: "authenticated", user: wireUser(user) };
}

function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(message.text());
    }
  });
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  return errors;
}

async function mockHealth(page: Page) {
  await page.route("**/api/v1/health", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(HEALTH_PAYLOAD),
    }),
  );
}

// Feature 21: the dashboard read model. Full sections so the KPI strip
// renders its four tiles (the palette tests read their hues).
async function mockDashboard(page: Page) {
  await page.route("**/api/v1/reports/dashboard", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        sections: {
          cash_at_bank: {
            total: "12345.00",
            per_account: [],
            note: "Sum of posted GL balances, one row per GL account.",
          },
          ar_overdue: {
            current: "100.00",
            days_1_30: "750.00",
            days_31_60: "0.00",
            days_61_90: "0.00",
            days_91_120: "0.00",
            over_120: "0.00",
            total: "850.00",
            total_overdue: "750.00",
          },
          ap_due_30d: {
            amount: "300.00",
            current: "100.00",
            days_1_30: "200.00",
            null_due_count: 0,
          },
          aged_summary: {
            current: "100.00",
            days_1_30: "750.00",
            days_31_60: "0.00",
            days_61_90: "0.00",
            days_91_120: "0.00",
            over_120: "0.00",
            total: "850.00",
          },
          stock_valuation: { total: "185058.80", negative_total: "0.00" },
          stock_by_category: [{ category_name: "DRIVES", value: "85250.00" }],
          receipts_by_week: [
            { week_start: "2026-12-15", quantity: "710" },
          ],
          reorder_watch: [],
          open_orders: { purchase_orders_open: 7, sales_orders_open: 3 },
        },
        meta: {
          financial_included: true,
          operational_included: true,
          generated_at: "2026-12-15T10:00:00Z",
          as_of: "2026-12-15",
        },
      }),
    }),
  );
}

async function mockAuthenticated(page: Page, user: AuthUser = ADMIN_USER) {
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(authenticated(user)),
    }),
  );
  await page.route("**/api/v1/auth/preferences", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(authenticated(user)),
    }),
  );
  await page.route("**/api/v1/auth/sign-out", (route) =>
    route.fulfill({ status: 204, body: "" }),
  );
}

function normalizeToken(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

async function readThemeSnapshot(page: Page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const styles = getComputedStyle(root);
    return {
      theme: root.getAttribute("data-theme"),
      dark: root.classList.contains("dark"),
      screen: styles.getPropertyValue("--screen"),
      ink: styles.getPropertyValue("--ink"),
      primary: styles.getPropertyValue("--primary"),
    };
  });
}

async function expectDocumentedTheme(
  page: Page,
  palette: ThemeCase,
  mode: "light" | "dark",
) {
  const expected = palette[mode];
  await expect(page.locator("html")).toHaveAttribute("data-theme", palette.theme);
  await expect.poll(async () => (await readThemeSnapshot(page)).dark).toBe(mode === "dark");

  const snapshot = await readThemeSnapshot(page);
  expect(normalizeToken(snapshot.screen)).toBe(normalizeToken(expected.screen));
  expect(normalizeToken(snapshot.ink)).toBe(normalizeToken(expected.ink));
  expect(normalizeToken(snapshot.primary)).toBe(normalizeToken(expected.primary));

  // The sidebar sits on the normal screen-deep surface in both modes;
  // only the top bar and status bar keep the dark chrome.
  const sidebarBackground = await page.evaluate(() => {
    const sidebar = document.querySelector(".sidebar");
    return sidebar ? getComputedStyle(sidebar).backgroundColor : "";
  });
  const deep = parseInt(expected.screenDeep.slice(1), 16);
  expect(sidebarBackground).toBe(
    `rgb(${(deep >> 16) & 255}, ${(deep >> 8) & 255}, ${deep & 255})`,
  );
}

async function kpiBackgroundColors(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const cells = Array.from(
      document.querySelectorAll<HTMLElement>(
        ".kpi.is-primary, .kpi.is-info, .kpi.is-warn, .kpi.is-success",
      ),
    );
    return cells.map((cell) => getComputedStyle(cell).backgroundColor);
  });
}

async function openDrawerIfNeeded(page: Page) {
  const width = page.viewportSize()?.width ?? 0;
  if (width <= 980) {
    await page.getByRole("button", { name: "Open navigation" }).click();
    await expect(page.locator("#sidebar")).toBeVisible();
  }
}

test.beforeEach(async ({ page }) => {
  await mockHealth(page);
  await mockAuthenticated(page);
  await mockDashboard(page);
});

test("shell renders the frame, navigation and page furniture", async ({ page }) => {
  const errors = watchConsole(page);
  await page.goto("/");

  await expect(page).toHaveTitle(/Warehouse 2/);
  await expect(page.getByRole("heading", { name: "DASHBOARD" })).toBeVisible();
  await expect(page.locator("#sidebar")).toBeAttached();
  await expect(page.locator(".kpi")).toHaveCount(4);
  await expect(page.getByText("REORDER WATCH")).toBeVisible();
  await expect(page.getByText("SYSTEM LINK")).toBeVisible();

  const width = page.viewportSize()?.width ?? 0;
  const topbar = await page.locator(".topbar").boundingBox();
  expect(topbar).not.toBeNull();
  if (width > 980) {
    expect(Math.round(topbar?.height ?? 0)).toBe(58);
  } else {
    expect(topbar?.height ?? 0).toBeGreaterThanOrEqual(58);
  }

  const statusbar = await page.locator(".statusbar").boundingBox();
  expect(statusbar).not.toBeNull();
  expect(statusbar?.height ?? 0).toBeGreaterThanOrEqual(37);

  const shell = await page.locator(".shell").boundingBox();
  expect(shell).not.toBeNull();
  expect(shell?.width ?? 0).toBeLessThanOrEqual(1500);

  if (width > 980) {
    const sidebar = await page.locator("#sidebar").boundingBox();
    expect(sidebar).not.toBeNull();
    expect(Math.round(sidebar?.width ?? 0)).toBe(232);
  } else {
    await expect(page.getByRole("button", { name: "Open navigation" })).toBeVisible();
  }

  if (width > 1180) {
    await expect(page.getByRole("button", { name: /MSBUK1/ })).toBeVisible();
  } else {
    await expect(page.locator(".topbar-user")).toBeHidden();
  }

  expect(errors).toEqual([]);
});

test("navigation is a single-open accordion and starts closed", async ({ page }) => {
  const errors = watchConsole(page);
  await page.goto("/");
  await openDrawerIfNeeded(page);

  const parents = page.locator(".nav-parent");
  await expect(parents).toHaveCount(10);
  for (let index = 0; index < 10; index += 1) {
    await expect(parents.nth(index)).toHaveAttribute("aria-expanded", "false");
  }

  const overview = page.getByRole("button", { name: "OVERVIEW" });
  await expect(overview).toHaveAttribute("aria-expanded", "false");
  await expect(overview.locator(".nav-dot")).toBeVisible();

  await overview.click();
  await expect(overview).toHaveAttribute("aria-expanded", "true");
  await expect(
    page.locator("#nav-panel-overview .nav-link").filter({ hasText: "Dashboard" }),
  ).toHaveAttribute("href", "/");
  await expect(
    page.locator("#nav-panel-overview .nav-link").filter({ hasText: "Files" }),
  ).toHaveAttribute("href", "/files");

  const system = page.getByRole("button", { name: "SYSTEM" });
  await system.click();
  await expect(system).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#nav-panel-system")).toBeVisible();
  await expect(page.locator("#nav-panel-system")).toContainText("Users");
  await expect(page.locator("#nav-panel-system")).toContainText("Break Glass");
  await expect(
    page.locator("#nav-panel-system .nav-link").filter({ hasText: "Settings" }),
  ).toHaveAttribute("href", "/system/settings");
  await expect(
    page.locator("#nav-panel-system .nav-link").filter({ hasText: "Settings" }),
  ).not.toHaveClass(/is-stub/);

  const inventory = page.getByRole("button", { name: "INVENTORY" });
  await inventory.click();
  await expect(inventory).toHaveAttribute("aria-expanded", "true");
  await expect(system).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#nav-panel-inventory")).toContainText("Stock");
  await expect(page.locator("#nav-panel-inventory")).toContainText("Movements");
  await expect(
    page.locator("#nav-panel-inventory .nav-link").filter({ hasText: "Products" }),
  ).toHaveCount(0);

  const masterData = page.getByRole("button", { name: "MASTER DATA" });
  await masterData.click();
  await expect(masterData).toHaveAttribute("aria-expanded", "true");
  await expect(inventory).toHaveAttribute("aria-expanded", "false");
  await expect(
    page.locator("#nav-panel-master-data .nav-link").filter({ hasText: "Products" }),
  ).toHaveAttribute("href", "/inventory/products");
  await expect(page.locator("#nav-panel-master-data")).toContainText(
    "Units of Measure",
  );
  await expect(page.locator("#nav-panel-master-data")).toContainText(
    "Warehouses",
  );
  await expect(page.locator("#nav-panel-master-data")).toContainText(
    "Locations",
  );

  const ledgerSetup = page.getByRole("button", { name: "LEDGER SETUP" });
  await ledgerSetup.click();
  await expect(ledgerSetup).toHaveAttribute("aria-expanded", "true");
  await expect(masterData).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#nav-panel-ledger-setup")).toBeVisible();
  await expect(page.locator("#nav-panel-ledger-setup")).toContainText("Accounts");
  await expect(page.locator("#nav-panel-ledger-setup")).toContainText("VAT Codes");
  await expect(page.locator("#nav-panel-ledger-setup")).toContainText(
    "Account Determination",
  );
  await expect(page.locator("#nav-panel-ledger-setup")).toContainText("Periods");
  await expect(
    page
      .locator("#nav-panel-ledger-setup")
      .getByRole("link", { name: "Accounts", exact: true }),
  ).toHaveAttribute("href", "/finance/accounts");
  await expect(
    page.locator("#nav-panel-ledger-setup .nav-link").filter({ hasText: "Periods" }),
  ).toHaveAttribute("href", "/finance/periods");

  const finance = page.getByRole("button", { name: "FINANCE" });
  await finance.click();
  await expect(finance).toHaveAttribute("aria-expanded", "true");
  await expect(ledgerSetup).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#nav-panel-finance")).toBeVisible();
  await expect(
    page.locator("#nav-panel-finance .nav-link").filter({ hasText: "Journals" }),
  ).toHaveAttribute("href", "/finance/journals");
  await expect(page.locator("#nav-panel-finance")).toContainText("Workbench");
  await expect(page.locator("#nav-panel-finance")).toContainText("Recurring");
  await expect(page.locator("#nav-panel-finance")).toContainText("Reports");
  await expect(
    page.locator("#nav-panel-finance .nav-link").filter({ hasText: "Reports" }),
  ).toHaveAttribute("href", "/reports");
  await expect(
    page.locator("#nav-panel-finance .nav-link").filter({ hasText: "Reports" }),
  ).not.toHaveClass(/is-stub/);
  await expect(page.locator("#nav-panel-finance")).not.toContainText("[ 4 ]");

  const purchasing = page.getByRole("button", { name: "PURCHASING" });
  await purchasing.click();
  await expect(page.locator("#nav-panel-purchasing")).toContainText(
    "Purchase Orders",
  );
  await expect(page.locator("#nav-panel-purchasing")).not.toContainText("[ 10 ]");

  // Feature 07+: Stock, Movements, Transfers and Counts are real links.
  const inventoryPanel = page.locator("#nav-panel-inventory .nav-link");
  await expect(
    inventoryPanel.filter({ hasText: "Stock" }),
  ).toHaveAttribute("href", "/inventory/stock");
  await expect(
    inventoryPanel.filter({ hasText: "Movements" }),
  ).toHaveAttribute("href", "/inventory/movements");
  await expect(
    inventoryPanel.filter({ hasText: "Transfers" }),
  ).toHaveAttribute("href", /\/inventory\/movements\/new\?type=TRANSFER/);

  await expect(
    inventoryPanel.filter({ hasText: "Counts" }),
  ).toHaveAttribute("href", "/inventory/counts");
  await expect(
    page.locator("#nav-panel-inventory .nav-link.is-stub"),
  ).toHaveCount(0);

  expect(errors).toEqual([]);
});

test("Banking navigation groups money-movement screens and highlights the active group", async ({
  page,
}) => {
  const errors = watchConsole(page);
  const emptyPage = JSON.stringify({
    data: [],
    pagination: { page: 1, page_size: 20, total: 0, pages: 0 },
  });
  await page.route("**/api/v1/payments**", async (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: emptyPage,
      });
    }
    return route.fallback();
  });
  await page.route("**/api/v1/customers**", async (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: emptyPage,
      });
    }
    return route.fallback();
  });
  await page.route("**/api/v1/payment-methods**", async (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: emptyPage,
      });
    }
    return route.fallback();
  });

  await page.goto("/");
  await openDrawerIfNeeded(page);

  await expect(page.locator(".nav-parent-label")).toHaveText([
    "Overview",
    "Inventory",
    "Master Data",
    "Purchasing",
    "Sales",
    "Banking",
    "Planning",
    "Finance",
    "Ledger Setup",
    "System",
  ]);

  const banking = page.getByRole("button", { name: "BANKING" });
  await banking.click();
  await expect(banking).toHaveAttribute("aria-expanded", "true");
  const bankingPanel = page.locator("#nav-panel-banking");
  await expect(bankingPanel).toBeVisible();

  const bankingItems: [string, string][] = [
    ["Bank Accounts", "/finance/bank-accounts"],
    ["Bank Reconciliation", "/finance/reconciliation"],
    ["Customer Receipts", "/sales/customer-receipts"],
    ["Customer Cash Allocation", "/sales/customer-credits"],
    ["Supplier Payments", "/purchasing/supplier-payments"],
    ["Supplier Cash Allocation", "/purchasing/supplier-credits"],
    ["Payment Runs", "/purchasing/payment-runs"],
  ];
  await expect(bankingPanel.locator(".nav-link")).toHaveText(
    bankingItems.map(([label]) => label),
  );
  for (const [label, href] of bankingItems) {
    await expect(
      bankingPanel.getByRole("link", { name: label, exact: true }),
    ).toHaveAttribute("href", href);
  }

  const movedItemsByGroup: Record<string, string[]> = {
    "ledger-setup": ["Bank Accounts"],
    finance: ["Reconciliation"],
    sales: ["Customer Receipts", "Customer Cash Allocation"],
    purchasing: ["Supplier Payments", "Supplier Cash Allocation", "Payment Runs"],
  };
  for (const [groupKey, movedLabels] of Object.entries(movedItemsByGroup)) {
    for (const label of movedLabels) {
      await expect(
        page
          .locator(`#nav-panel-${groupKey} .nav-link`)
          .filter({ hasText: label }),
      ).toHaveCount(0);
    }
  }

  await bankingPanel
    .getByRole("link", { name: "Customer Receipts", exact: true })
    .click();
  await page.waitForURL(/\/sales\/customer-receipts$/);
  await expect(
    page.getByRole("heading", { name: "CUSTOMER RECEIPTS" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "CUSTOMER RECEIPT WORKLIST" }),
  ).toBeVisible();

  if ((page.viewportSize()?.width ?? 0) <= 980) {
    await openDrawerIfNeeded(page);
  }
  const bankingActive = page.getByRole("button", { name: "BANKING" });
  await expect(bankingActive.locator(".nav-dot")).toBeVisible();
  if ((await bankingActive.getAttribute("aria-expanded")) !== "true") {
    await bankingActive.click();
  }
  const receiptsLink = page
    .locator("#nav-panel-banking .nav-link")
    .filter({ hasText: "Customer Receipts" });
  await expect(receiptsLink).toHaveClass(/is-active/);
  await expect(receiptsLink).toHaveAttribute("aria-current", "page");

  expect(errors).toEqual([]);
});

test("System Settings link opens the company accounting settings form", async ({
  page,
}) => {
  const errors = watchConsole(page);
  const settingsUser: AuthUser = {
    ...ADMIN_USER,
    permissions: [
      ...ADMIN_PERMISSIONS,
      "accounting:settings:view",
      "accounting:settings:edit",
    ],
  };
  await mockAuthenticated(page, settingsUser);
  await page.route("**/api/v1/accounting-settings**", async (route) => {
    const request = route.request();
    if (request.method() === "GET") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          fiscal_year_start_month: 4,
          ap_cutoff_days: 5,
          grni_account_id: null,
          vat_clearing_account_id: null,
          year_end_clearing_account_id: null,
          payment_run_sun: null,
          originating_sort_code: null,
          originating_account_number: null,
        }),
      });
    }
    if (request.method() === "PATCH") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(request.postDataJSON() ?? {}),
      });
    }
    return route.fallback();
  });
  await page.route("**/api/v1/accounts**", async (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          data: [],
          pagination: { page: 1, page_size: 100, total: 0, pages: 0 },
        }),
      });
    }
    return route.fallback();
  });

  await page.goto("/");
  await openDrawerIfNeeded(page);

  await page.getByRole("button", { name: "SYSTEM" }).click();
  await page
    .locator("#nav-panel-system .nav-link")
    .filter({ hasText: "Settings" })
    .click();

  await page.waitForURL(/\/system\/settings$/);
  await expect(
    page.getByRole("heading", { name: "SETTINGS", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "ACCOUNTING SETTINGS", exact: true }),
  ).toBeVisible();
  await expect(page.locator("#settings-start-month")).toHaveValue("4");
  await expect(page.locator("#settings-ap-days")).toHaveValue("5");
  await expect(page.locator("#settings-payment-run-sun")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "[ SAVE SETTINGS ]" }),
  ).toBeVisible();

  expect(errors).toEqual([]);
});

test("COBALT and PETROL light and dark resolve the documented tokens and four KPI hues", async ({
  page,
}) => {
  const errors = watchConsole(page);
  await page.goto("/");
  await page.getByRole("button", { name: /COBALT/ }).click();
  await expect(page.getByRole("heading", { name: "THEME" })).toBeVisible();
  await expect(page.locator(".theme-option")).toHaveCount(2);
  await expect(
    page.getByRole("button", { name: "COBALT", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");

  for (const palette of THEME_CASES) {
    await page
      .getByRole("button", { name: palette.label, exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: palette.label, exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    for (const mode of ["light", "dark"] as const) {
      await page
        .getByRole("button", { name: mode.toUpperCase(), exact: true })
        .click();
      await expectDocumentedTheme(page, palette, mode);
      const colors = await kpiBackgroundColors(page);
      expect(colors, `${palette.label} ${mode} KPI cells`).toHaveLength(4);
      expect(
        new Set(colors).size,
        `${palette.label} ${mode} KPI tint backgrounds must be four distinct hues`,
      ).toBe(4);
    }
  }

  expect(errors).toEqual([]);
});

test("theme switch persists cobalt and petrol cookies across reload", async ({ page }) => {
  const errors = watchConsole(page);
  await page.goto("/");

  await expect(page.locator("html")).toHaveAttribute("data-theme", "cobalt");
  await expect(page.locator("html")).toHaveClass(/dark/);

  await page.getByRole("button", { name: /COBALT/ }).click();
  await expect(page.getByRole("heading", { name: "THEME" })).toBeVisible();

  await page.getByRole("button", { name: "PETROL", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "petrol");
  await page.getByRole("button", { name: "LIGHT", exact: true }).click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await expect
    .poll(() => page.evaluate(() => document.cookie))
    .toContain("theme=petrol");
  await expect
    .poll(() => page.evaluate(() => document.cookie))
    .toContain("theme-mode=light");

  await page.getByRole("button", { name: "[ CLOSE ]" }).click();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "petrol");
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await expect(page.locator(".topbar")).toBeVisible();

  await page.getByRole("button", { name: /PETROL/ }).click();
  await page.getByRole("button", { name: "COBALT", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "cobalt");
  await page.getByRole("button", { name: "DARK", exact: true }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect
    .poll(() => page.evaluate(() => document.cookie))
    .toContain("theme=cobalt");
  await expect
    .poll(() => page.evaluate(() => document.cookie))
    .toContain("theme-mode=dark");

  await page.getByRole("button", { name: "[ CLOSE ]" }).click();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "cobalt");
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.locator(".topbar")).toBeVisible();

  expect(errors).toEqual([]);
});

test("old theme cookie values fall back to cobalt", async ({ page }) => {
  const errors = watchConsole(page);
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ status: "anonymous" }),
    }),
  );
  for (const value of ["meridian", "nord", "garbage"]) {
    await page.context().addCookies([
      { name: "theme", value, url: "http://127.0.0.1:5173" },
      { name: "theme-mode", value: "light", url: "http://127.0.0.1:5173" },
    ]);
    await page.goto("/login");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "cobalt");
    await expect(page.locator("html")).not.toHaveClass(/dark/);
  }
  expect(errors).toEqual([]);
});

test("generated client renders a mocked API response with loading and success states", async ({
  page,
}) => {
  const errors = watchConsole(page);
  await page.goto("/");

  const check = page.getByRole("button", { name: /CHECK API/ });
  await expect(page.getByText("NO CALL MADE")).toBeVisible();
  await check.click();

  await expect(page.getByText("API OK")).toBeVisible();
  await expect(page.getByText(HEALTH_PAYLOAD.service)).toBeVisible();
  await expect(page.getByText(HEALTH_PAYLOAD.version)).toBeVisible();
  await expect(page.getByText("TEST", { exact: true })).toBeVisible();

  expect(errors).toEqual([]);
});

test("deny by default: signed-out deep links to a non-public route redirect to login", async ({
  page,
}) => {
  const errors = watchConsole(page);
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ status: "anonymous" }),
    }),
  );

  await page.goto("/admin/users");
  await page.waitForURL("**/login");
  expect(new URL(page.url()).pathname).toBe("/login");
  await expect(page.getByRole("heading", { name: "SIGN IN" })).toBeVisible();

  expect(errors).toEqual([]);
});

test("signed-in users without the route scope see the denied screen", async ({ page }) => {
  const errors = watchConsole(page);
  await mockAuthenticated(page, LIMITED_USER);

  await page.goto("/admin/users");
  await page.waitForURL(/\/denied/);
  await expect(page.getByRole("heading", { name: "ACCESS DENIED" })).toBeVisible();
  await expect(page.getByText("identity:users:view", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "NO PERMISSION" })).toBeVisible();

  expect(errors).toEqual([]);
});

async function mockUserDetail(page: Page, user: AuthUser, roles: string[]) {
  await page.route("**/api/v1/admin/users/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: user.id,
        login: user.login,
        display_name: user.displayName,
        is_active: true,
        mfa_required: false,
        mfa_enrolled: false,
        location_scope: null,
        theme: user.theme,
        theme_mode: user.themeMode,
        roles: roles.map((code, index) => ({
          id: `00000000-0000-0000-0000-00000000010${index}`,
          code,
          name: code,
          requires_mfa: false,
          is_break_glass: false,
        })),
        permissions: user.permissions,
        explicit_permissions: [],
        break_glass: [],
        last_login_at: null,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      }),
    }),
  );
}

test("the user detail screen is read-only without the manage scope", async ({ page }) => {
  const errors = watchConsole(page);
  const viewer: AuthUser = {
    ...ADMIN_USER,
    login: "USERVIEW",
    displayName: "USERVIEW",
    role: "VIEWER",
    roles: ["VIEWER"],
    permissions: ["identity:self", "identity:users:view"],
  };
  await mockAuthenticated(page, viewer);
  let rolesRequested = false;
  await page.route("**/api/v1/admin/roles", (route) => {
    rolesRequested = true;
    return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
  });
  await mockUserDetail(page, viewer, ["VIEWER"]);

  await page.goto(`/admin/users/${viewer.id}`);

  await expect(page.getByRole("heading", { name: "EDIT USER" })).toBeVisible();
  await expect(page).not.toHaveURL(/\/denied/);
  await expect(page.getByTestId("user-read-only")).toBeVisible();
  await expect(page.getByRole("button", { name: /SAVE/ })).toHaveCount(0);
  await expect(page.locator("#user-display-name")).toBeDisabled();
  await expect(page.getByTestId("roles-scope-missing")).toBeVisible();
  expect(rolesRequested).toBe(false);

  expect(errors).toEqual([]);
});

test("the user detail loads roles only with the roles view scope", async ({ page }) => {
  const errors = watchConsole(page);
  const editor: AuthUser = {
    ...ADMIN_USER,
    login: "USEREDIT",
    displayName: "USEREDIT",
    role: "USER ADMIN",
    roles: ["USER_ADMIN"],
    permissions: [
      "identity:self",
      "identity:users:view",
      "identity:users:manage",
    ],
  };
  await mockAuthenticated(page, editor);
  let rolesRequested = false;
  await page.route("**/api/v1/admin/roles", (route) => {
    rolesRequested = true;
    return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
  });
  await mockUserDetail(page, editor, []);

  await page.goto(`/admin/users/${editor.id}`);

  await expect(page.getByRole("heading", { name: "EDIT USER" })).toBeVisible();
  await expect(page.getByRole("button", { name: /SAVE/ })).toBeVisible();
  await expect(page.locator("#user-display-name")).toBeEnabled();
  await expect(page.getByTestId("roles-scope-missing")).toBeVisible();
  expect(rolesRequested).toBe(false);

  expect(errors).toEqual([]);
});

test("the SOD reason field is available to a grant manager without the roles view scope", async ({
  page,
}) => {
  const errors = watchConsole(page);
  const manager: AuthUser = {
    ...ADMIN_USER,
    login: "GRANTONLY",
    displayName: "GRANTONLY",
    role: "USER ADMIN",
    roles: ["USER_ADMIN"],
    permissions: [
      "identity:self",
      "identity:users:view",
      "identity:users:manage",
      "identity:grants:manage",
    ],
  };
  await mockAuthenticated(page, manager);
  let rolesRequested = false;
  await page.route("**/api/v1/admin/roles", (route) => {
    rolesRequested = true;
    return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
  });
  await page.route("**/api/v1/admin/permissions", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" }),
  );
  await mockUserDetail(page, manager, ["HIDDEN_CONFLICTING_ROLE"]);

  await page.goto(`/admin/users/${manager.id}`);

  await expect(page.getByRole("heading", { name: "EDIT USER" })).toBeVisible();
  await expect(page.locator("#user-sod-override-reason")).toBeVisible();
  await expect(page.getByTestId("roles-scope-missing")).toBeVisible();
  expect(rolesRequested).toBe(false);

  expect(errors).toEqual([]);
});

test("guards redirect signed-out users and show no permission for a missing scope", async ({
  page,
}) => {
  const errors = watchConsole(page);
  let session: unknown = { status: "anonymous" };
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(session),
    }),
  );
  await page.route("**/api/v1/auth/sign-in", (route) => {
    session = authenticated(LIMITED_USER);
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(session),
    });
  });

  await page.goto("/");
  await page.waitForURL("**/login");
  await expect(page.getByRole("heading", { name: "SIGN IN" })).toBeVisible();

  await page.getByLabel("LOGIN").fill("NOACCESS");
  await page.getByLabel("PASSWORD").fill("demo");
  await page.getByRole("button", { name: "[ SIGN IN ]" }).click();

  await page.waitForURL(/\/denied/);
  await expect(page.getByRole("heading", { name: "ACCESS DENIED" })).toBeVisible();
  await expect(page.getByText("dashboard:view", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "NO PERMISSION" })).toBeVisible();
  // Sign-in hydrates the theme from the user record.
  await expect(page.locator("html")).toHaveAttribute("data-theme", "petrol");
  await expect
    .poll(() => page.evaluate(() => document.documentElement.classList.contains("dark")))
    .toBe(false);

  expect(errors).toEqual([]);
});

test("sign-in null theme preferences fall back to cobalt dark", async ({ page }) => {
  const errors = watchConsole(page);
  let session: unknown = { status: "anonymous" };
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(session),
    }),
  );
  await page.route("**/api/v1/auth/sign-in", (route) => {
    session = authenticated(NULL_PREFERENCE_USER);
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(session),
    });
  });

  // Start on a non-default cookie state so the reset is observable: an old
  // theme value falls back to cobalt, while light mode is valid and applied.
  await page.context().addCookies([
    { name: "theme", value: "nord", url: "http://127.0.0.1:5173" },
    { name: "theme-mode", value: "light", url: "http://127.0.0.1:5173" },
  ]);

  await page.goto("/login");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "cobalt");
  await expect
    .poll(() => page.evaluate(() => document.documentElement.classList.contains("dark")))
    .toBe(false);

  await page.getByLabel("LOGIN").fill("NULLPREF");
  await page.getByLabel("PASSWORD").fill("demo");
  await page.getByRole("button", { name: "[ SIGN IN ]" }).click();

  await page.waitForURL((url) => url.pathname === "/");
  await expect(page.getByRole("heading", { name: "DASHBOARD" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "cobalt");
  await expect
    .poll(() => page.evaluate(() => document.documentElement.classList.contains("dark")))
    .toBe(true);
  await expect
    .poll(() => page.evaluate(() => document.cookie))
    .toContain("theme=cobalt");
  await expect
    .poll(() => page.evaluate(() => document.cookie))
    .toContain("theme-mode=dark");

  expect(errors).toEqual([]);
});

for (const theme of ["standard", "colour-blind"]) {
  test(`UI-01 a saved ${theme} theme displays as cobalt until its styles exist`, async ({
    page,
  }) => {
    const errors = watchConsole(page);
    const signedIn = authenticated(NULL_PREFERENCE_USER);
    let session: unknown = { status: "anonymous" };
    await page.route("**/api/v1/auth/session", (route) => route.fulfill({ json: session }));
    await page.route("**/api/v1/auth/sign-in", (route) => {
      session = {
        ...signedIn,
        user: { ...signedIn.user, theme, theme_mode: "light", density: "compact" },
      };
      return route.fulfill({ json: session });
    });
    await page
      .context()
      .addCookies([{ name: "theme", value: "petrol", url: "http://127.0.0.1:5173" }]);

    await page.goto("/login");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "petrol");
    await page.getByLabel("LOGIN").fill("NULLPREF");
    await page.getByLabel("PASSWORD").fill("demo");
    await page.getByRole("button", { name: "[ SIGN IN ]" }).click();

    await expect(page.getByRole("heading", { name: "DASHBOARD" })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "cobalt");
    await expect(page.locator("html")).not.toHaveClass(/dark/);
    expect(errors).toEqual([]);
  });
}

test("sign-in with MFA reaches the dashboard", async ({ page }) => {
  const errors = watchConsole(page);
  const challenge = {
    status: "mfa_required",
    challenge_id: "00000000-0000-0000-0000-00000000c0de",
    login: "MSBUK1",
    enrollment_required: false,
    otpauth_uri: null,
  };
  let session: unknown = { status: "anonymous" };
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(session),
    }),
  );
  await page.route("**/api/v1/auth/sign-in", (route) => {
    session = challenge;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(challenge),
    });
  });
  await page.route("**/api/v1/auth/mfa/verify", (route) => {
    session = authenticated(ADMIN_USER);
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(session),
    });
  });

  await page.goto("/");
  await page.waitForURL("**/login");
  await page.getByLabel("LOGIN").fill("MSBUK1");
  await page.getByLabel("PASSWORD").fill("demo");
  await page.getByRole("button", { name: "[ SIGN IN ]" }).click();

  await page.waitForURL("**/mfa");
  await expect(page.getByRole("heading", { name: "VERIFY" })).toBeVisible();
  await expect(
    page.getByRole("img", { name: "QR code for authenticator enrolment" }),
  ).toHaveCount(0);
  await page.getByLabel("AUTHENTICATOR CODE").fill("123456");
  await page.getByRole("button", { name: "[ VERIFY ]" }).click();

  await expect(page.getByRole("heading", { name: "DASHBOARD" })).toBeVisible();
  if ((page.viewportSize()?.width ?? 0) > 1180) {
    await expect(page.getByRole("button", { name: /MSBUK1/ })).toBeVisible();
  }

  expect(errors).toEqual([]);
});

test("MFA enrolment renders a scannable QR code and URI fallback", async ({ page }) => {
  const errors = watchConsole(page);
  const otpauthUri =
    "otpauth://totp/Warehouse%202:MSBUK1?secret=JBSWY3DPEHPK3PXP&issuer=Warehouse%202";
  const challenge = {
    status: "mfa_required",
    challenge_id: "00000000-0000-0000-0000-00000000c0de",
    login: "MSBUK1",
    enrollment_required: true,
    otpauth_uri: otpauthUri,
  };
  let session: unknown = { status: "anonymous" };
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(session),
    }),
  );
  await page.route("**/api/v1/auth/sign-in", (route) => {
    session = challenge;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(challenge),
    });
  });

  // Enrolment runs in dark mode: the QR must not inherit theme colours.
  await page.context().addCookies([
    { name: "theme", value: "cobalt", url: "http://127.0.0.1:5173" },
    { name: "theme-mode", value: "dark", url: "http://127.0.0.1:5173" },
  ]);

  await page.goto("/");
  await page.waitForURL("**/login");
  await page.getByLabel("LOGIN").fill("MSBUK1");
  await page.getByLabel("PASSWORD").fill("demo");
  await page.getByRole("button", { name: "[ SIGN IN ]" }).click();

  await page.waitForURL("**/mfa");
  await expect(page.getByRole("heading", { name: "VERIFY" })).toBeVisible();

  const qr = page.getByRole("img", { name: "QR code for authenticator enrolment" });
  await expect(qr).toBeVisible();
  await expect(qr).toHaveAttribute("width", "184");
  await expect(qr).toHaveAttribute("height", "184");
  await expect(page.getByText("SCAN WITH YOUR AUTHENTICATOR APP")).toBeVisible();
  await expect(page.getByText(otpauthUri)).toBeVisible();

  const paths = qr.locator("path");
  await expect(paths.nth(0)).toHaveAttribute("fill", "#ffffff");
  await expect(paths.nth(1)).toHaveAttribute("fill", "#000000");
  await expect(page.locator(".mfa-qr")).toHaveCSS(
    "background-color",
    "rgb(255, 255, 255)",
  );

  expect(errors).toEqual([]);
});

test("expired sessions land on the session-expired screen", async ({ page }) => {
  const errors = watchConsole(page);
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ status: "expired" }),
    }),
  );

  await page.goto("/");
  await page.waitForURL("**/session-expired");
  await expect(page.getByRole("heading", { name: "SESSION EXPIRED" })).toBeVisible();
  await expect(page.getByRole("button", { name: "[ SIGN IN AGAIN ]" })).toBeVisible();

  expect(errors).toEqual([]);
});

test("an mfa_required API error moves the user to the MFA challenge", async ({
  page,
}) => {
  const errors = watchConsole(page);
  let session: unknown = authenticated(ADMIN_USER);
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(session),
    }),
  );
  await page.route("**/api/v1/admin/users**", (route) => {
    session = {
      status: "mfa_required",
      challenge_id: "00000000-0000-0000-0000-00000000c0de",
      login: "MSBUK1",
      enrollment_required: false,
      otpauth_uri: null,
    };
    return route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "mfa_required",
          message: "Multi-factor authentication is required.",
          details: { challenge_id: "00000000-0000-0000-0000-00000000c0de" },
          request_id: null,
        },
      }),
    });
  });

  await page.goto("/admin/users");
  await page.waitForURL("**/mfa");
  await expect(page.getByRole("heading", { name: "VERIFY" })).toBeVisible();

  expect(
    errors.filter((message) => !message.includes("Failed to load resource")),
  ).toEqual([]);
});

test("approval inbox renders empty and error states", async ({ page }) => {
  const errors = watchConsole(page);
  const pagePayload = {
    data: [],
    pagination: { page: 1, page_size: 50, total: 0, pages: 0 },
  };
  let fails = false;
  await page.route("**/api/v1/admin/approvals**", (route) => {
    if (fails) {
      return route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "internal_error",
            message: "The inbox is unavailable.",
            details: null,
            request_id: null,
          },
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(pagePayload),
    });
  });

  await page.goto("/admin/approvals");
  await expect(page.getByRole("heading", { name: "APPROVAL INBOX" })).toBeVisible();
  await expect(page.getByText("NO APPROVALS")).toBeVisible();

  fails = true;
  await page.reload();
  await expect(page.getByText("[!] The inbox is unavailable.")).toBeVisible();
  await expect(page.getByRole("button", { name: "[ RETRY ]" })).toBeVisible();

  expect(
    errors.filter((message) => !message.includes("Failed to load resource")),
  ).toEqual([]);
});

test("drawer traps focus, makes main inert and closes with Escape", async (
  { page },
  testInfo,
) => {
  const viewport = page.viewportSize() ?? { width: 0, height: 0 };
  const isMobile = viewport.width <= 980;

  if (!isMobile) {
    // Check the desktop side of the contract before skipping, so a regression
    // that exposes the drawer on desktop cannot hide behind a skip.
    const errors = watchConsole(page);
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open navigation" })).toBeHidden();
    await expect(page.locator("#sidebar")).toBeVisible();
    await expect(page.locator("#main")).toHaveJSProperty("inert", false);
    expect(errors).toEqual([]);
    test.skip(
      true,
      `Drawer only exists at 980px and below; ${testInfo.project.name} runs at ${viewport.width}px.`,
    );
    return;
  }

  const errors = watchConsole(page);
  await page.goto("/");

  const menu = page.getByRole("button", { name: "Open navigation" });
  await menu.click();
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#sidebar")).toBeVisible();
  await expect(page.locator("#main")).toHaveJSProperty("inert", true);
  await expect(page.getByRole("button", { name: "Close navigation" })).toBeFocused();

  await page.keyboard.press("Shift+Tab");
  const focusStayedInside = await page.evaluate(() =>
    Boolean(document.getElementById("sidebar")?.contains(document.activeElement)),
  );
  expect(focusStayedInside).toBe(true);

  await page.keyboard.press("Escape");
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expect(menu).toBeFocused();
  await expect(page.locator("#main")).toHaveJSProperty("inert", false);

  expect(errors).toEqual([]);
});
