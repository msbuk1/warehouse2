import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";
import { overlappingCells } from "./column-overlap";

const ACCOUNT_ASSETS_ID = "00000000-0000-0000-0000-000000001001";
const ACCOUNT_CASH_ID = "00000000-0000-0000-0000-000000001002";
const ACCOUNT_AR_ID = "00000000-0000-0000-0000-000000001003";
const ACCOUNT_REVENUE_ID = "00000000-0000-0000-0000-000000001004";
const ACCOUNT_COGS_ID = "00000000-0000-0000-0000-000000001005";
const JOURNAL_1_ID = "00000000-0000-0000-0000-000000002001";
const JOURNAL_2_ID = "00000000-0000-0000-0000-000000002002";
const JOURNAL_3_ID = "00000000-0000-0000-0000-000000002003";
const JOURNAL_4_ID = "00000000-0000-0000-0000-000000002004";
const NEW_JOURNAL_ID = "00000000-0000-0000-0000-000000002099";
const IMPORTED_JOURNAL_ID = "00000000-0000-0000-0000-000000002100";
const FISCAL_YEAR_ID = "00000000-0000-0000-0000-000000003001";
const TEMPLATE_ACTIVE_ID = "00000000-0000-0000-0000-000000004001";
const TEMPLATE_INACTIVE_ID = "00000000-0000-0000-0000-000000004002";
const DEPT_DIM_ID = "00000000-0000-0000-0000-000000004801";
const OPS_VALUE_ID = "00000000-0000-0000-0000-000000004811";

const FULL_PERMISSIONS = [
  "dashboard:view",
  "accounting:account:view",
  "accounting:account:edit",
  "accounting:journal:view",
  "accounting:journal:create",
  "accounting:journal:post",
  "accounting:journal:reverse",
  "accounting:period:close",
  "accounting:period:reopen",
  "accounting:fiscalyear:close",
  "accounting:settings:view",
  "accounting:settings:edit",
  "accounting:vat:view",
  "accounting:vat:edit",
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
  },
  {
    id: ACCOUNT_REVENUE_ID,
    code: "4100",
    name: "Sales Revenue",
    account_type: "REVENUE",
    parent_id: null,
    is_header: false,
    is_control: false,
    is_system: true,
    is_active: true,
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
  },
];

function journalLines() {
  return [
    {
      id: "00000000-0000-0000-0000-000000002101",
      line_number: 1,
      account_id: ACCOUNT_CASH_ID,
      account_code: "1100",
      account_name: "Cash at Bank",
      debit: "100.00",
      credit: "0.00",
      description: "Receipt",
    },
    {
      id: "00000000-0000-0000-0000-000000002102",
      line_number: 2,
      account_id: ACCOUNT_REVENUE_ID,
      account_code: "4100",
      account_name: "Sales Revenue",
      debit: "0.00",
      credit: "100.00",
      description: "Sale",
    },
  ];
}

const JOURNALS = [
  {
    id: JOURNAL_1_ID,
    journal_number: "JE-2026-001",
    document_date: "2026-04-01",
    accounting_date: "2026-04-01",
    description: "Opening accrual",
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
    lines: journalLines(),
  },
  {
    id: JOURNAL_2_ID,
    journal_number: "JE-2026-002",
    document_date: "2026-03-31",
    accounting_date: "2026-03-31",
    description: "Year-end close",
    status: "POSTED",
    is_closing: true,
    closing_fiscal_year_id: FISCAL_YEAR_ID,
    reverses_id: null,
    reversed_by_id: null,
    total_debit: "250.00",
    total_credit: "250.00",
    source_type: null,
    source_id: null,
    created_at: "2026-04-01T10:00:00Z",
    lines: journalLines(),
  },
  {
    id: JOURNAL_3_ID,
    journal_number: "JE-2026-003",
    document_date: "2026-04-02",
    accounting_date: "2026-04-02",
    description: "Duplicate posting",
    status: "REVERSED",
    is_closing: false,
    closing_fiscal_year_id: null,
    reverses_id: null,
    reversed_by_id: JOURNAL_4_ID,
    total_debit: "100.00",
    total_credit: "100.00",
    source_type: null,
    source_id: null,
    created_at: "2026-04-02T09:00:00Z",
    lines: journalLines(),
  },
  {
    id: JOURNAL_4_ID,
    journal_number: "JE-2026-004",
    document_date: "2026-04-03",
    accounting_date: "2026-04-03",
    description: "Reversal of JE-2026-003",
    status: "POSTED",
    is_closing: false,
    closing_fiscal_year_id: null,
    reverses_id: JOURNAL_3_ID,
    reversed_by_id: null,
    total_debit: "100.00",
    total_credit: "100.00",
    source_type: null,
    source_id: null,
    created_at: "2026-04-03T09:00:00Z",
    lines: journalLines(),
  },
];

function period(number: number, status: string) {
  const startMonth = 3 + number; // April 2026 is period 01.
  const year = startMonth > 12 ? 2027 : 2026;
  const month = startMonth > 12 ? startMonth - 12 : startMonth;
  const pad = (value: number) => String(value).padStart(2, "0");
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const apCutoff = new Date(Date.UTC(year, month - 1, lastDay) + 5 * 86400000);
  const apText = `${apCutoff.getUTCFullYear()}-${pad(apCutoff.getUTCMonth() + 1)}-${pad(apCutoff.getUTCDate())}`;
  return {
    id: `00000000-0000-0000-0000-0000000031${String(number).padStart(2, "0")}`,
    fiscal_year_id: FISCAL_YEAR_ID,
    period_number: number,
    start_date: `${year}-${pad(month)}-01`,
    end_date: `${year}-${pad(month)}-${pad(lastDay)}`,
    status,
    ar_cutoff_date: `${year}-${pad(month)}-${pad(lastDay)}`,
    ap_cutoff_date: apText,
  };
}

