import { expect, test, type Page, type Route } from "@playwright/test";

import type {
  BudgetVarianceOut,
  BudgetVarianceRowOut,
  VarianceFiguresOut,
} from "../src/features/reporting/api";
import { overlappingCells } from "./column-overlap";

const YEAR_ID = "00000000-0000-0000-0000-000000000126";
const NEXT_YEAR_ID = "00000000-0000-0000-0000-000000000127";
const ACTIVE_ID = "00000000-0000-0000-0000-000000002601";
const DRAFT_ID = "00000000-0000-0000-0000-000000002602";

const PERMISSIONS = [
  "dashboard:view",
  "reports:view",
  "reports:financial:view",
  "reports:export",
  "accounting:settings:view",
  "accounting:account:view",
  "accounting:dimension:view",
  "accounting:budget:view",
];

function year(id: string, start: number) {
  return {
    id,
    name: `FY${start}`,
    start_month: 4,
    start_date: `${start}-04-01`,
    end_date: `${start + 1}-03-31`,
    status: "OPEN",
    periods: Array.from({ length: 12 }, (_, index) => ({
      id: `${id.slice(0, -2)}${String(index + 1).padStart(2, "0")}`,
      fiscal_year_id: id,
      period_number: index + 1,
      start_date: new Date(Date.UTC(start, 3 + index, 1)).toISOString().slice(0, 10),
      end_date: new Date(Date.UTC(start, 4 + index, 0)).toISOString().slice(0, 10),
      status: "OPEN",
    })),
  };
}

function figures(
  actual: string,
  budget: string | null,
  variance: string,
  percent: string | null,
  outcome: VarianceFiguresOut["outcome"],
): VarianceFiguresOut {
  return { actual, budget, variance, variance_percentage: percent, outcome };
}

const SALES_PERIOD = figures("1200.00", "1000.00", "200.00", "20.00", "FAVOURABLE");
const SALES_YEAR = figures("5000.00", "5500.00", "-500.00", "-9.09", "ADVERSE");
const CARRIAGE = figures("75.00", null, "75.00", null, "ADVERSE");
const NONE = figures("0.00", null, "0.00", null, null);

function row(
  code: string | null,
  name: string,
  kind: string,
  section: string,
  period: VarianceFiguresOut,
  yearToDate: VarianceFiguresOut,
): BudgetVarianceRowOut {
  return {
    account_id: code ? `00000000-0000-0000-0000-00000000${code}` : null,
    account_code: code,
    account_name: name,
    account_type: section === "INCOME" ? "REVENUE" : "EXPENSE",
    row_kind: kind,
    section,
    depth: 0,
    dimension_value_id: null,
    dimension_value_code: null,
    dimension_value_name: null,
    dimension_bucket_label: null,
    period,
    year_to_date: yearToDate,
  };
}

function report(query: URLSearchParams): BudgetVarianceOut {
  const from = Number(query.get("period_from") ?? 3);
  const to = Number(query.get("period_to") ?? 3);
  const { periods } = year(YEAR_ID, 2026);
  const draft = query.get("budget_id") === DRAFT_ID;
  return {
    data: [
      row("4010", "Trade sales", "DETAIL", "INCOME", SALES_PERIOD, SALES_YEAR),
      row(null, "Total income", "SECTION_TOTAL", "INCOME", SALES_PERIOD, SALES_YEAR),
      row("6300", "Carriage out", "DETAIL", "EXPENSES", CARRIAGE, CARRIAGE),
      row(null, "Total expenses", "SECTION_TOTAL", "EXPENSES", CARRIAGE, CARRIAGE),
      row(null, "Profit for the period", "COMPUTED", "PROFIT", SALES_PERIOD, SALES_YEAR),
    ],
    pagination: { page: 1, page_size: 20, total: 5 },
    totals: {
      period_income: SALES_PERIOD,
      period_expenses: CARRIAGE,
      period_profit: NONE,
      year_to_date_income: SALES_YEAR,
      year_to_date_expenses: CARRIAGE,
      year_to_date_profit: NONE,
    },
    meta: {
      report_key: "budget_vs_actual",
      show_zeros: query.get("show_zeros") === "true",
      fiscal_year_id: YEAR_ID,
      budget_id: draft ? DRAFT_ID : ACTIVE_ID,
      budget_name: draft ? "Growth plan" : "Original plan",
      budget_version_number: draft ? 2 : 1,
      budget_status: draft ? "DRAFT" : "ACTIVE",
      period_from: from,
      period_to: to,
      from_date: periods[from - 1]!.start_date,
      to_date: periods[to - 1]!.end_date,
      year_start_date: "2026-04-01",
      dimension_id: null,
      dimension_mode: null,
      dimension_value_id: null,
      dimension_code: null,
      dimension_value_code: null,
    },
  } as BudgetVarianceOut;
}

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

