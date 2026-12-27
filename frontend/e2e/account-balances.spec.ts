import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const ACCOUNT_ASSETS_ID = "00000000-0000-0000-0000-000000001001";
const ACCOUNT_CASH_ID = "00000000-0000-0000-0000-000000001002";
const ACCOUNT_AR_ID = "00000000-0000-0000-0000-000000001003";
const JOURNAL_0_ID = "00000000-0000-0000-0000-000000002000";
const JOURNAL_1_ID = "00000000-0000-0000-0000-000000002001";
const JOURNAL_2_ID = "00000000-0000-0000-0000-000000002002";
const JOURNAL_3_ID = "00000000-0000-0000-0000-000000002003";
const JOURNAL_4_ID = "00000000-0000-0000-0000-000000002004";
const PAYMENT_SOURCE_ID = "00000000-0000-0000-0000-000000009900";
const SALES_INVOICE_SOURCE_ID = "00000000-0000-0000-0000-000000009901";
const DEPT_DIM_ID = "00000000-0000-0000-0000-000000004801";
const OPS_VALUE_ID = "00000000-0000-0000-0000-000000004811";

const FULL_PERMISSIONS = [
  "dashboard:view",
  "accounting:account:view",
  "accounting:account:edit",
  "accounting:journal:view",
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
    id: ACCOUNT_ASSETS_ID,
    code: "1000",
    name: "Assets",
    account_type: "ASSET",
    parent_id: null,
    is_header: true,
    is_control: false,
    is_system: false,
    is_active: true,
    description: null,
  },
  {
    id: ACCOUNT_CASH_ID,
    code: "1100",
    name: "Cash at Bank",
    account_type: "ASSET",
    parent_id: ACCOUNT_ASSETS_ID,
    is_header: false,
    is_control: false,
    is_system: true,
    is_active: true,
    description: null,
  },
  {
    id: ACCOUNT_AR_ID,
    code: "1200",
    name: "Accounts Receivable",
    account_type: "ASSET",
    parent_id: ACCOUNT_ASSETS_ID,
    is_header: false,
    is_control: true,
    is_system: true,
    is_active: true,
    description: null,
  },
];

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

function json(route: Route, body: unknown, status = 200, etag?: string) {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: etag ? { ETag: etag } : undefined,
    body: JSON.stringify(body),
  });
}

interface MockMovement {
  journal_line_id: string;
  line_number: number;
  account_id: string;
  account_code: string;
  account_name: string;
  accounting_date: string;
  document_date: string;
  journal_id: string;
  journal_number: string;
  journal_description: string | null;
  journal_status: string;
  is_closing: boolean;
  source_type: string | null;
  source_id: string | null;
  reverses_id: string | null;
  reversed_by_id: string | null;
  description: string | null;
  debit: string;
  credit: string;
  dimensions: {
    dimension_id: string;
    dimension_code: string;
    value_id: string;
    value_code: string;
    source: string;
  }[];
}

/**
 * Chronological cash movements (debit-normal). Net: Dr 400.00, Cr 90.00,
 * closing 310.00 unfiltered. The header rollup reuses the set with the
 * closing line belonging to 1200 so differing row codes are visible.
 */