const FISCAL_YEAR = {
  id: FISCAL_YEAR_ID,
  name: "FY 2026/27",
  start_month: 4,
  start_date: "2026-04-01",
  end_date: "2027-03-31",
  status: "OPEN",
  periods: [
    period(1, "OPEN"),
    period(2, "OPEN"),
    ...Array.from({ length: 10 }, (_, i) => period(i + 3, "CLOSED")),
  ],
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

interface AccountMockState {
  patchBody: Record<string, unknown> | null;
  patchId: string | null;
}

async function mockAccounts(page: Page, state?: AccountMockState) {
  await page.route("**/api/v1/accounts**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/accounts") {
      return json(route, JSON.parse(pagePayload(ACCOUNTS)));
    }
    if (
      request.method() === "PATCH" &&
      /^\/api\/v1\/accounts\/[^/]+$/.test(url.pathname)
    ) {
      const id = url.pathname.split("/").pop() ?? "";
      const body = request.postDataJSON() as Record<string, unknown>;
      if (state) {
        state.patchBody = body;
        state.patchId = id;
      }
      const record = ACCOUNTS.find((row) => row.id === id) ?? ACCOUNTS[0];
      return json(route, { ...record, ...body }, 200, '"2"');
    }
    if (
      request.method() === "GET" &&
      /^\/api\/v1\/accounts\/[^/]+$/.test(url.pathname)
    ) {
      const id = url.pathname.split("/").pop();
      const record = ACCOUNTS.find((row) => row.id === id) ?? ACCOUNTS[0];
      return json(route, record, 200, '"1"');
    }
    return route.fallback();
  });
}

type AccountMockRecord = (typeof ACCOUNTS)[number];

/** List mock that honours page/page_size over a code-sorted dataset. */
async function mockAccountsPaged(page: Page, records: AccountMockRecord[]) {
  const sorted = [...records].sort((a, b) => a.code.localeCompare(b.code));
  await page.route("**/api/v1/accounts**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/accounts") {
      const pageNumber = Number(url.searchParams.get("page") ?? "1") || 1;
      const pageSize = Number(url.searchParams.get("page_size") ?? "20") || 20;
      const start = (pageNumber - 1) * pageSize;
      return json(route, {
        data: sorted.slice(start, start + pageSize),
        pagination: {
          page: pageNumber,
          page_size: pageSize,
          total: sorted.length,
          pages: Math.max(1, Math.ceil(sorted.length / pageSize)),
        },
      });
    }
    return route.fallback();
  });
}

interface JournalMockState {
  postBody: Record<string, unknown> | null;
  reverseId: string | null;
}

async function mockJournals(page: Page, state: JournalMockState) {
  const created = {
    ...JOURNALS[0],
    id: NEW_JOURNAL_ID,
    journal_number: "JE-2026-099",
    lines: journalLines(),
  };
  const imported = {
    ...JOURNALS[0],
    id: IMPORTED_JOURNAL_ID,
    journal_number: "JE-2026-100",
    description: "CSV import",
    lines: journalLines(),
  };
  const byId = new Map([
    ...JOURNALS.map((row) => [row.id, row] as const),
    [NEW_JOURNAL_ID, created] as const,
    [IMPORTED_JOURNAL_ID, imported] as const,
  ]);

  await page.route("**/api/v1/journals**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      request.method() === "POST" &&
      url.pathname === "/api/v1/journals/import"
    ) {
      return json(route, imported, 201);
    }
    if (request.method() === "GET" && url.pathname === "/api/v1/journals") {
      return json(route, JSON.parse(pagePayload(JOURNALS.slice(0, 3))));
    }
    if (request.method() === "POST" && url.pathname === "/api/v1/journals") {
      state.postBody = request.postDataJSON() as Record<string, unknown>;
      return json(route, created, 201);
    }
    const reverseMatch = url.pathname.match(
      /^\/api\/v1\/journals\/([^/]+)\/reverse$/,
    );
    if (request.method() === "POST" && reverseMatch) {
      state.reverseId = reverseMatch[1] ?? "";
      return json(route, JOURNALS[3], 201);
    }
    if (
      request.method() === "GET" &&
      /^\/api\/v1\/journals\/[^/]+$/.test(url.pathname)
    ) {
      const id = url.pathname.split("/").pop() ?? "";
      const record = byId.get(id) ?? JOURNALS[0];
      return json(route, record);
    }
    return route.fallback();
  });
}

function templateLines() {
  return [
    {
      id: "00000000-0000-0000-0000-000000004901",
      line_number: 1,
      account_id: ACCOUNT_CASH_ID,
      account_code: "1100",
      account_name: "Cash at Bank",
      description: null,
      debit: "5000.0000",
      credit: "0.0000",
    },
    {
      id: "00000000-0000-0000-0000-000000004902",
      line_number: 2,
      account_id: ACCOUNT_REVENUE_ID,
      account_code: "4100",
      account_name: "Sales Revenue",
      description: "Accrual revenue",
      debit: "0.0000",
      credit: "5000.0000",
      dimensions: [
        {
          dimension_id: DEPT_DIM_ID,
          dimension_code: "DEPT",
          value_id: OPS_VALUE_ID,
          value_code: "OPS",
        },
      ],
    },
  ];
}

const TEMPLATES = [
  {
    id: TEMPLATE_ACTIVE_ID,
    name: "Month End Accrual",
    description: "Month end accrual",
    is_active: true,
    lines: templateLines(),
  },
  {
    id: TEMPLATE_INACTIVE_ID,
    name: "Old Accrual",
    description: "Superseded accrual",
    is_active: false,
    lines: [],
  },
];

