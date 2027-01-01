import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const ACCOUNT_CASH_ID = "00000000-0000-0000-0000-000000001002";
const ACCOUNT_REVENUE_ID = "00000000-0000-0000-0000-000000001004";
const JOURNAL_1_ID = "00000000-0000-0000-0000-000000002001";
const TEMPLATE_ID = "00000000-0000-0000-0000-000000004001";
const RUN_OVERDUE_ID = "00000000-0000-0000-0000-000000004101";
const RUN_SUB_ID = "00000000-0000-0000-0000-000000004102";
const RUN_POSTED_ID = "00000000-0000-0000-0000-000000004103";
const REV_EXCEPTION_ID = "00000000-0000-0000-0000-000000004201";
const REV_POSTED_ID = "00000000-0000-0000-0000-000000004202";
const REV_SCHEDULED_ID = "00000000-0000-0000-0000-000000004203";
const REV_CANCELLED_ID = "00000000-0000-0000-0000-000000004204";
const EXCEPTION_JOURNAL_ID = "00000000-0000-0000-0000-000000002777";
const POSTED_JOURNAL_ID = "00000000-0000-0000-0000-000000002500";
const NEW_JOURNAL_ID = "00000000-0000-0000-0000-000000002501";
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
  "accounting:settings:view",
  "accounting:vat:view",
  "accounting:template:view",
  "accounting:template:edit",
  "accounting:recurring:view",
  "accounting:recurring:edit",
  "accounting:recurring:post",
  "accounting:recurring:skip",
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
    id: ACCOUNT_REVENUE_ID,
    code: "4100",
    name: "Sales Revenue",
    account_type: "REVENUE",
    parent_id: null,
    is_header: false,
    is_control: false,
    is_system: true,
    is_active: true,
    description: null,
  },
];

function daysFromNow(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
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

async function mockDimensions(page: Page) {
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

interface LineInput {
  account_id: string;
  debit: string;
  credit: string;
  description?: string | null;
}

function accountById(id: string) {
  return ACCOUNTS.find((row) => row.id === id) ?? ACCOUNTS[0];
}

function toTemplateLines(lines: LineInput[]) {
  return lines.map((line, index) => ({
    id: `00000000-0000-0000-0000-000000004901${index}`,
    line_number: index + 1,
    account_id: line.account_id,
    account_code: accountById(line.account_id).code,
    account_name: accountById(line.account_id).name,
    description: line.description ?? null,
    debit: line.debit,
    credit: line.credit,
  }));
}

function balancedLines(debit: string, credit: string) {
  return toTemplateLines([
    { account_id: ACCOUNT_CASH_ID, debit, credit: "0.00", description: "Cash" },
    { account_id: ACCOUNT_REVENUE_ID, debit: "0.00", credit, description: "Revenue" },
  ]);
}

interface TemplateMockState {
  postBody: Record<string, unknown> | null;
}

async function mockTemplates(page: Page, state: TemplateMockState) {
  let record: Record<string, unknown> | null = null;
  await page.route("**/api/v1/journal-templates**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/journal-templates") {
      return json(route, JSON.parse(pagePayload(record ? [record] : [])));
    }
    if (request.method() === "POST" && url.pathname === "/api/v1/journal-templates") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.postBody = body;
      record = {
        id: TEMPLATE_ID,
        name: body.name,
        description: body.description ?? null,
        is_active: true,
        lines: toTemplateLines((body.lines ?? []) as LineInput[]),
      };
      return json(route, record, 201);
    }
    const match = url.pathname.match(/^\/api\/v1\/journal-templates\/([^/]+)(\/deactivate)?$/);
    if (match && record) {
      if (request.method() === "GET") {
        return json(route, record);
      }
      if (request.method() === "PATCH") {
        const body = request.postDataJSON() as Record<string, unknown>;
        record = {
          ...record,
          ...body,
          lines: body.lines ? toTemplateLines(body.lines as LineInput[]) : record.lines,
        };
        return json(route, record);
      }
      if (request.method() === "POST" && match[2]) {
        record = { ...record, is_active: false };
        return json(route, record);
      }
    }
    return route.fallback();
  });
}

interface RecurringMockState {
  postBody: Record<string, unknown> | null;
}

