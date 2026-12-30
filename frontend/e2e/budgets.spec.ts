import { expect, test, type Page, type Route } from "@playwright/test";

import type { BudgetDetail } from "../src/features/budgets/api";
import { overlappingCells } from "./column-overlap";

type BudgetRow = BudgetDetail["rows"][number];

const YEAR_ID = "00000000-0000-0000-0000-000000000126";
const NEXT_YEAR_ID = "00000000-0000-0000-0000-000000000127";
const BUDGET_ID = "00000000-0000-0000-0000-000000002601";
const NEW_ID = "00000000-0000-0000-0000-000000002602";
const DIMENSION_ID = "00000000-0000-0000-0000-000000004801";
const VALUE_ID = "00000000-0000-0000-0000-000000004811";

const VIEW = [
  "dashboard:view",
  "accounting:settings:view",
  "accounting:account:view",
  "accounting:dimension:view",
  "accounting:budget:view",
];
const EDIT = [...VIEW, "accounting:budget:edit"];
const ACTIVATE = [...EDIT, "accounting:budget:activate"];

const YEARS = [
  { id: YEAR_ID, name: "FY2026", start_date: "2026-04-01", end_date: "2027-03-31", is_closed: false },
  {
    id: NEXT_YEAR_ID,
    name: "FY2027",
    start_date: "2027-04-01",
    end_date: "2028-03-31",
    is_closed: false,
  },
];

function account(index: number, code: string, name: string, type: string, extra = {}) {
  return {
    id: `00000000-0000-0000-0000-00000000${String(index).padStart(4, "0")}`,
    code,
    name,
    account_type: type,
    parent_id: null,
    is_header: false,
    is_control: false,
    is_system: false,
    is_active: true,
    description: null,
    ...extra,
  };
}

const SALES = account(1, "4010", "Trade sales", "REVENUE");
const WAGES = account(2, "6100", "Wages and salaries", "EXPENSE");
const RENT = account(3, "6200", "Rent and rates", "EXPENSE");
const ACCOUNTS = [
  SALES,
  WAGES,
  RENT,
  account(4, "1100", "Cash at bank", "ASSET"),
  account(5, "6000", "Overheads", "EXPENSE", { is_header: true }),
  account(6, "4900", "Sales control", "REVENUE", { is_control: true }),
];

function row(source: typeof SALES, amounts: (string | null)[]): BudgetRow {
  const filled = [...amounts, ...Array<null>(12 - amounts.length).fill(null)];
  const total = filled.reduce((sum, amount) => sum + Number(amount ?? 0), 0);
  return {
    account_id: source.id,
    account_code: source.code,
    account_name: source.name,
    account_type: source.account_type as BudgetRow["account_type"],
    dimensions: [],
    amounts: filled,
    total: total.toFixed(2),
  };
}

function budget(overrides: Partial<BudgetDetail> = {}): BudgetDetail {
  return {
    id: BUDGET_ID,
    fiscal_year_id: YEAR_ID,
    fiscal_year_name: "FY2026",
    version_number: 1,
    name: "Original plan",
    status: "DRAFT",
    notes: null,
    copied_from_id: null,
    activated_by: null,
    activated_at: null,
    created_by: "planner",
    created_at: "2026-12-01T09:00:00Z",
    updated_by: "planner",
    updated_at: "2026-12-02T09:00:00Z",
    periods: Array.from({ length: 12 }, (_, index) => {
      const month = new Date(Date.UTC(2026, 3 + index, 1));
      const end = new Date(Date.UTC(2026, 4 + index, 0));
      return {
        period_id: `00000000-0000-0000-0000-0000000050${String(index + 1).padStart(2, "0")}`,
        period_number: index + 1,
        start_date: month.toISOString().slice(0, 10),
        end_date: end.toISOString().slice(0, 10),
        income: "0.00",
        expenses: "0.00",
        profit: "0.00",
      };
    }),
    rows: [row(SALES, ["1000.00", "1100.00"]), row(WAGES, ["400.00"])],
    ...overrides,
  } as BudgetDetail;
}

interface Sent {
  method: string;
  path: string;
  body: Record<string, unknown> | null;
  ifMatch: string | undefined;
}