function baseMovements(header: boolean): MockMovement[] {
  const rows: MockMovement[] = [
    {
      journal_line_id: "00000000-0000-0000-0000-000000002101",
      line_number: 1,
      account_id: header ? ACCOUNT_AR_ID : ACCOUNT_CASH_ID,
      account_code: header ? "1200" : "1100",
      account_name: header ? "Accounts Receivable" : "Cash at Bank",
      accounting_date: "2026-03-31",
      document_date: "2026-03-31",
      journal_id: JOURNAL_0_ID,
      journal_number: "JE-2026-000",
      journal_description: "Year-end close",
      journal_status: "POSTED",
      is_closing: true,
      source_type: null,
      source_id: null,
      reverses_id: null,
      reversed_by_id: null,
      description: "Year-end close",
      debit: "250.00",
      credit: "0.00",
      dimensions: [],
    },
    {
      journal_line_id: "00000000-0000-0000-0000-000000002102",
      line_number: 1,
      account_id: ACCOUNT_CASH_ID,
      account_code: "1100",
      account_name: "Cash at Bank",
      accounting_date: "2026-04-01",
      document_date: "2026-04-01",
      journal_id: JOURNAL_1_ID,
      journal_number: "JE-2026-001",
      journal_description: "Customer receipt",
      journal_status: "POSTED",
      is_closing: false,
      source_type: "SALES_INVOICE",
      source_id: SALES_INVOICE_SOURCE_ID,
      reverses_id: null,
      reversed_by_id: null,
      description: "Receipt from customer",
      debit: "100.00",
      credit: "0.00",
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
    {
      journal_line_id: "00000000-0000-0000-0000-000000002103",
      line_number: 1,
      account_id: ACCOUNT_CASH_ID,
      account_code: "1100",
      account_name: "Cash at Bank",
      accounting_date: "2026-04-02",
      document_date: "2026-04-02",
      journal_id: JOURNAL_2_ID,
      journal_number: "JE-2026-002",
      journal_description: "Payment to supplier",
      journal_status: "POSTED",
      is_closing: false,
      source_type: "PAYMENT",
      source_id: PAYMENT_SOURCE_ID,
      reverses_id: null,
      reversed_by_id: null,
      description: null,
      debit: "0.00",
      credit: "40.00",
      dimensions: [],
    },
    {
      journal_line_id: "00000000-0000-0000-0000-000000002104",
      line_number: 1,
      account_id: ACCOUNT_CASH_ID,
      account_code: "1100",
      account_name: "Cash at Bank",
      accounting_date: "2026-04-03",
      document_date: "2026-04-03",
      journal_id: JOURNAL_3_ID,
      journal_number: "JE-2026-003",
      journal_description: "Duplicate posting",
      journal_status: "REVERSED",
      is_closing: false,
      source_type: null,
      source_id: null,
      reverses_id: null,
      reversed_by_id: JOURNAL_4_ID,
      description: "Duplicate posting",
      debit: "50.00",
      credit: "0.00",
      dimensions: [],
    },
    {
      journal_line_id: "00000000-0000-0000-0000-000000002105",
      line_number: 1,
      account_id: ACCOUNT_CASH_ID,
      account_code: "1100",
      account_name: "Cash at Bank",
      accounting_date: "2026-04-04",
      document_date: "2026-04-04",
      journal_id: JOURNAL_4_ID,
      journal_number: "JE-2026-004",
      journal_description: "Reversal of duplicate",
      journal_status: "POSTED",
      is_closing: false,
      source_type: null,
      source_id: null,
      reverses_id: JOURNAL_3_ID,
      reversed_by_id: null,
      description: "Reversal of duplicate",
      debit: "0.00",
      credit: "50.00",
      dimensions: [],
    },
  ];
  return rows;
}

const money = (value: number) => value.toFixed(2);

/** Mirrors the backend: opening before from_date, running across the range. */
function movementsPayload(accountId: string, url: URL) {
  const header = accountId === ACCOUNT_ASSETS_ID;
  const account = ACCOUNTS.find((row) => row.id === accountId) ?? ACCOUNTS[1];
  const fromDate = url.searchParams.get("from_date");
  const toDate = url.searchParams.get("to_date");
  const page = Number(url.searchParams.get("page") ?? "1") || 1;
  const pageSize = Number(url.searchParams.get("page_size") ?? "20") || 20;
  const all = baseMovements(header);
  const inRange = all.filter(
    (row) =>
      (!fromDate || row.accounting_date >= fromDate) &&
      (!toDate || row.accounting_date <= toDate),
  );
  const opening = fromDate
    ? all
        .filter((row) => row.accounting_date < fromDate)
        .reduce(
          (sum, row) => sum + Number(row.debit) - Number(row.credit),
          0,
        )
    : 0;
  let running = opening;
  const withRunning = inRange.map((row) => {
    running += Number(row.debit) - Number(row.credit);
    return { ...row, running_balance: money(running) };
  });
  const totalDebit = inRange.reduce(
    (sum, row) => sum + Number(row.debit),
    0,
  );
  const totalCredit = inRange.reduce(
    (sum, row) => sum + Number(row.credit),
    0,
  );
  const start = (page - 1) * pageSize;
  return {
    account_id: account.id,
    account_code: account.code,
    account_name: account.name,
    account_type: account.account_type,
    is_header: account.is_header,
    normal_side: "DEBIT",
    from_date: fromDate,
    to_date: toDate,
    opening_balance: money(opening),
    closing_balance: money(running),
    total_debit: money(totalDebit),
    total_credit: money(totalCredit),
    data: withRunning.slice(start, start + pageSize),
    pagination: {
      page,
      page_size: pageSize,
      total: withRunning.length,
    },
  };
}

function balancePayload(accountId: string, url: URL) {
  const account = ACCOUNTS.find((row) => row.id === accountId) ?? ACCOUNTS[1];
  const asAt = url.searchParams.get("as_at") ?? "2026-12-14";
  const isHeader = account.id === ACCOUNT_ASSETS_ID;
  // Deterministic per as_at: 2026-04-01 is the earlier snapshot.
  const early = asAt === "2026-04-01";
  const debit = isHeader ? (early ? "700.00" : "900.00") : early ? "400.00" : "600.00";
  const credit = isHeader ? "100.00" : early ? "250.00" : "250.00";
  return {
    account_id: account.id,
    account_code: account.code,
    account_name: account.name,
    account_type: account.account_type,
    is_header: account.is_header,
    normal_side: "DEBIT",
    as_at: asAt,
    balance: money(Number(debit) - Number(credit)),
    total_debit: debit,
    total_credit: credit,
  };
}

async function mockAccountBalances(page: Page) {
  await page.route("**/api/v1/accounts**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/accounts") {
      return json(route, {
        data: ACCOUNTS,
        pagination: {
          page: 1,
          page_size: 20,
          total: ACCOUNTS.length,
          pages: 1,
        },
      });
    }
    const balanceMatch = url.pathname.match(
      /^\/api\/v1\/accounts\/([^/]+)\/balance$/,
    );
    if (request.method() === "GET" && balanceMatch) {
      return json(route, balancePayload(balanceMatch[1] ?? "", url));
    }
    const movementsMatch = url.pathname.match(
      /^\/api\/v1\/accounts\/([^/]+)\/movements$/,
    );
    if (request.method() === "GET" && movementsMatch) {
      return json(route, movementsPayload(movementsMatch[1] ?? "", url));
    }
    if (
      request.method() === "GET" &&
      /^\/api\/v1\/accounts\/[^/]+$/.test(url.pathname)
    ) {
      const id = url.pathname.split("/").pop();
      const record = ACCOUNTS.find((row) => row.id === id) ?? ACCOUNTS[1];
      return json(route, record, 200, '"1"');
    }
    return route.fallback();
  });
}