function paged(data: unknown[]) {
  return { data, pagination: { page: 1, page_size: 100, total: data.length, pages: 1 } };
}

async function mockApi(page: Page, permissions = PERMISSIONS) {
  const runs: URLSearchParams[] = [];
  const exports: unknown[] = [];
  await page.route("**/api/v1/**", (route) => json(route, paged([])));
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, {
      status: "authenticated",
      user: {
        id: "00000000-0000-0000-0000-000000000001",
        login: "reader",
        display_name: "Reader",
        role: "FINANCE",
        roles: ["FINANCE"],
        permissions,
        explicit_permissions: [],
        location_scope: null,
        theme: "standard",
        theme_mode: "light",
        break_glass: [],
        reauthenticated_until: null,
      },
    }),
  );
  await page.route("**/api/v1/fiscal-years**", (route) =>
    json(route, paged([year(NEXT_YEAR_ID, 2027), year(YEAR_ID, 2026)])),
  );
  await page.route("**/api/v1/budgets**", (route) => {
    const id = new URL(route.request().url()).searchParams.get("fiscal_year_id");
    const version = (budget: string, number: number, name: string, status: string) => ({
      id: budget,
      fiscal_year_id: YEAR_ID,
      version_number: number,
      name,
      status,
    });
    return json(
      route,
      paged(
        id === YEAR_ID
          ? [
              version(DRAFT_ID, 2, "Growth plan", "DRAFT"),
              version(ACTIVE_ID, 1, "Original plan", "ACTIVE"),
            ]
          : [],
      ),
    );
  });
  await page.route("**/api/v1/reports/financial/budget-vs-actual**", (route) => {
    const query = new URL(route.request().url()).searchParams;
    runs.push(query);
    if (query.get("fiscal_year_id") === NEXT_YEAR_ID) {
      const message = "This fiscal year has no active budget. Choose a budget version.";
      return json(route, { error: { code: "UNPROCESSABLE", message, details: {} } }, 422);
    }
    return json(route, report(query));
  });
  await page.route("**/api/v1/reports/exports**", (route) => {
    if (route.request().method() === "POST") exports.push(route.request().postDataJSON());
    return json(route, { export_id: "00000000-0000-0000-0000-000000009001", status: "QUEUED" }, 202);
  });
  return { runs, exports };
}

const line = (page: Page, name: string) => page.getByRole("row", { name: new RegExp(name) });

test("the report opens from the launcher on the current period and active budget", async ({ page }) => {
  const { runs } = await mockApi(page);
  await page.goto("/reports");
  await page.getByTestId("financial-link-budget_vs_actual").click();
  await expect(page.getByText("2026-06-01 to 2026-06-30 · Original plan, version 1 (active)").first()).toBeVisible();
  expect(runs[0]?.get("budget_id")).toBeNull();
  expect(runs[0]?.get("period_from")).toBeNull();
  // The filters show what the report used.
  await expect(page.getByLabel("Fiscal year")).toHaveValue(YEAR_ID);
  await expect(page.getByLabel("From", { exact: true })).toHaveValue("3");

  await expect(line(page, "Trade sales").getByRole("cell")).toHaveText([
    /4010 Trade sales/,
    "Income",
    "£1,000.00",
    "£1,200.00",
    "£200.00",
    "20.00%",
    "Favourable",
  ]);
  // Not budgeted is a dash, not nought.
  await expect(line(page, "Carriage out").getByRole("cell")).toHaveText([
    /6300 Carriage out/,
    "Expenses",
    "—",
    "£75.00",
    "£75.00",
    "—",
    "Adverse",
  ]);
  await expect(page.getByTestId("bva-income")).toContainText("Budget £1,000.00");
});