async function mockJournalTemplates(page: Page) {
  await page.route("**/api/v1/journal-templates**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      request.method() === "GET" &&
      url.pathname === "/api/v1/journal-templates"
    ) {
      return json(route, JSON.parse(pagePayload(TEMPLATES)));
    }
    const match = url.pathname.match(
      /^\/api\/v1\/journal-templates\/([^/]+)$/,
    );
    if (request.method() === "GET" && match) {
      const record = TEMPLATES.find((row) => row.id === match[1]) ?? TEMPLATES[0];
      return json(route, record);
    }
    return route.fallback();
  });
}

async function mockDimRegistry(page: Page) {
  await page.route("**/api/v1/dimensions**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/dimensions") {
      return json(
        route,
        JSON.parse(
          pagePayload([
            {
              id: DEPT_DIM_ID,
              code: "DEPT",
              name: "Department",
              required_for: "PL_ONLY",
              default_value_id: null,
              is_active: true,
            },
          ]),
        ),
      );
    }
    if (
      request.method() === "GET" &&
      url.pathname === `/api/v1/dimensions/${DEPT_DIM_ID}/values`
    ) {
      return json(
        route,
        JSON.parse(
          pagePayload([
            {
              id: OPS_VALUE_ID,
              dimension_id: DEPT_DIM_ID,
              code: "OPS",
              name: "Operations",
              is_active: true,
            },
          ]),
        ),
      );
    }
    return route.fallback();
  });
}

async function mockFiscalCalendar(page: Page) {
  await page.route("**/api/v1/fiscal-years**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/fiscal-years") {
      return json(route, [FISCAL_YEAR]);
    }
    return route.fallback();
  });
  await page.route("**/api/v1/accounting-settings**", async (route) => {
    const request = route.request();
    if (request.method() === "GET") {
      return json(route, { fiscal_year_start_month: 4, ap_cutoff_days: 5 });
    }
    if (request.method() === "PATCH") {
      const body = request.postDataJSON() as Record<string, unknown>;
      return json(route, body);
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

test("accounts list renders system accounts with flags", async ({ page }) => {
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccounts(page);

  await page.goto("/finance/accounts");

  await expect(
    page.getByRole("heading", { name: "Accounts", exact: true }),
  ).toBeVisible();
  const table = page.locator(".data-table");
  await expect(table.getByText("1100", { exact: true })).toBeVisible();
  await expect(table.getByText("Cash at Bank")).toBeVisible();
  await expect(table.getByText("System").first()).toBeVisible();
  await expect(table.locator("tbody").getByText("Header")).toBeVisible();
  await expect(table.locator("tbody").getByText("Control")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "New account" }),
  ).toBeVisible();
});

test("accounts list collapses and expands header groups", async ({ page }) => {
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccounts(page);

  await page.goto("/finance/accounts");

  const table = page.locator(".data-table");
  await expect(table.getByText("Cash at Bank")).toBeVisible();
  await page.getByTestId("account-toggle-1000").click();
  await expect(table.getByText("Cash at Bank")).toHaveCount(0);
  await expect(table.getByText("Accounts Receivable")).toHaveCount(0);
  await page.getByRole("button", { name: "Expand all" }).click();
  await expect(table.getByText("Cash at Bank")).toBeVisible();
});

test("accounts list fetches every page and renders parent before indented child", async ({
  page,
}) => {
  const parentId = "00000000-0000-0000-0000-000000001006";
  const childId = "00000000-0000-0000-0000-000000001007";
  const flags = { is_header: false, is_control: false, is_system: false, is_active: true };
  const fillers: AccountMockRecord[] = Array.from({ length: 100 }, (_, i) => ({
    id: `00000000-0000-0000-0000-00000000${3000 + i}`,
    code: `${2000 + i}`,
    name: `Filler ${2000 + i}`,
    account_type: "EXPENSE",
    parent_id: null,
    ...flags,
  }));
  const records: AccountMockRecord[] = [
    {
      id: childId,
      code: "1000",
      name: "Nested Child",
      account_type: "EXPENSE",
      parent_id: parentId,
      ...flags,
    },
    ...fillers,
    {
      id: parentId,
      code: "9000",
      name: "Late Parent",
      account_type: "EXPENSE",
      parent_id: null,
      ...flags,
      is_header: true,
    },
  ];
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccountsPaged(page, records);

  await page.goto("/finance/accounts");

  // Sorted by code the child (1000) is on the first server page but its
  // parent (9000) is last, past page_size=100, so a single-page fetch can
  // neither show the parent nor indent the child.
  const parentIndent = page.getByTestId("account-indent-9000");
  const childIndent = page.getByTestId("account-indent-1000");
  await expect(parentIndent).toBeVisible();
  await expect(childIndent).toBeVisible();
  await expect(parentIndent).toHaveCSS("padding-left", "0px");
  await expect(childIndent).toHaveCSS("padding-left", "18px");
  await expect(page.getByText("102 records")).toBeVisible();

  const order = await page
    .locator('[data-testid^="account-indent-"]')
    .evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("data-testid")),
    );
  const parentIndex = order.indexOf("account-indent-9000");
  expect(parentIndex).toBeGreaterThanOrEqual(0);
  expect(order.indexOf("account-indent-1000")).toBe(parentIndex + 1);
});