async function mockJournalDetail(page: Page) {
  await page.route("**/api/v1/journals**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      request.method() === "GET" &&
      /^\/api\/v1\/journals\/[^/]+\/scheduled-reversal$/.test(url.pathname)
    ) {
      return json(
        route,
        { error: { code: "not_found", message: "No scheduled reversal." } },
        404,
      );
    }
    if (
      request.method() === "GET" &&
      /^\/api\/v1\/journals\/[^/]+$/.test(url.pathname)
    ) {
      return json(route, {
        id: JOURNAL_1_ID,
        journal_number: "JE-2026-001",
        document_date: "2026-04-01",
        accounting_date: "2026-04-01",
        description: "Customer receipt",
        status: "POSTED",
        is_closing: false,
        closing_fiscal_year_id: null,
        reverses_id: null,
        reversed_by_id: null,
        total_debit: "100.00",
        total_credit: "100.00",
        source_type: "SALES_INVOICE",
        source_id: SALES_INVOICE_SOURCE_ID,
        created_at: "2026-04-01T09:00:00Z",
        lines: [],
      });
    }
    return route.fallback();
  });
}

async function openCashAccount(page: Page, permissions = FULL_PERMISSIONS) {
  await mockSession(page, permissions);
  await mockAccountBalances(page);
  await mockJournalDetail(page);
  await page.goto(`/finance/accounts/${ACCOUNT_CASH_ID}`);
}