test("year to date switches every figure without another run", async ({ page }) => {
  const { runs } = await mockApi(page);
  await page.goto("/reports/budget-vs-actual");
  await expect(line(page, "Trade sales")).toBeVisible();
  const before = runs.length;
  await page.getByRole("button", { name: "Year to date" }).click();
  await expect(line(page, "Trade sales")).toContainText("-£500.00");
  await expect(line(page, "Trade sales")).toContainText("Adverse");
  await expect(page.getByTestId("bva-income")).toContainText("£5,000.00");
  await expect(page.getByText(/2026-04-01 to 2026-06-30/).first()).toBeVisible();
  await expect(page).toHaveURL(/view=ytd/);
  expect(runs).toHaveLength(before);
});

test("another version and other periods can be chosen, and exported", async ({ page }) => {
  const { runs, exports } = await mockApi(page);
  await page.goto("/reports/budget-vs-actual");
  await page.getByLabel("Budget version").selectOption({ label: "2 · Growth plan (draft)" });
  await page.getByLabel("From", { exact: true }).selectOption({ label: "2026/27-02" });
  await page.getByLabel("To", { exact: true }).selectOption({ label: "2026/27-01" });
  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.getByRole("alert")).toHaveText("The first period must not be after the last.");
  await page.getByLabel("To", { exact: true }).selectOption({ label: "2026/27-04" });
  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.getByText(/Growth plan, version 2 \(draft\)/).first()).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(Object.fromEntries(runs.at(-1)!)).toMatchObject({
    budget_id: DRAFT_ID,
    period_from: "2",
    period_to: "4",
  });

  await page.getByRole("button", { name: "Export CSV" }).click();
  await expect.poll(() => exports.length).toBe(1);
  expect(exports[0]).toEqual({
    report_key: "budget_vs_actual",
    params: {
      fiscal_year_id: YEAR_ID,
      budget_id: DRAFT_ID,
      period_from: 2,
      period_to: 4,
      show_zeros: false,
    },
  });
});

test("period choices read as financial year and period, for example 2026/27-01", async ({ page }) => {
  await mockApi(page);
  await page.goto("/reports/budget-vs-actual");
  await expect(line(page, "Trade sales")).toBeVisible();
  await page.getByLabel("Fiscal year").selectOption({ label: "2026/27" });
  const fromOptions = await page.locator("#bva-from option").allTextContents();
  expect(fromOptions).toContain("2026/27-01");
  expect(fromOptions).toContain("2026/27-12");
  expect(fromOptions).not.toContain("Apr 26");
  const toOptions = await page.locator("#bva-to option").allTextContents();
  expect(toOptions).toContain("2026/27-01");
  expect(toOptions).toContain("2026/27-12");
});

test("a year without an active budget says what to do", async ({ page }) => {
  await mockApi(page);
  await page.goto("/reports/budget-vs-actual");
  await expect(line(page, "Trade sales")).toBeVisible();
  await page.getByLabel("Fiscal year").selectOption({ label: "2027/28" });
  await expect(page.getByLabel("From", { exact: true })).toHaveValue("1");
  await expect(page.getByLabel("To", { exact: true })).toHaveValue("12");
  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.getByRole("alert")).toContainText("has no active budget");
  await expect(line(page, "Trade sales")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Export CSV" })).toHaveCount(0);
});

for (const missing of ["reports:financial:view", "accounting:budget:view"]) {
  test(`the report needs ${missing}`, async ({ page }) => {
    await mockApi(
      page,
      PERMISSIONS.filter((permission) => permission !== missing),
    );
    await page.goto("/reports");
    await expect(page.getByRole("heading", { name: "Reports", level: 1 })).toBeVisible();
    await expect(page.getByTestId("financial-link-budget_vs_actual")).toHaveCount(0);
    await page.goto("/reports/budget-vs-actual");
    await expect(page).toHaveURL(/\/denied/);
  });
}

test("the figures fit and the page never scrolls sideways", async ({ page }) => {
  await mockApi(page);
  await page.goto("/reports/budget-vs-actual");
  await expect(line(page, "Trade sales")).toBeVisible();
  expect(await overlappingCells(page.getByTestId("report-gl-table"))).toEqual([]);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
});