async function mockRecurring(page: Page, state: RecurringMockState) {
  let record: Record<string, unknown> | null = null;
  await page.route("**/api/v1/recurring-journals**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/recurring-journals") {
      return json(route, JSON.parse(pagePayload(record ? [record] : [])));
    }
    if (request.method() === "POST" && url.pathname === "/api/v1/recurring-journals") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.postBody = body;
      record = {
        id: "00000000-0000-0000-0000-000000004051",
        name: body.name,
        template_id: body.template_id ?? null,
        frequency: body.frequency,
        posting_day: body.posting_day,
        start_date: body.start_date,
        end_date: body.end_date ?? null,
        next_run_date: daysFromNow(30),
        reversal_day: body.reversal_day,
        is_active: true,
        lines: body.lines
          ? toTemplateLines(body.lines as LineInput[])
          : balancedLines("250.00", "250.00"),
      };
      return json(route, record, 201);
    }
    return route.fallback();
  });
}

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

const JOURNAL_1 = {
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
};

interface WorkbenchMockState {
  patchBody: Record<string, unknown> | null;
  postId: string | null;
  skip: { id: string; reason: string } | null;
  cancel: { id: string; reason: string } | null;
}

interface MockRun {
  id: string;
  recurring_journal_id: string;
  recurring_name: string;
  due_date: string;
  status: string;
  journal_entry_id: string | null;
  journal_number: string | null;
  is_overdue: boolean;
  skip_reason: string | null;
  lines: ReturnType<typeof balancedLines>;
}

interface MockReversal {
  id: string;
  original_journal_id: string;
  original_journal_number: string;
  run_id: string;
  due_date: string;
  status: string;
  posted_journal_id: string | null;
}

async function mockWorkbench(page: Page, state: WorkbenchMockState) {
  const runs: MockRun[] = [
    {
      id: RUN_OVERDUE_ID,
      recurring_journal_id: "00000000-0000-0000-0000-000000004111",
      recurring_name: "Monthly Rent",
      due_date: daysFromNow(-5),
      status: "SUGGESTED",
      journal_entry_id: null,
      journal_number: null,
      is_overdue: true,
      skip_reason: null,
      lines: balancedLines("250.00", "250.00"),
    },
    {
      id: RUN_SUB_ID,
      recurring_journal_id: "00000000-0000-0000-0000-000000004112",
      recurring_name: "Quarterly Subscription",
      due_date: daysFromNow(0),
      status: "SUGGESTED",
      journal_entry_id: null,
      journal_number: null,
      is_overdue: false,
      skip_reason: null,
      lines: balancedLines("80.00", "80.00"),
    },
    {
      id: RUN_POSTED_ID,
      recurring_journal_id: "00000000-0000-0000-0000-000000004113",
      recurring_name: "Prior Rent",
      due_date: daysFromNow(-30),
      status: "POSTED",
      journal_entry_id: POSTED_JOURNAL_ID,
      journal_number: "JE-2026-500",
      is_overdue: false,
      skip_reason: null,
      lines: balancedLines("250.00", "250.00"),
    },
  ];

  const reversals: MockReversal[] = [
    {
      id: REV_EXCEPTION_ID,
      original_journal_id: EXCEPTION_JOURNAL_ID,
      original_journal_number: "JE-2026-777",
      run_id: RUN_POSTED_ID,
      due_date: daysFromNow(-1),
      status: "EXCEPTION",
      posted_journal_id: null,
    },
    {
      id: REV_POSTED_ID,
      original_journal_id: POSTED_JOURNAL_ID,
      original_journal_number: "JE-2026-500",
      run_id: RUN_POSTED_ID,
      due_date: daysFromNow(-20),
      status: "POSTED",
      posted_journal_id: "00000000-0000-0000-0000-000000002600",
    },
    {
      id: REV_SCHEDULED_ID,
      original_journal_id: JOURNAL_1_ID,
      original_journal_number: "JE-2026-001",
      run_id: RUN_POSTED_ID,
      due_date: daysFromNow(5),
      status: "SCHEDULED",
      posted_journal_id: null,
    },
    {
      id: REV_CANCELLED_ID,
      original_journal_id: "00000000-0000-0000-0000-000000002700",
      original_journal_number: "JE-2026-009",
      run_id: RUN_POSTED_ID,
      due_date: daysFromNow(-40),
      status: "CANCELLED",
      posted_journal_id: null,
    },
  ];

  await page.route("**/api/v1/recurring-journal-runs**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/recurring-journal-runs") {
      const status = url.searchParams.get("status");
      const filtered = status ? runs.filter((run) => run.status === status) : runs;
      return json(route, JSON.parse(pagePayload(filtered)));
    }
    const match = url.pathname.match(
      /^\/api\/v1\/recurring-journal-runs\/([^/]+)(\/(post|skip))?$/,
    );
    if (match) {
      const run = runs.find((row) => row.id === match[1]);
      if (!run) {
        return json(route, { error: { code: "not_found", message: "NOT FOUND" } }, 404);
      }
      if (request.method() === "PATCH") {
        const body = request.postDataJSON() as Record<string, unknown>;
        state.patchBody = body;
        run.lines = toTemplateLines((body.lines ?? []) as LineInput[]);
        return json(route, run);
      }
      if (request.method() === "POST" && match[3] === "post") {
        state.postId = run.id;
        run.status = "POSTED";
        run.journal_entry_id = NEW_JOURNAL_ID;
        run.journal_number = "JE-2026-501";
        run.is_overdue = false;
        return json(route, {
          ...JOURNAL_1,
          id: NEW_JOURNAL_ID,
          journal_number: "JE-2026-501",
        }, 201);
      }
      if (request.method() === "POST" && match[3] === "skip") {
        const body = request.postDataJSON() as Record<string, unknown>;
        state.skip = { id: run.id, reason: String(body.reason ?? "") };
        run.status = "SKIPPED";
        run.skip_reason = String(body.reason ?? "");
        run.is_overdue = false;
        return json(route, run);
      }
    }
    return route.fallback();
  });

  await page.route("**/api/v1/scheduled-reversals**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/scheduled-reversals") {
      const status = url.searchParams.get("status");
      const filtered = status
        ? reversals.filter((row) => row.status === status)
        : reversals;
      return json(route, JSON.parse(pagePayload(filtered)));
    }
    const match = url.pathname.match(
      /^\/api\/v1\/scheduled-reversals\/([^/]+)\/cancel$/,
    );
    if (request.method() === "POST" && match) {
      const reversal = reversals.find((row) => row.id === match[1]);
      const body = request.postDataJSON() as Record<string, unknown>;
      state.cancel = { id: match[1] ?? "", reason: String(body.reason ?? "") };
      if (reversal) {
        reversal.status = "CANCELLED";
        return json(route, reversal);
      }
    }
    return route.fallback();
  });
}