function json(route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers,
    body: JSON.stringify(body),
  });
}

function paged(data: unknown[]) {
  return { data, pagination: { page: 1, page_size: 20, total: data.length, pages: 1 } };
}

/** A small server for the page: it stores what is saved, as the real one does. */
async function mockApi(
  page: Page,
  permissions: string[],
  start: BudgetDetail = budget(),
  { failOn, user = {} }: { failOn?: string; user?: Record<string, unknown> } = {},
) {
  const sent: Sent[] = [];
  const lists: string[] = [];
  let stored = start;
  let version = 1;
  const session = {
    status: "authenticated",
    user: {
      id: "00000000-0000-0000-0000-000000000001",
      login: "planner",
      display_name: "Planner",
      role: "FINANCE",
      roles: ["FINANCE"],
      permissions,
      explicit_permissions: [],
      location_scope: null,
      theme: "standard",
      theme_mode: "light",
      density: "comfy",
      break_glass: [],
      reauthenticated_until: null,
      ...user,
    },
  };
  await page.route("**/api/v1/**", (route) => json(route, paged([])));
  await page.route("**/api/v1/auth/session", (route) => json(route, session));
  await page.route("**/api/v1/fiscal-years**", (route) => json(route, paged(YEARS)));
  await page.route("**/api/v1/accounts**", (route) => json(route, paged(ACCOUNTS)));
  await page.route("**/api/v1/dimensions**", (route) =>
    json(
      route,
      paged(
        route.request().url().includes("/values")
          ? [{ id: VALUE_ID, dimension_id: DIMENSION_ID, code: "OPS", name: "Operations", is_active: true }]
          : [
              {
                id: DIMENSION_ID,
                code: "DEPT",
                name: "Department",
                required_for: "NONE",
                is_active: true,
              },
            ],
      ),
    ),
  );
  /** Reads the real file: one line for each account, always for period 1. */
  const importFile = (route: Route, path: string, content: string) => {
    const lines = content.trim().split("\n").slice(1);
    const bad = lines.filter((line) => line.startsWith("9999"));
    if (path.endsWith("/check")) {
      return json(route, {
        line_count: lines.length,
        added: 0,
        changed: lines.length - bad.length,
        cleared: 0,
        unchanged: 0,
        error_count: bad.length,
        errors: bad.slice(0, 2).map((_, index) => ({
          row: index + 2,
          column: "account_code",
          message: "Account 9999 does not exist.",
          value: "9999",
        })),
      });
    }
    sent.push({ method: "POST", path, body: null, ifMatch: route.request().headers()["if-match"] });
    if (failOn === "import") {
      const message = "Someone else changed this budget.";
      return json(route, { error: { code: "CONFLICT", message, details: {} } }, 409);
    }
    version += 1;
    const amounts = new Map(lines.map((line) => [line.split(",")[0], line.split(",")[3]!]));
    stored = {
      ...stored,
      rows: stored.rows.map((item) => {
        const amount = amounts.get(item.account_code);
        const source = ACCOUNTS.find(({ id }) => id === item.account_id)!;
        return amount ? row(source, [amount, ...item.amounts.slice(1)]) : item;
      }),
    };
    return json(route, stored, 200, { ETag: `"${version}"` });
  };
  await page.route("**/api/v1/budgets**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/v1/budgets", "");
    const method = request.method();
    if (method === "GET") {
      if (path === "") {
        lists.push(url.search);
        return json(route, paged([stored]));
      }
      return json(route, stored, 200, { ETag: `"${version}"` });
    }
    if (path.includes("/import")) {
      return importFile(route, path, request.postData() ?? "");
    }
    const body = request.postDataJSON() as Record<string, unknown> | null;
    sent.push({ method, path, body, ifMatch: request.headers()["if-match"] });
    if (failOn === (path || "create") || failOn === path.split("/").at(-1)) {
      return json(
        route,
        { error: { code: "CONFLICT", message: "Someone else changed this budget.", details: [] } },
        409,
      );
    }
    version += 1;
    if (path === "" || path.endsWith("/copy")) {
      stored = budget({
        id: NEW_ID,
        name: body?.name as string,
        fiscal_year_id: body?.fiscal_year_id as string,
        version_number: 2,
        rows: path === "" ? [] : stored.rows,
      });
      return json(route, stored, 201, { ETag: `"${version}"` });
    }
    if (method === "PATCH") {
      const rows = [...stored.rows];
      for (const change of body?.rows as BudgetRow[]) {
        const source = ACCOUNTS.find((item) => item.id === change.account_id)!;
        const at = rows.findIndex((item) => item.account_id === change.account_id);
        if (at >= 0) rows.splice(at, 1);
        if (change.amounts.some((amount) => amount !== null)) {
          rows.push({
            ...row(source, change.amounts as (string | null)[]),
            dimensions: change.dimensions.map(({ dimension_id, value_id }) => ({
              dimension_id,
              value_id,
              dimension_code: "DEPT",
              value_code: "OPS",
              value_name: "Operations",
            })),
          });
        }
      }
      rows.sort((a, b) => a.account_code.localeCompare(b.account_code));
      stored = { ...stored, name: body?.name as string, notes: body?.notes as string | null, rows };
    } else if (path.endsWith("/spread")) {
      const source = ACCOUNTS.find((item) => item.id === body?.account_id)!;
      const rows = stored.rows.filter((item) => item.account_id !== source.id);
      stored = {
        ...stored,
        rows: [...rows, row(source, Array<string>(12).fill("50.00"))],
      };
    } else {
      stored = { ...stored, status: path.endsWith("/activate") ? "ACTIVE" : "ARCHIVED" };
    }
    return json(route, stored, 200, { ETag: `"${version}"` });
  });
  return { sent, lists };
}