test("journal entry disables posting until balanced and posts decimal strings", async ({
  page,
}) => {
  const state: JournalMockState = { postBody: null, reverseId: null };
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccounts(page);
  await mockJournals(page, state);

  await page.goto("/finance/journals/new");
  await expect(
    page.getByRole("heading", { name: "New journal" }),
  ).toBeVisible();

  await selectLineAccount(page, 1, "1100", "Cash at Bank");
  await selectLineAccount(page, 2, "4100", "Sales Revenue");

  await page.locator("#journal-line-0-debit").fill("100.00");
  await page.locator("#journal-line-1-credit").fill("50.00");

  await expect(page.getByText(/Out of balance/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Post" }),
  ).toBeDisabled();

  await page.getByRole("button", { name: "Add line" }).click();
  await expect(page.locator("#journal-line-2-account")).toBeVisible();
  await page.getByRole("button", { name: "Remove line 3" }).click();
  await expect(page.locator("#journal-line-2-account")).toHaveCount(0);

  await page.locator("#journal-line-1-credit").fill("100.00");
  await expect(page.locator(".journal-balanced")).toBeVisible();
  await expect(page.getByRole("button", { name: "Post" })).toBeEnabled();

  await page.getByRole("button", { name: "Post" }).click();

  await expect
    .poll(() => state.postBody)
    .not.toBeNull();
  const body = state.postBody as {
    document_date: string;
    lines: { account_id: string; debit: string; credit: string }[];
  };
  expect(body.document_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(body.lines).toHaveLength(2);
  expect(body.lines[0]).toMatchObject({
    account_id: ACCOUNT_CASH_ID,
    debit: "100.00",
    credit: "0.00",
  });
  expect(body.lines[1]).toMatchObject({
    account_id: ACCOUNT_REVENUE_ID,
    debit: "0.00",
    credit: "100.00",
  });
  await expect(page).toHaveURL(
    new RegExp(`/finance/journals/${NEW_JOURNAL_ID}$`),
  );
});

test("journal list shows closing marker, reverse action and reversed-by link", async ({
  page,
}) => {
  const state: JournalMockState = { postBody: null, reverseId: null };
  await mockSession(page, FULL_PERMISSIONS);
  await mockJournals(page, state);

  await page.goto("/finance/journals");

  const table = page.locator(".data-table");
  await expect(table.getByText("JE-2026-002")).toBeVisible();
  await expect(table.locator("tbody").getByText("Closing")).toBeVisible();
  await expect(table.getByText(/Reversed by/)).toBeVisible();
  await expect(
    table.getByRole("button", { name: "Reverse" }).first(),
  ).toBeVisible();

  await table.getByRole("button", { name: "Reverse" }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Reverse journal" }),
  ).toBeVisible();
  await dialog.getByPlaceholder("e.g. Posted in error").fill("POSTED IN ERROR");
  await dialog.getByRole("button", { name: "Reverse" }).click();

  await expect.poll(() => state.reverseId).toBe(JOURNAL_1_ID);
});

test("CSV import posts and opens the created journal", async ({ page }) => {
  const state: JournalMockState = { postBody: null, reverseId: null };
  await mockSession(page, FULL_PERMISSIONS);
  await mockJournals(page, state);

  await page.goto("/finance/journals");

  await page.locator('input[type="file"]').setInputFiles({
    name: "journal.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("account,debit,credit,description\n1100,100.00,0,Receipt\n4100,0,100.00,Sale\n"),
  });

  await expect(page).toHaveURL(
    new RegExp(`/finance/journals/${IMPORTED_JOURNAL_ID}$`),
  );
  await expect(
    page.getByRole("heading", { name: "JE-2026-100" }),
  ).toBeVisible();
});

test("periods page renders cutoffs and disables out-of-order closes", async ({
  page,
}) => {
  await mockSession(page, FULL_PERMISSIONS);
  await mockFiscalCalendar(page);

  await page.goto("/finance/periods");

  await expect(
    page.getByRole("heading", { name: "Periods", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "FY 2026/27", exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/2026-05-05/)).toBeVisible();

  const aprilRow = page
    .locator(".data-table tbody tr")
    .filter({ hasText: "2026-04-01 to 2026-04-30" });
  const mayRow = page
    .locator(".data-table tbody tr")
    .filter({ hasText: "2026-05-01 to 2026-05-31" });
  await expect(aprilRow.getByText("2026/27-01", { exact: true })).toBeVisible();
  await expect(aprilRow.getByRole("button", { name: "Close" })).toBeEnabled();
  await expect(mayRow.getByText("2026/27-02", { exact: true })).toBeVisible();
  await expect(mayRow.getByRole("button", { name: "Close" })).toBeDisabled();
  await expect(
    page
      .locator(".data-table tbody tr")
      .last()
      .getByText("2026/27-12", { exact: true }),
  ).toBeVisible();

  if (process.env.SCREENSHOT_DIR)
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/01-periods-screen.png`,
      fullPage: true,
    });

  await aprilRow.getByRole("button", { name: "Close" }).click();
  const closeDialog = page.getByRole("dialog");
  await expect(
    closeDialog.getByText(
      "Period 2026/27-01 · 2026-04-01 to 2026-04-30. Ordinary postings to this period are then rejected.",
    ),
  ).toBeVisible();

  if (process.env.SCREENSHOT_DIR)
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/02-close-period-dialog.png`,
      fullPage: true,
    });

  await closeDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(closeDialog).toBeHidden();

  const juneRow = page
    .locator(".data-table tbody tr")
    .filter({ hasText: "2026-06-01 TO 2026-06-30" });
  await juneRow.getByRole("button", { name: "Reopen" }).click();
  const reopenDialog = page.getByRole("dialog");
  await expect(
    reopenDialog.getByText(
      "Period 2026/27-03 · 2026-06-01 to 2026-06-30. The reopen is audited with your reason.",
    ),
  ).toBeVisible();
  await reopenDialog
    .getByRole("button", { name: "Close reopen confirmation" })
    .click();
  await expect(reopenDialog).toBeHidden();

  await expect(
    page.getByRole("button", { name: "Close fiscal year" }),
  ).toBeDisabled();
  await expect(page.getByText(/Close all 12 periods/)).toBeVisible();
  // Company accounting settings moved to System > Settings.
  await expect(
    page.getByText(/Company accounting settings moved to System/),
  ).toBeVisible();
  await expect(page.locator("#settings-ap-days")).toHaveCount(0);
  await expect(page.locator("#settings-start-month")).toHaveCount(0);
});

test("system account parent can be reassigned under a header", async ({
  page,
}) => {
  const state: AccountMockState = { patchBody: null, patchId: null };
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccounts(page, state);

  await page.goto(`/finance/accounts/${ACCOUNT_REVENUE_ID}`);

  await expect(page.locator("#account-parent")).toBeVisible();
  // System locks stay on type and flags; only the parent picker unlocks.
  await expect(page.locator("#account-type-input")).toBeDisabled();
  await expect(page.locator("#account-header")).toBeDisabled();
  await expect(page.locator("#account-active")).toBeDisabled();

  const browse = page.getByRole("button", { name: "Browse parent accounts" });
  await expect(browse).toBeEnabled();
  await browse.click();

  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Select parent account" }),
  ).toBeVisible();
  await dialog.getByPlaceholder("Search code or name").fill("1000");
  await dialog.getByRole("row").filter({ hasText: "Assets" }).click();

  await expect(page.locator("#account-parent")).toHaveValue("1000 · Assets");
  await expect(
    page.getByRole("button", { name: "Clear parent account" }),
  ).toBeEnabled();

  await page.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => state.patchBody).not.toBeNull();
  expect(state.patchId).toBe(ACCOUNT_REVENUE_ID);
  expect(state.patchBody).toMatchObject({ parent_id: ACCOUNT_ASSETS_ID });
  await expect(page).toHaveURL(/\/finance\/accounts$/);
});