async function mockJournalDetail(page: Page) {
  await page.route("**/api/v1/journals**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const reversalMatch = url.pathname.match(
      /^\/api\/v1\/journals\/([^/]+)\/scheduled-reversal$/,
    );
    if (request.method() === "GET" && reversalMatch) {
      if (reversalMatch[1] === JOURNAL_1_ID) {
        return json(route, {
          id: REV_SCHEDULED_ID,
          original_journal_id: JOURNAL_1_ID,
          original_journal_number: "JE-2026-001",
          run_id: RUN_POSTED_ID,
          due_date: daysFromNow(5),
          status: "SCHEDULED",
          posted_journal_id: null,
        });
      }
      return json(
        route,
        { error: { code: "not_found", message: "NO SCHEDULED REVERSAL" } },
        404,
      );
    }
    if (
      request.method() === "GET" &&
      url.pathname === `/api/v1/journals/${JOURNAL_1_ID}`
    ) {
      return json(route, JOURNAL_1);
    }
    return route.fallback();
  });
}

async function selectLineAccount(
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
  await expect(page.locator(`#${idPrefix}-${lineNumber - 1}-account`)).toHaveValue(
    `${code} · ${name}`,
  );
}

test("template form gates saving until lines balance and posts decimal strings", async ({
  page,
}) => {
  const state: TemplateMockState = { postBody: null };
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccounts(page);
  await mockTemplates(page, state);

  await page.goto("/finance/templates/new");
  await expect(
    page.getByRole("heading", { name: "New template" }),
  ).toBeVisible();

  await page.locator("#template-name").fill("Monthly rent accrual");
  await selectLineAccount(page, "template-line", 1, "1100", "Cash at Bank");
  await selectLineAccount(page, "template-line", 2, "4100", "Sales Revenue");

  await page.locator("#template-line-0-debit").fill("100.00");
  await page.locator("#template-line-1-credit").fill("50.00");

  await expect(page.getByText(/Out of balance/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Save" }),
  ).toBeDisabled();

  await page.locator("#template-line-1-credit").fill("100.00");
  await expect(page.locator(".journal-balanced")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save" })).toBeEnabled();

  await page.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => state.postBody).not.toBeNull();
  const body = state.postBody as {
    name: string;
    lines: { account_id: string; debit: string; credit: string }[];
  };
  expect(body.name).toBe("Monthly rent accrual");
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
  await expect(page).toHaveURL(/\/finance\/templates$/);
  await expect(page.getByText("Monthly rent accrual")).toBeVisible();
});

test("recurring form saves frequency, posting day and reversal day", async ({
  page,
}) => {
  const state: RecurringMockState = { postBody: null };
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccounts(page);
  await mockDimensions(page);
  await mockTemplates(page, { postBody: null });
  await mockRecurring(page, state);

  await page.goto("/finance/recurring/new");
  await expect(
    page.getByRole("heading", { name: "New recurring journal" }),
  ).toBeVisible();

  await page.locator("#recurring-name").fill("Monthly rent");
  await page.locator("#recurring-frequency").selectOption("QUARTERLY");
  await page.locator("#recurring-posting-day").fill("15");
  await page.locator("#recurring-reversal-day").fill("2");
  await page.locator("#recurring-start-date").fill("2026-04-01");

  await selectLineAccount(page, "recurring-line", 1, "1100", "Cash at Bank");
  await selectLineAccount(page, "recurring-line", 2, "4100", "Sales Revenue");
  await page.locator("#recurring-line-0-debit").fill("250.00");
  await page.locator("#recurring-line-1-credit").fill("250.00");

  // Issue 46: the dimension is set in the pop-out modal behind the
  // line's summary button.
  await page.getByTestId("recurring-line-1-dimensions-button").click();
  await page
    .getByRole("dialog")
    .locator("#recurring-line-1-dimension-DEPT")
    .selectOption(OPS_VALUE_ID);
  await page.getByTestId("recurring-line-dimensions-confirm").click();
  await expect(
    page.getByTestId("recurring-line-1-dimension-chip-DEPT"),
  ).toContainText("DEPT=OPS");

  await expect(page.locator(".journal-balanced")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save" })).toBeEnabled();

  await page.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => state.postBody).not.toBeNull();
  const body = state.postBody as {
    name: string;
    template_id: string | null;
    frequency: string;
    posting_day: number;
    reversal_day: number;
    start_date: string;
    lines: {
      debit: string;
      credit: string;
      dimensions?: { dimension_id: string; value_id: string }[];
    }[];
  };
  expect(body).toMatchObject({
    name: "Monthly rent",
    template_id: null,
    frequency: "QUARTERLY",
    posting_day: 15,
    reversal_day: 2,
    start_date: "2026-04-01",
  });
  expect(body.lines[0]).toMatchObject({ debit: "250.00", credit: "0.00" });
  expect(body.lines[0]).not.toHaveProperty("dimensions");
  expect(body.lines[1]).toMatchObject({ debit: "0.00", credit: "250.00" });
  expect(body.lines[1]?.dimensions).toEqual([
    { dimension_id: DEPT_DIM_ID, value_id: OPS_VALUE_ID },
  ]);
  await expect(page).toHaveURL(/\/finance\/recurring$/);
});

test("workbench flags overdue, edits then posts a suggestion and skips with a reason", async ({
  page,
}) => {
  const state: WorkbenchMockState = {
    patchBody: null,
    postId: null,
    skip: null,
    cancel: null,
  };
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccounts(page);
  await mockWorkbench(page, state);

  await page.goto("/finance/workbench");
  await expect(
    page.getByRole("heading", { name: "Workbench" }),
  ).toBeVisible();

  const overdueRow = page
    .locator(".data-table tbody tr")
    .filter({ hasText: "Monthly Rent" });
  await expect(overdueRow.getByText("Overdue")).toBeVisible();

  // Edit the suggested lines before posting: amounts change, the schedule
  // and template do not.
  const subscriptionRow = page
    .locator(".data-table tbody tr")
    .filter({ hasText: "Quarterly Subscription" });
  await subscriptionRow.getByRole("button", { name: "Edit lines" }).click();
  const editDialog = page.getByRole("dialog");
  await expect(
    editDialog.getByRole("heading", { name: "Edit lines" }),
  ).toBeVisible();
  await page.locator("#run-line-0-debit").fill("300.00");
  await page.locator("#run-line-1-credit").fill("300.00");
  await editDialog.getByRole("button", { name: "Save lines" }).click();
  await expect.poll(() => state.patchBody).not.toBeNull();
  const patchBody = state.patchBody as {
    lines: { debit: string; credit: string }[];
  };
  expect(patchBody.lines[0]).toMatchObject({ debit: "300.00" });
  expect(patchBody.lines[1]).toMatchObject({ credit: "300.00" });
  await expect(editDialog).toBeHidden();

  // Skip requires a reason.
  await overdueRow.getByRole("button", { name: "Skip" }).click();
  const skipDialog = page.getByRole("dialog");
  await expect(
    skipDialog.getByRole("heading", { name: "Skip run" }),
  ).toBeVisible();
  await expect(
    skipDialog.getByRole("button", { name: "Skip run" }),
  ).toBeDisabled();
  await skipDialog
    .getByPlaceholder("e.g. Duplicate of another run")
    .fill("Duplicate run");
  await expect(
    skipDialog.getByRole("button", { name: "Skip run" }),
  ).toBeEnabled();
  await skipDialog.getByRole("button", { name: "Skip run" }).click();
  await expect
    .poll(() => state.skip)
    .toEqual({ id: RUN_OVERDUE_ID, reason: "Duplicate run" });
  await expect(skipDialog).toBeHidden();

  // Posting calls the endpoint and surfaces the created journal.
  await subscriptionRow.getByRole("button", { name: "Post" }).click();
  await expect.poll(() => state.postId).toBe(RUN_SUB_ID);
  await expect(
    page.getByRole("link", { name: "JE-2026-501" }).first(),
  ).toBeVisible();
  await expect(page.getByTestId("workbench-posted")).toContainText(
    "JE-2026-501",
  );
});

test("workbench cancels a reversal exception with a reason", async ({ page }) => {
  const state: WorkbenchMockState = {
    patchBody: null,
    postId: null,
    skip: null,
    cancel: null,
  };
  await mockSession(page, FULL_PERMISSIONS);
  await mockAccounts(page);
  await mockWorkbench(page, state);

  await page.goto("/finance/workbench");
  await expect(
    page.getByRole("heading", { name: "Workbench" }),
  ).toBeVisible();

  const exceptionRow = page
    .locator(".data-table tbody tr")
    .filter({ hasText: "JE-2026-777" });
  await expect(exceptionRow).toBeVisible();
  await expect(exceptionRow.getByText("Exception")).toBeVisible();
  await expect(
    page.getByText(/Reopen the period/),
  ).toBeVisible();

  await exceptionRow.getByRole("button", { name: "Cancel" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Cancel scheduled reversal" }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Cancel reversal" }),
  ).toBeDisabled();
  await dialog
    .getByPlaceholder("e.g. Duplicate of another run")
    .fill("Period reopened separately");
  await dialog.getByRole("button", { name: "Cancel reversal" }).click();

  await expect
    .poll(() => state.cancel)
    .toEqual({ id: REV_EXCEPTION_ID, reason: "Period reopened separately" });
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Exception", { exact: true })).toHaveCount(
    0,
  );
});

test("journal detail shows the scheduled reversal panel", async ({ page }) => {
  await mockSession(page, FULL_PERMISSIONS);
  await mockJournalDetail(page);

  await page.goto(`/finance/journals/${JOURNAL_1_ID}`);

  await expect(
    page.getByRole("heading", { name: "JE-2026-001" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Scheduled reversal" }),
  ).toBeVisible();
  await expect(page.getByText(daysFromNow(5))).toBeVisible();
  await expect(page.getByText("Scheduled").first()).toBeVisible();
});

test("templates route denies a session without the view scope", async ({
  page,
}) => {
  await mockSession(page, ["dashboard:view"]);

  await page.goto("/finance/templates");

  await expect(page.getByText("No permission")).toBeVisible();
  await expect(page.getByText("accounting:template:view")).toBeVisible();
});