const cell = (page: Page, at: string) => page.locator(`[data-cell="${at}"]`);
const footer = (page: Page, name: string) => page.locator("tfoot tr", { hasText: name }).locator("td");

async function openBudget(page: Page) {
  await page.goto(`/finance/budgets/${BUDGET_ID}`);
  await expect(page.getByRole("heading", { name: "Original plan", level: 1 })).toBeVisible();
}

async function paste(page: Page, at: string, text: string) {
  await cell(page, at).focus();
  await cell(page, at).evaluate((element, value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    element.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  }, text);
}

test("the list filters by year and status, and a new draft opens in the grid", async ({ page }) => {
  const { sent, lists } = await mockApi(page, EDIT);
  await page.goto("/finance/budgets");
  const line = page.getByRole("row", { name: /Original plan/ });
  await expect(line).toContainText("2026/27");
  await expect(line).toContainText("Draft");

  await page.getByLabel("Fiscal year").selectOption({ label: "2026/27" });
  await page.getByLabel("Status").selectOption({ label: "Active" });
  await page.getByRole("button", { name: "Apply" }).click();
  await expect.poll(() => lists.at(-1)).toContain("status=ACTIVE");
  expect(lists.at(-1)).toContain(`fiscal_year_id=${YEAR_ID}`);

  await page.getByRole("button", { name: "New budget" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Create draft" })).toBeDisabled();
  await dialog.getByLabel("Fiscal year").selectOption({ label: "2027/28" });
  await dialog.getByLabel("Name").fill("  Next year ");
  await dialog.getByRole("button", { name: "Create draft" }).click();
  await expect(page).toHaveURL(new RegExp(NEW_ID));
  await expect(page.getByText("No amounts yet")).toBeVisible();
  expect(sent).toEqual([
    expect.objectContaining({ body: { fiscal_year_id: NEXT_YEAR_ID, name: "Next year" } }),
  ]);
});

test("copying from the list sends the year and the change in percent", async ({ page }) => {
  const { sent } = await mockApi(page, EDIT);
  await page.goto("/finance/budgets");
  await page.getByRole("button", { name: "Copy Original plan, version 1" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Copy to fiscal year").selectOption({ label: "2027/28" });
  await dialog.getByLabel("Change every amount by %").fill("-101");
  await expect(dialog.getByRole("button", { name: "Create draft" })).toBeDisabled();
  await dialog.getByLabel("Change every amount by %").fill("3.5");
  await dialog.getByRole("button", { name: "Create draft" }).click();
  await expect(page).toHaveURL(new RegExp(NEW_ID));
  expect(sent[0]).toMatchObject({
    path: `/${BUDGET_ID}/copy`,
    body: { fiscal_year_id: NEXT_YEAR_ID, name: "Original plan", uplift_percentage: "3.5" },
  });
});

test("typing updates the totals, Enter moves down, and only changed rows are saved", async ({ page }) => {
  const { sent } = await mockApi(page, EDIT);
  await openBudget(page);
  const save = page.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeDisabled();
  await expect(footer(page, "Profit").first()).toHaveText("600.00");

  await cell(page, "0-0").click();
  await page.keyboard.press("Enter");
  await expect(cell(page, "1-0")).toBeFocused();
  await page.keyboard.type("£1,250.5");
  await page.keyboard.press("Shift+Enter");
  await expect(cell(page, "0-0")).toBeFocused();
  await expect(cell(page, "1-0")).toHaveValue("1,250.50");
  await expect(footer(page, "Total costs").first()).toHaveText("1,250.50");
  await expect(footer(page, "Profit").first()).toHaveText("-250.50");
  await expect(footer(page, "Profit").nth(12)).toHaveText("849.50");
  await expect(page.getByText("Unsaved")).toBeVisible();

  await save.click();
  await expect(page.getByText("Budget saved.")).toBeVisible();
  await expect(page.getByText("Unsaved")).toBeHidden();
  expect(sent).toHaveLength(1);
  expect(sent[0]?.ifMatch).toBe('"1"');
  expect(sent[0]?.body).toEqual({
    name: "Original plan",
    notes: null,
    rows: [
      {
        account_id: WAGES.id,
        dimensions: [],
        amounts: ["1250.50", ...Array<null>(11).fill(null)],
      },
    ],
  });
});

test("an amount that cannot be read blocks saving and says where it is", async ({ page }) => {
  const { sent } = await mockApi(page, EDIT);
  await openBudget(page);
  await cell(page, "1-2").fill("12.345");
  await expect(cell(page, "1-2")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("6100, Jun 26: enter an amount with up to 2 decimals.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  expect(sent).toEqual([]);
});

test("a block from a spreadsheet pastes across cells, and a range can be cleared", async ({ page }) => {
  await mockApi(page, EDIT);
  await openBudget(page);
  await paste(page, "0-10", "£1,000.00\t2,000\t9\r\n(50)\t\t9\r\n1\t1\r\n");
  await expect(cell(page, "0-10")).toHaveValue("1,000.00");
  await expect(cell(page, "0-11")).toHaveValue("2,000.00");
  await expect(cell(page, "1-10")).toHaveValue("-50.00");
  await expect(cell(page, "1-11")).toHaveValue("");
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await expect(page.getByRole("alert")).toContainText("4 pasted cells did not fit");

  await cell(page, "0-0").click();
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(page.locator(".is-in-range")).toHaveCount(4);
  await page.keyboard.press("Delete");
  for (const at of ["0-0", "0-1", "1-0", "1-1"]) await expect(cell(page, at)).toHaveValue("");
  await expect(cell(page, "0-10")).toHaveValue("1,000.00");
});

test("a cell reached from the right is not hidden behind the account column", async ({ page }) => {
  await mockApi(page, EDIT);
  await openBudget(page);
  await page.locator(".table-scroll").evaluate((element) => element.scrollTo({ left: 5000 }));
  await cell(page, "0-11").focus();
  for (let period = 10; period >= 0; period -= 1) {
    await page.keyboard.press("Shift+Tab");
    await expect(cell(page, `0-${period}`)).toBeFocused();
    const gap = await page.evaluate(() => {
      const column = document.querySelector("tbody .budget-account")!.getBoundingClientRect();
      return document.activeElement!.getBoundingClientRect().left - column.right;
    });
    expect(gap).toBeGreaterThanOrEqual(0);
  }
});

test("only income and cost accounts can be added, once for each set of dimensions", async ({ page }) => {
  const { sent } = await mockApi(page, EDIT);
  await openBudget(page);
  await page.getByRole("button", { name: "Add account" }).click();
  const dialog = page.getByRole("dialog", { name: "Add account" });
  const pick = async (name: string) => {
    await dialog.getByRole("button", { name: "Browse" }).click();
    await page.getByRole("dialog", { name: "Select account" }).getByText(name).click();
  };
  await dialog.getByRole("button", { name: "Browse" }).click();
  const picker = page.getByRole("dialog", { name: "Select account" });
  await expect(picker.locator("tbody tr")).toHaveCount(3);
  await picker.getByText("Wages and salaries").click();
  await expect(dialog.getByRole("alert")).toContainText("already in the budget");
  await expect(dialog.getByRole("button", { name: "Add to budget" })).toBeDisabled();

  await pick("Rent and rates");
  await dialog.getByLabel("Department").selectOption({ label: "OPS · Operations" });
  await dialog.getByRole("button", { name: "Add to budget" }).click();
  await expect(page.getByRole("rowheader", { name: /6200 · Rent and rates/ })).toContainText("DEPT=OPS");
  await cell(page, "2-0").fill("75");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Budget saved.")).toBeVisible();
  expect(sent[0]?.body?.rows).toEqual([
    {
      account_id: RENT.id,
      dimensions: [{ dimension_id: DIMENSION_ID, value_id: VALUE_ID }],
      amounts: ["75.00", ...Array<null>(11).fill(null)],
    },
  ]);
});

test("filling saves what is unsaved first, and percentages must total 100", async ({ page }) => {
  const { sent } = await mockApi(page, EDIT);
  await openBudget(page);
  await cell(page, "0-0").fill("1500");
  await page.getByRole("button", { name: "Fill 6100 · Wages and salaries" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("including the changes you have not saved yet");
  await dialog.getByRole("button", { name: "Spread by %" }).click();
  await dialog.getByLabel(/Amount for the year/).fill("600");
  await dialog.getByLabel("Apr 26").fill("60");
  await expect(dialog).toContainText("Total 60%. It must be 100%.");
  await expect(dialog.getByRole("button", { name: "Fill and save" })).toBeDisabled();
  await dialog.getByLabel("Mar 27").fill("40");
  await dialog.getByRole("button", { name: "Fill and save" }).click();
  await expect(page.getByText("Row filled and budget saved.")).toBeVisible();
  await expect(cell(page, "1-11")).toHaveValue("50.00");
  await expect(cell(page, "0-0")).toHaveValue("1,500.00");
  await expect(page.getByText("Unsaved")).toBeHidden();
  expect(sent.map((item) => [item.method, item.ifMatch])).toEqual([
    ["PATCH", '"1"'],
    ["POST", '"2"'],
  ]);
  expect(sent[1]?.body).toEqual({
    account_id: WAGES.id,
    dimensions: [],
    method: "PATTERN",
    amount: "600.00",
    percentages: ["60", ...Array<string>(10).fill("0"), "40"],
  });
});

test("an amount can be repeated in chosen periods", async ({ page }) => {
  const { sent } = await mockApi(page, EDIT);
  await openBudget(page);
  await page.getByRole("button", { name: "Fill 4010 · Trade sales" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Repeat" }).click();
  await dialog.getByLabel(/Amount for each period/).fill("50");
  await expect(dialog.getByRole("button", { name: "Fill and save" })).toBeDisabled();
  await dialog.getByLabel("Jun 26").check();
  await dialog.getByLabel("Dec 26").check();
  await dialog.getByRole("button", { name: "Fill and save" }).click();
  await expect(dialog).toBeHidden();
  expect(sent).toHaveLength(1);
  expect(sent[0]?.body).toMatchObject({ method: "REPEAT", amount: "50.00", period_numbers: [3, 9] });
});

const csv = (...lines: string[]) => ({
  name: "plan.csv",
  mimeType: "text/csv",
  buffer: Buffer.from(["account_code,period,dimension,amount", ...lines].join("\n")),
});

test("a file is checked, then imported and saved in one step", async ({ page }) => {
  const { sent } = await mockApi(page, EDIT);
  await openBudget(page);
  await cell(page, "0-0").fill("5");
  await expect(page.getByRole("button", { name: "Import" })).toBeDisabled();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Import" }).click();

  const dialog = page.getByRole("dialog", { name: "Import amounts" });
  const submit = dialog.getByRole("button", { name: "Import and save" });
  await expect(dialog).toContainText("Period 1 is Apr 26 and period 12 is Mar 27.");
  await expect(submit).toBeDisabled();
  await dialog.getByLabel("CSV file").setInputFiles(csv("9999,1,,1", "9999,1,,2", "9999,1,,3"));
  await expect(dialog.getByRole("status")).toContainText("3 errors.");
  await expect(dialog.getByRole("listitem")).toHaveCount(2);
  await expect(dialog.getByRole("listitem").first()).toHaveText(
    "Row 2, account_code: Account 9999 does not exist. (9999)",
  );
  await expect(dialog.getByText("Showing the first 2 of 3.")).toBeVisible();
  await expect(submit).toBeDisabled();

  await dialog.getByLabel("CSV file").setInputFiles(csv("4010,1,,2500.00"));
  await expect(dialog.getByRole("status")).toContainText("Changed: 1.");
  await expect(cell(page, "0-0")).toHaveValue("5.00");
  await submit.click();
  await expect(page.getByText("Amounts imported and budget saved.")).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(cell(page, "0-0")).toHaveValue("2,500.00");
  await expect(page.getByText("Unsaved")).toBeHidden();
  expect(sent.map((item) => [item.path, item.ifMatch])).toEqual([
    [`/${BUDGET_ID}`, '"1"'],
    [`/${BUDGET_ID}/import`, '"2"'],
  ]);
});

test("a file with nothing new, or a failed import, saves nothing", async ({ page }) => {
  await mockApi(page, EDIT, budget(), { failOn: "import" });
  await openBudget(page);
  await page.getByRole("button", { name: "Import" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("CSV file").setInputFiles(csv());
  await expect(dialog).toContainText("The budget already holds everything in this file.");
  await expect(dialog.getByRole("button", { name: "Import and save" })).toBeDisabled();
  await dialog.getByLabel("CSV file").setInputFiles(csv("4010,1,,2500.00"));
  await dialog.getByRole("button", { name: "Import and save" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Someone else changed this budget.");
  await expect(cell(page, "0-0")).toHaveValue("1,000.00");
});

test("the buttons above the grid stay inside their panel", async ({ page }) => {
  await mockApi(page, [...EDIT, "reports:view", "reports:financial:view"]);
  await openBudget(page);
  await expect(page.getByRole("link", { name: "Compare with actuals" })).toBeVisible();
  const head = page.locator(".panel-head", { hasText: "Amounts" });
  expect(await head.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
});

test("the budget downloads as a file to edit", async ({ page }) => {
  await mockApi(page, EDIT);
  await page.route("**/amounts.csv", (route) =>
    route.fulfill({ contentType: "text/csv", body: "account_code\n" }),
  );
  await openBudget(page);
  await page.getByRole("button", { name: "Import" }).click();
  const started = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download this budget to edit" }).click();
  expect((await started).suggestedFilename()).toBe("Original plan, version 1.csv");
});

test("a failed save keeps the amounts and shows why", async ({ page }) => {
  await mockApi(page, EDIT, budget(), { failOn: `/${BUDGET_ID}` });
  await openBudget(page);
  await cell(page, "0-0").fill("1");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Someone else changed this budget.");
  await expect(cell(page, "0-0")).toHaveValue("1.00");
  await expect(page.getByText("Unsaved")).toBeVisible();
});

test("leaving with unsaved changes asks first", async ({ page }) => {
  await mockApi(page, EDIT);
  await page.goto("/finance/budgets");
  await page.getByRole("link", { name: "Original plan" }).click();
  await cell(page, "0-0").fill("1");
  const back = page.getByRole("navigation", { name: /breadcrumb/i }).getByRole("link", { name: "Budgets" });
  await back.click();
  const dialog = page.getByRole("dialog", { name: "Leave without saving?" });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(cell(page, "0-0")).toHaveValue("1.00");
  await back.click();
  await dialog.getByRole("button", { name: "Leave" }).click();
  await expect(page).toHaveURL(/\/finance\/budgets$/);
});

test("activating asks first, then the version is read only", async ({ page }) => {
  const { sent } = await mockApi(page, ACTIVATE);
  await openBudget(page);
  await cell(page, "0-0").fill("1");
  await expect(page.getByRole("button", { name: "Activate" })).toBeDisabled();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Activate" }).click();
  const dialog = page.getByRole("dialog", { name: "Activate this budget?" });
  await expect(dialog).toContainText("2026/27");
  await dialog.getByRole("button", { name: "Activate" }).click();
  await expect(page.getByText("This version can no longer be changed.")).toBeVisible();
  await expect(page.locator(".budget-grid input")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy" })).toBeEnabled();
  expect(sent.at(-1)).toMatchObject({ path: `/${BUDGET_ID}/activate`, ifMatch: '"2"' });
});

test("a draft can be archived after a confirmation", async ({ page }) => {
  const { sent } = await mockApi(page, EDIT);
  await openBudget(page);
  await page.getByRole("button", { name: "Archive" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Archive" }).click();
  await expect(page.getByText("Budget archived.")).toBeVisible();
  expect(sent.at(-1)?.path).toBe(`/${BUDGET_ID}/archive`);
});

test("permissions decide what is offered", async ({ page }) => {
  await mockApi(page, VIEW);
  await openBudget(page);
  await expect(page.getByText("You can view this budget but not change it.")).toBeVisible();
  for (const name of ["Copy", "Archive", "Activate", "Save", "Import", "Add account"]) {
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
  }
  await page.goto("/finance/budgets");
  await expect(page.getByRole("link", { name: "Original plan" })).toBeVisible();
  await expect(page.getByRole("button", { name: "New budget" })).toHaveCount(0);
});

test("a budget links to its comparison with the actuals", async ({ page }) => {
  await mockApi(page, [...VIEW, "reports:view", "reports:financial:view"]);
  await openBudget(page);
  await page.getByRole("link", { name: "Compare with actuals" }).click();
  await expect(page).toHaveURL(new RegExp(`/reports/budget-vs-actual.*budget_id=${BUDGET_ID}`));
});

test("budgets are closed to people without the permission", async ({ page }) => {
  await mockApi(page, ["dashboard:view"]);
  await page.goto("/finance/budgets");
  await expect(page.getByRole("heading", { name: "Budgets", level: 1 })).toHaveCount(0);
});

test("a long budget is paged, and the totals cover every page", async ({ page }) => {
  const rows = Array.from({ length: 60 }, (_, index) =>
    row(account(100 + index, String(6100 + index), `Cost ${index + 1}`, "EXPENSE") as typeof SALES, [
      "10.00",
    ]),
  );
  await mockApi(page, EDIT, budget({ rows }));
  await openBudget(page);
  await expect(page.locator(".budget-grid tbody tr")).toHaveCount(25);
  await expect(footer(page, "Total costs").first()).toHaveText("600.00");
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("rowheader", { name: /6125/ })).toBeVisible();
  await cell(page, "25-0").fill("20");
  await expect(footer(page, "Total costs").first()).toHaveText("610.00");
});

for (const [theme, mode, density] of [
  ["standard", "light", "comfy"],
  ["standard", "dark", "compact"],
] as const) {
  test(`the grid fits its panel (${theme}, ${mode}, ${density})`, async ({ page }) => {
    const big = Array<string>(12).fill("1234567.89");
    await mockApi(page, ACTIVATE, budget({ rows: [row(SALES, big), row(WAGES, big)] }), {
      user: { theme, theme_mode: mode, density },
    });
    await openBudget(page);
    expect(await overlappingCells(page.locator(".budget-grid"))).toEqual([]);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    // The account stays in view while the periods scroll.
    await page.locator(".table-scroll").evaluate((element) => element.scrollTo({ left: 5000 }));
    await expect(page.getByRole("rowheader", { name: /4010/ })).toBeInViewport();
    await expect(page.getByRole("button", { name: /^Fill 4010/ })).toBeInViewport();
  });
}