test("journal line description defaults to the picked account name", async ({
  page,
}) => {
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccounts(page);

  await page.goto("/finance/journals/new");
  await expect(
    page.getByRole("heading", { name: "New journal" }),
  ).toBeVisible();

  await selectLineAccount(page, 1, "1100", "Cash at Bank");
  const description = page.locator("#journal-line-0-description");
  await expect(description).toHaveValue("Cash at Bank");

  // A still-default description follows a re-pick.
  await selectLineAccount(page, 1, "4100", "Sales Revenue");
  await expect(description).toHaveValue("Sales Revenue");

  // Text typed by the user is never overwritten by a re-pick.
  await description.fill("Custom note");
  await selectLineAccount(page, 1, "1100", "Cash at Bank");
  await expect(description).toHaveValue("Custom note");
});

test("journal account column gives the lookup input a usable width", async (
  { page },
  testInfo,
) => {
  const viewport = page.viewportSize() ?? { width: 0, height: 0 };
  if (viewport.width <= 980) {
    test.skip(
      true,
      `Account column width is a desktop layout check; ${testInfo.project.name} runs at ${viewport.width}px.`,
    );
    return;
  }

  await mockSession(page, FULL_PERMISSIONS);
  await mockAccounts(page);

  await page.goto("/finance/journals/new");
  await expect(
    page.getByRole("heading", { name: "New journal" }),
  ).toBeVisible();

  const box = await page.locator("#journal-line-0-account").boundingBox();
  expect(box).not.toBeNull();
  expect(box?.width ?? 0).toBeGreaterThanOrEqual(190);
});

test("journal line inputs use document-edit density", async ({ page, isMobile }) => {
  // Touch screens keep finger-sized controls in both densities.
  const controlLimit = isMobile ? 40 : 28;
  const rowLimit = isMobile ? 51 : 39;
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccounts(page);

  await page.goto("/finance/journals/new");
  await expect(
    page.getByRole("heading", { name: "New journal" }),
  ).toBeVisible();

  await page.evaluate(() => {
    document.documentElement.dataset.density = "compact";
  });
  const inputIds = [
    "#journal-line-0-account",
    "#journal-line-0-description",
    "#journal-line-0-debit",
    "#journal-line-0-credit",
  ];
  const heights: Record<string, number | null> = {};
  for (const id of inputIds) {
    const box = await page.locator(id).boundingBox();
    heights[id] = box?.height ?? null;
    expect(box, `${id} has a bounding box`).not.toBeNull();
  }
  const browseBox = await page
    .getByRole("button", { name: "Browse account for line 1" })
    .boundingBox();
  const rowBox = await page
    .locator(".journal-lines-table tbody tr")
    .first()
    .boundingBox();

  const measured = JSON.stringify({
    heights,
    browseHeight: browseBox?.height ?? null,
    rowHeight: rowBox?.height ?? null,
  });
  for (const [id, height] of Object.entries(heights)) {
    expect(
      height ?? Number.POSITIVE_INFINITY,
      `${id} height at document density (<= ${controlLimit}px): ${measured}`,
    ).toBeLessThanOrEqual(controlLimit);
  }
  expect(
    browseBox?.height ?? Number.POSITIVE_INFINITY,
    `browse button height at document density (<= ${controlLimit}px): ${measured}`,
  ).toBeLessThanOrEqual(controlLimit);
  expect(
    rowBox?.height ?? Number.POSITIVE_INFINITY,
    `first journal line row height (<= ${rowLimit}px): ${measured}`,
  ).toBeLessThanOrEqual(rowLimit);
});