test("account detail shows the normal-side balance figure and totals", async ({
  page,
}) => {
  await openCashAccount(page);

  const panel = page.getByTestId("account-balance-strip");
  await expect(panel).toBeVisible();
  await expect(
    panel.getByText("BALANCE (DEBIT)", { exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId("account-balance-amount")).toHaveText(
    "£350.00",
  );
  await expect(page.getByTestId("account-total-debit")).toHaveText("£600.00");
  await expect(page.getByTestId("account-total-credit")).toHaveText(
    "£250.00",
  );
  await expect(panel).toContainText("1100");
  await expect(panel).toContainText("ASSET");
});

test("movements render dates, debit, credit, running balance, dimensions and links", async ({
  page,
}) => {
  await openCashAccount(page);

  const table = page.locator(".account-movements-table");
  await expect(table.getByText("2026-04-01")).toBeVisible();

  const receiptRow = table
    .locator("tbody tr")
    .filter({ hasText: "JE-2026-001" });
  await expect(receiptRow).toContainText("Receipt from customer");
  await expect(receiptRow).toContainText("£100.00");
  await expect(receiptRow).toContainText("£350.00");

  const paymentRow = table
    .locator("tbody tr")
    .filter({ hasText: "JE-2026-002" });
  // Line description is null, so the journal description shows instead.
  await expect(paymentRow).toContainText("Payment to supplier");
  await expect(paymentRow).toContainText("£40.00");
  await expect(paymentRow).toContainText("£310.00");
  // PAYMENT has no single obvious detail route: plain text, never the GUID.
  await expect(paymentRow).toContainText("PAYMENT");
  await expect(table).not.toContainText(PAYMENT_SOURCE_ID);

  await expect(
    page.getByTestId("account-movement-dimension-DEPT"),
  ).toContainText("DEPT=OPS");

  const sourceLink = table.getByRole("link", { name: "SALES INVOICE" });
  await expect(sourceLink).toHaveAttribute(
    "href",
    `/sales/sales-invoices/${SALES_INVOICE_SOURCE_ID}`,
  );

  await table.getByRole("link", { name: "JE-2026-001" }).click();
  await expect(page).toHaveURL(new RegExp(`/finance/journals/${JOURNAL_1_ID}$`));
  await expect(
    page.getByRole("heading", { name: "JE-2026-001" }),
  ).toBeVisible();
});

test("REVERSED, REVERSAL and CLOSING badges mark their rows", async ({
  page,
}) => {
  await openCashAccount(page);

  const table = page.locator(".account-movements-table");
  await expect(
    table.locator("tbody tr").filter({ hasText: "[ REVERSED ]" }),
  ).toContainText("JE-2026-003");
  await expect(
    table.locator("tbody tr").filter({ hasText: "[ REVERSAL ]" }),
  ).toContainText("JE-2026-004");
  await expect(
    table.locator("tbody tr").filter({ hasText: "[ CLOSING ]" }),
  ).toContainText("JE-2026-000");
});

test("date filter narrows movements and the opening/closing strip follows", async ({
  page,
}) => {
  await openCashAccount(page);

  const table = page.locator(".account-movements-table");
  await expect(table.getByText("JE-2026-001")).toBeVisible();
  await expect(page.getByTestId("account-closing-balance")).toHaveText(
    "£310.00",
  );

  await page.locator("#account-movements-from-date").fill("2026-04-02");
  await page.locator("#account-movements-to-date").fill("2026-04-03");
  await page.getByRole("button", { name: "[ APPLY ]" }).click();

  // Opening is the balance before 2026-04-02 (250.00 + 100.00).
  await expect(page.getByTestId("account-opening-balance")).toHaveText(
    "£350.00",
  );
  await expect(page.getByTestId("account-range-total-debit")).toHaveText(
    "£50.00",
  );
  await expect(page.getByTestId("account-range-total-credit")).toHaveText(
    "£40.00",
  );
  await expect(page.getByTestId("account-closing-balance")).toHaveText(
    "£360.00",
  );
  await expect(page.getByTestId("account-opening-row")).toContainText(
    "OPENING BALANCE",
  );
  await expect(page.getByTestId("account-opening-row")).toContainText(
    "£350.00",
  );

  await expect(table.getByText("JE-2026-002")).toBeVisible();
  await expect(table.getByText("JE-2026-003")).toBeVisible();
  await expect(table.getByText("JE-2026-001")).toHaveCount(0);
  await expect(table.getByText("JE-2026-004")).toHaveCount(0);
  // Running balances continue from the opening balance in the range.
  await expect(
    table.locator("tbody tr").filter({ hasText: "JE-2026-002" }),
  ).toContainText("£310.00");

  await page.getByRole("button", { name: "[ RESET ]" }).click();
  await expect(table.getByText("JE-2026-001")).toBeVisible();
  await expect(page.getByTestId("account-opening-row")).toHaveCount(0);
});

test("as_at picker refetches the balance for the chosen date", async ({
  page,
}) => {
  await openCashAccount(page);

  await expect(page.getByTestId("account-balance-amount")).toHaveText(
    "£350.00",
  );
  await page.locator("#account-balance-as-at").fill("2026-04-01");
  await expect(page.getByTestId("account-balance-amount")).toHaveText(
    "£150.00",
  );
  await expect(page.getByTestId("account-total-debit")).toHaveText("£400.00");
});

test("a range with no movements shows the empty state", async ({ page }) => {
  await openCashAccount(page);

  await page.locator("#account-movements-from-date").fill("2027-01-01");
  await page.locator("#account-movements-to-date").fill("2027-01-31");
  await page.getByRole("button", { name: "[ APPLY ]" }).click();

  await expect(page.getByText("NO MOVEMENTS IN THIS RANGE")).toBeVisible();
  await expect(page.getByTestId("account-opening-balance")).toHaveText(
    "£310.00",
  );
  await expect(page.getByTestId("account-closing-balance")).toHaveText(
    "£310.00",
  );
});

test("header rollup shows descendant account codes on their rows", async ({
  page,
}) => {
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccountBalances(page);
  await mockJournalDetail(page);
  await page.goto(`/finance/accounts/${ACCOUNT_ASSETS_ID}`);

  await expect(page.getByTestId("account-balance-amount")).toHaveText(
    "£800.00",
  );
  await expect(page.getByTestId("account-balance-strip")).toContainText(
    "HEADER ROLLUP",
  );

  const table = page.locator(".account-movements-table");
  const closingRow = table
    .locator("tbody tr")
    .filter({ hasText: "JE-2026-000" });
  await expect(closingRow).toContainText("1200");
  await expect(closingRow).toContainText("Accounts Receivable");
});

test("balance section is not shown on the create screen", async ({ page }) => {
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccountBalances(page);

  await page.goto("/finance/accounts/new");

  await expect(
    page.getByRole("heading", { name: "NEW ACCOUNT" }),
  ).toBeVisible();
  await expect(page.getByText("BALANCE & MOVEMENTS")).toHaveCount(0);
});

test("account detail without the view scope is denied and shows no balance section", async ({
  page,
}) => {
  await mockSession(page, ["dashboard:view"]);
  await mockAccountBalances(page);
  await mockJournalDetail(page);

  await page.goto(`/finance/accounts/${ACCOUNT_CASH_ID}`);

  await expect(page.getByText("NO PERMISSION")).toBeVisible();
  await expect(page.getByText("accounting:account:view")).toBeVisible();
  await expect(page.getByText("BALANCE & MOVEMENTS")).toHaveCount(0);
});