test("accounts route denies a session without the view scope", async ({
  page,
}) => {
  await mockSession(page, ["dashboard:view"]);
  await mockAccounts(page);

  await page.goto("/finance/accounts");

  await expect(page.getByText("No permission")).toBeVisible();
  await expect(page.getByText("accounting:account:view")).toBeVisible();
});

test("journal entry loads an active template and posts edited lines", async ({
  page,
}) => {
  const state: JournalMockState = { postBody: null, reverseId: null };
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccounts(page);
  await mockJournals(page, state);
  await mockJournalTemplates(page);
  await mockDimRegistry(page);

  await page.goto("/finance/journals/new");
  await expect(
    page.getByRole("heading", { name: "New journal" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Load template" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Select template" }),
  ).toBeVisible();
  await expect(dialog.getByText("Month End Accrual", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Month end accrual", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Old Accrual")).toHaveCount(0);
  await dialog
    .getByRole("row")
    .filter({ hasText: "Month End Accrual" })
    .click();

  await expect(page.locator("#journal-line-0-account")).toHaveValue(
    "1100 · Cash at Bank",
  );
  await expect(page.locator("#journal-line-1-account")).toHaveValue(
    "4100 · Sales Revenue",
  );
  await expect(page.locator("#journal-line-0-debit")).toHaveValue("5000.00");
  await expect(page.locator("#journal-line-1-credit")).toHaveValue("5000.00");
  // A null template description falls back to the account name, a typed
  // one is kept, and the journal-level description stays untouched.
  await expect(page.locator("#journal-line-0-description")).toHaveValue(
    "Cash at Bank",
  );
  await expect(page.locator("#journal-line-1-description")).toHaveValue(
    "Accrual revenue",
  );
  await expect(page.locator("#journal-description")).toHaveValue("");
  // The template line's dimension carries over selected and the line
  // summarises it behind the dimensions button (issue 46); POST stays
  // enabled either way (applicability is capture/default scope, DIM-03).
  await expect(
    page.getByTestId("journal-line-1-dimensions-button"),
  ).toContainText("1 dimension set");
  await expect(
    page.getByTestId("journal-line-1-dimension-chip-DEPT"),
  ).toContainText("DEPT=OPS");
  await page.getByTestId("journal-line-1-dimensions-button").click();
  const dimensionDialog = page.getByRole("dialog");
  await expect(
    dimensionDialog.getByRole("heading", { name: "Dimensions" }),
  ).toBeVisible();
  await expect(
    dimensionDialog.locator("#journal-line-1-dimension-DEPT"),
  ).toHaveValue(OPS_VALUE_ID);
  await dimensionDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".journal-balanced")).toBeVisible();
  await expect(page.getByRole("button", { name: "Post" })).toBeEnabled();

  await page.locator("#journal-line-0-debit").fill("6000.00");
  await page.locator("#journal-line-1-credit").fill("6000.00");
  await page.getByRole("button", { name: "Post" }).click();

  await expect.poll(() => state.postBody).not.toBeNull();
  const body = state.postBody as {
    lines: {
      account_id: string;
      debit: string;
      credit: string;
      dimensions?: { dimension_id: string; value_id: string }[];
    }[];
  };
  expect(body.lines).toHaveLength(2);
  expect(body.lines[0]).toMatchObject({
    account_id: ACCOUNT_CASH_ID,
    debit: "6000.00",
    credit: "0.00",
  });
  expect(body.lines[0]).not.toHaveProperty("dimensions");
  expect(body.lines[1]).toMatchObject({
    account_id: ACCOUNT_REVENUE_ID,
    debit: "0.00",
    credit: "6000.00",
  });
  expect(body.lines[1]?.dimensions).toEqual([
    { dimension_id: DEPT_DIM_ID, value_id: OPS_VALUE_ID },
  ]);
  await expect(page).toHaveURL(
    new RegExp(`/finance/journals/${NEW_JOURNAL_ID}$`),
  );
});

test("journal line dimension modal confirms, cancels and discards on Escape (issue 46)", async ({
  page,
}) => {
  const state: JournalMockState = { postBody: null, reverseId: null };
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccounts(page);
  await mockJournals(page, state);
  await mockDimRegistry(page);

  await page.goto("/finance/journals/new");
  await expect(
    page.getByRole("heading", { name: "New journal" }),
  ).toBeVisible();

  // A balance-sheet line: DEPT is PL_ONLY, so nothing applies to it and the
  // modal says so cleanly instead of rendering an empty form.
  await selectLineAccount(page, 1, "1100", "Cash at Bank");
  const lineOne = page.getByTestId("journal-line-0-dimensions-button");
  await expect(lineOne).toContainText("No dimensions set");
  await lineOne.click();
  let dialog = page.getByRole("dialog");
  await expect(
    dialog.getByText("NO DIMENSIONS APPLY TO THIS LINE."),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(lineOne).toContainText("No dimensions set");

  // An expense line prompts DEPT (DIM-03 hint stays as it was)...
  await selectLineAccount(page, 2, "5100", "Cost of Sales");
  const button = page.getByTestId("journal-line-1-dimensions-button");
  await expect(button).toContainText("No dimensions set");
  await expect(page.getByTestId("journal-dimension-hints")).toContainText(
    "Line 2: DEPT (Department) applies here but is not set",
  );

  // ...and Cancel discards the edit made in the modal.
  await button.click();
  dialog = page.getByRole("dialog");
  // The unset-dimension hint is shown while the field is still empty and
  // drops as soon as the user picks a value.
  await expect(dialog.getByText(/applies here but is not set/)).toBeVisible();
  await dialog
    .getByLabel("Department (DEPT) for line 2")
    .selectOption(OPS_VALUE_ID);
  await expect(dialog.getByText(/applies here but is not set/)).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(button).toContainText("No dimensions set");
  await expect(
    page.getByTestId("journal-line-1-dimension-chip-DEPT"),
  ).toHaveCount(0);

  // Escape discards it too, and focus goes back to the summary button.
  await button.click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("Department (DEPT) for line 2")
    .selectOption(OPS_VALUE_ID);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(button).toBeFocused();
  await expect(button).toContainText("No dimensions set");

  // Confirm writes the choice back to the line: the summary counts it and
  // the chip shows it without reopening the modal.
  await button.click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("Department (DEPT) for line 2")
    .selectOption(OPS_VALUE_ID);
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(button).toContainText("1 dimension set");
  await expect(
    page.getByTestId("journal-line-1-dimension-chip-DEPT"),
  ).toContainText("DEPT=OPS");
  await expect(page.getByTestId("journal-dimension-hints")).toHaveCount(0);

  // The posted payload still carries the line dimension (write path
  // unchanged by issue 46).
  await page.locator("#journal-line-0-debit").fill("100.00");
  await page.locator("#journal-line-1-credit").fill("100.00");
  await page.getByRole("button", { name: "Post" }).click();
  await expect.poll(() => state.postBody).not.toBeNull();
  const body = state.postBody as {
    lines: {
      account_id: string;
      dimensions?: { dimension_id: string; value_id: string }[];
    }[];
  };
  expect(body.lines[1]?.dimensions).toEqual([
    { dimension_id: DEPT_DIM_ID, value_id: OPS_VALUE_ID },
  ]);
  await expect(page).toHaveURL(
    new RegExp(`/finance/journals/${NEW_JOURNAL_ID}$`),
  );
});

test("journal template load warns before replacing typed lines", async ({
  page,
}) => {
  const state: JournalMockState = { postBody: null, reverseId: null };
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccounts(page);
  await mockJournals(page, state);
  await mockJournalTemplates(page);

  await page.goto("/finance/journals/new");
  await expect(
    page.getByRole("heading", { name: "New journal" }),
  ).toBeVisible();

  await page.locator("#journal-line-0-debit").fill("123.00");

  await page.getByRole("button", { name: "Load template" }).click();
  let dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Select template" }),
  ).toBeVisible();
  await dialog
    .getByRole("row")
    .filter({ hasText: "Month End Accrual" })
    .click();

  const confirm = page.getByRole("dialog");
  await expect(
    confirm.getByRole("heading", { name: "Replace lines" }),
  ).toBeVisible();
  await expect(
    confirm.getByText(/current lines will be replaced/),
  ).toBeVisible();
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();
  await expect(page.locator("#journal-line-0-debit")).toHaveValue("123.00");

  await page.getByRole("button", { name: "Load template" }).click();
  dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Select template" }),
  ).toBeVisible();
  await dialog
    .getByRole("row")
    .filter({ hasText: "Month End Accrual" })
    .click();

  await expect(
    page
      .getByRole("dialog")
      .getByRole("heading", { name: "Replace lines" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Replace lines" }).click();

  await expect(page.locator("#journal-line-0-account")).toHaveValue(
    "1100 · Cash at Bank",
  );
  await expect(page.locator("#journal-line-0-debit")).toHaveValue("5000.00");
  await expect(page.locator("#journal-line-1-credit")).toHaveValue("5000.00");
});

test("journal line copy duplicates values and dimensions after the original (issue 63)", async ({
  page,
}) => {
  const state: JournalMockState = { postBody: null, reverseId: null };
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccounts(page);
  await mockJournals(page, state);
  await mockDimRegistry(page);

  await page.goto("/finance/journals/new");
  await expect(
    page.getByRole("heading", { name: "New journal" }),
  ).toBeVisible();

  // Line 1: expense account, amount, a typed description and a dimension.
  await selectLineAccount(page, 1, "5100", "Cost of Sales");
  await page.locator("#journal-line-0-debit").fill("100.00");
  await page.locator("#journal-line-0-description").fill("Copy source");
  const sourceDimensions = page.getByTestId("journal-line-0-dimensions-button");
  await sourceDimensions.click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("Department (DEPT) for line 1")
    .selectOption(OPS_VALUE_ID);
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(sourceDimensions).toContainText("1 dimension set");

  // Line 2 balances the journal (an asset line, so no dimension hint).
  await selectLineAccount(page, 2, "1100", "Cash at Bank");
  await page.locator("#journal-line-1-credit").fill("100.00");
  await expect(page.locator(".journal-balanced")).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy line 1" })).toBeVisible();

  // Copy line 1: the duplicate lands directly after it and carries every
  // value, including the dimension.
  await page.getByTestId("journal-line-0-copy").click();
  await expect(
    page.locator(".journal-lines-table tbody tr"),
  ).toHaveCount(3);
  await expect(page.locator("#journal-line-1-account")).toHaveValue(
    "5100 · Cost of Sales",
  );
  await expect(page.locator("#journal-line-1-debit")).toHaveValue("100.00");
  await expect(page.locator("#journal-line-1-description")).toHaveValue(
    "Copy source",
  );
  const copyDimensions = page.getByTestId("journal-line-1-dimensions-button");
  await expect(copyDimensions).toContainText("1 dimension set");
  await expect(
    page.getByTestId("journal-line-1-dimension-chip-DEPT"),
  ).toContainText("DEPT=OPS");
  // The original is untouched and the old line 2 moved down to line 3.
  await expect(page.locator("#journal-line-0-debit")).toHaveValue("100.00");
  await expect(page.locator("#journal-line-2-credit")).toHaveValue("100.00");

  // Screenshot 1: the copy action and the inserted duplicate, values carried.
  if (process.env.SCREENSHOT_DIR)
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/01-journal-line-copy.png`,
      fullPage: true,
    });

  // Fresh identity: editing the copy never touches the original, and the
  // copy goes through the same balance validation as a manual line.
  await page.locator("#journal-line-1-debit").fill("60.00");
  await expect(page.locator("#journal-line-0-debit")).toHaveValue("100.00");
  await expect(page.getByText(/Out of balance/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Post" })).toBeDisabled();

  await page.locator("#journal-line-2-credit").fill("160.00");
  await expect(page.locator(".journal-balanced")).toBeVisible();
  await expect(page.getByRole("button", { name: "Post" })).toBeEnabled();

  // Screenshot 2: the edited copy balanced and ready to post.
  if (process.env.SCREENSHOT_DIR)
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/02-journal-line-copy-balanced.png`,
      fullPage: true,
    });

  await page.getByRole("button", { name: "Post" }).click();
  await expect.poll(() => state.postBody).not.toBeNull();
  const body = state.postBody as {
    lines: {
      account_id: string;
      debit: string;
      credit: string;
      description: string | null;
      dimensions?: { dimension_id: string; value_id: string }[];
    }[];
  };
  expect(body.lines).toHaveLength(3);
  expect(body.lines[0]).toMatchObject({
    account_id: ACCOUNT_COGS_ID,
    debit: "100.00",
    credit: "0.00",
    description: "Copy source",
  });
  expect(body.lines[0]?.dimensions).toEqual([
    { dimension_id: DEPT_DIM_ID, value_id: OPS_VALUE_ID },
  ]);
  expect(body.lines[1]).toMatchObject({
    account_id: ACCOUNT_COGS_ID,
    debit: "60.00",
    credit: "0.00",
    description: "Copy source",
  });
  expect(body.lines[1]?.dimensions).toEqual([
    { dimension_id: DEPT_DIM_ID, value_id: OPS_VALUE_ID },
  ]);
  expect(body.lines[2]).toMatchObject({
    account_id: ACCOUNT_CASH_ID,
    credit: "160.00",
  });
  await expect(page).toHaveURL(
    new RegExp(`/finance/journals/${NEW_JOURNAL_ID}$`),
  );
});

test("journal line actions stay in their column (issue 111)", async ({ page }) => {
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccounts(page);
  await mockJournals(page, { postBody: null, reverseId: null });
  await page.goto("/finance/journals/new");
  await expect(page.locator(".journal-lines-table .col-remove button").first()).toBeVisible();
  for (const density of ["comfy", "compact"]) {
    await page
      .locator("html")
      .evaluate((root, value) => root.setAttribute("data-density", value), density);
    expect(await overlappingCells(page.locator(".journal-lines-table"))).toEqual([]);
  }
});

test("journal line copy works without the post permission and posting stays disabled (issue 63)", async ({
  page,
}) => {
  const state: JournalMockState = { postBody: null, reverseId: null };
  const createOnly = FULL_PERMISSIONS.filter(
    (permission) => permission !== "accounting:journal:post",
  );
  await mockSession(page, createOnly);
  await mockAccounts(page);
  await mockJournals(page, state);

  await page.goto("/finance/journals/new");
  await expect(
    page.getByText("accounting:journal:post IS REQUIRED TO POST A JOURNAL."),
  ).toBeVisible();

  await selectLineAccount(page, 1, "1100", "Cash at Bank");
  await page.locator("#journal-line-0-debit").fill("40.00");
  await page.getByTestId("journal-line-0-copy").click();
  await expect(page.locator("#journal-line-1-account")).toHaveValue(
    "1100 · Cash at Bank",
  );
  await expect(page.locator("#journal-line-1-debit")).toHaveValue("40.00");

  // Editing the copy leaves the original alone; the unsaved-changes marker
  // follows the copied values just as it does a manually typed line.
  await page.locator("#journal-line-1-debit").fill("10.00");
  await expect(page.locator("#journal-line-0-debit")).toHaveValue("40.00");
  await expect(page.getByText("Unsaved", { exact: true })).toBeVisible();

  // Balance the journal on the leftover blank line: still no posting.
  await selectLineAccount(page, 3, "4100", "Sales Revenue");
  await page.locator("#journal-line-2-credit").fill("50.00");
  await expect(page.locator(".journal-balanced")).toBeVisible();
  await expect(page.getByRole("button", { name: "Post" })).toBeDisabled();
  expect(state.postBody).toBeNull();
});

test("a copied blank line counts as changed for template replacement (issue 63)", async ({
  page,
}) => {
  const state: JournalMockState = { postBody: null, reverseId: null };
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccounts(page);
  await mockJournals(page, state);
  await mockJournalTemplates(page);

  await page.goto("/finance/journals/new");
  await expect(
    page.getByRole("heading", { name: "New journal" }),
  ).toBeVisible();

  // Copying a blank line is treated exactly like adding one: the form is no
  // longer the pristine pair, so loading a template must confirm first.
  await page.getByTestId("journal-line-0-copy").click();
  await expect(page.locator(".journal-lines-table tbody tr")).toHaveCount(3);
  await page.getByRole("button", { name: "Load template" }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("row")
    .filter({ hasText: "Month End Accrual" })
    .click();
  const confirm = page.getByRole("dialog");
  await expect(
    confirm.getByRole("heading", { name: "Replace lines" }),
  ).toBeVisible();
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".journal-lines-table tbody tr")).toHaveCount(3);
});

