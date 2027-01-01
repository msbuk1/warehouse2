import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const CASH_ID = "00000000-0000-0000-0000-000000001002";
const REV_ID = "00000000-0000-0000-0000-000000001005";
const EXPORT_ID = "00000000-0000-0000-0000-000000002001";
const JOB_ID = "00000000-0000-0000-0000-000000002002";

const FINANCIAL_PERMISSIONS = [
  "dashboard:view",
  "reports:view",
  "reports:financial:view",
  "reports:export",
  "accounting:account:view",
];

const OPERATIONAL_PERMISSIONS = [
  "dashboard:view",
  "reports:view",
  "reports:operational:view",
  "reports:export",
];

const FULL_PERMISSIONS = [...FINANCIAL_PERMISSIONS, ...OPERATIONAL_PERMISSIONS];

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

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function bodyJson(route: Route): MockRecord {
  try {
    return route.request().postDataJSON() as MockRecord;
  } catch {
    return {};
  }
}

function pageSlice(rows: MockRecord[], url: URL): MockRecord {
  const page = Number(url.searchParams.get("page") ?? "1") || 1;
  const pageSize = Number(url.searchParams.get("page_size") ?? "20") || 20;
  return {
    data: rows.slice((page - 1) * pageSize, page * pageSize),
    pagination: {
      page,
      page_size: pageSize,
      total: rows.length,
      pages: Math.max(1, Math.ceil(rows.length / pageSize)),
    },
  };
}

function emptyPage(url: URL): MockRecord {
  return pageSlice([], url);
}

interface State {
  exportCreates: MockRecord[];
  exportStatusCalls: number;
  downloads: number;
  profitLossQueries: string[];
  supplierQueries: string[];
  salesAnalysisQueries: string[];
  purchaseAnalysisQueries: string[];
}

interface SetupOptions {
  vatRepayment?: boolean;
}

function glRow(overrides: MockRecord): MockRecord {
  return {
    account_id: null,
    account_code: null,
    account_name: "",
    account_type: null,
    row_kind: "DETAIL",
    section: null,
    depth: 0,
    dimension_value_id: null,
    dimension_value_code: null,
    dimension_value_name: null,
    dimension_bucket_label: null,
    ...overrides,
  };
}

function dashboardPayload(permissions: string[]): MockRecord {
  const financial = permissions.includes("reports:financial:view");
  const operational = permissions.includes("reports:operational:view");
  const sections: MockRecord = {};
  if (financial) {
    sections.cash_at_bank = {
      total: "12345.00",
      per_account: [
        {
          bank_account_id: "bank-1",
          bank_account_name: "Main Bank Account",
          gl_account_id: CASH_ID,
          gl_account_code: "1100",
          gl_account_name: "Cash at Bank",
          balance: "12345.00",
        },
      ],
      note: "Sum of posted GL balances, one row per GL account.",
    };
    sections.ar_overdue = {
      current: "100.00",
      days_1_30: "750.00",
      days_31_60: "0.00",
      days_61_90: "0.00",
      days_91_120: "0.00",
      over_120: "0.00",
      total: "850.00",
      total_overdue: "750.00",
    };
    sections.ap_due_30d = {
      amount: "300.00",
      current: "100.00",
      days_1_30: "200.00",
      null_due_count: 0,
    };
    sections.aged_summary = {
      current: "100.00",
      days_1_30: "750.00",
      days_31_60: "0.00",
      days_61_90: "0.00",
      days_91_120: "0.00",
      over_120: "0.00",
      total: "850.00",
    };
  }
  if (operational) {
    sections.stock_valuation = { total: "185058.80", negative_total: "0.00" };
    sections.stock_by_category = [
      { category_name: "DRIVES", value: "85250.00" },
      { category_name: "OTHER", value: "10000.00" },
    ];
    sections.receipts_by_week = [
      { week_start: "2026-11-10", quantity: "420" },
      { week_start: "2026-11-17", quantity: "510" },
      { week_start: "2026-11-24", quantity: "380" },
      { week_start: "2026-12-01", quantity: "620" },
      { week_start: "2026-12-08", quantity: "580" },
      { week_start: "2026-12-15", quantity: "710" },
    ];
    sections.reorder_watch = [
      {
        product_id: "prod-1",
        product_code: "DRV-001",
        product_name: "Drive Unit",
        warehouse_id: "wh-1",
        warehouse_code: "WH1",
        warehouse_name: "Main Warehouse",
        inventory_position: "5",
        effective_rop: "20",
        gap: "15",
      },
    ];
    sections.open_orders = { purchase_orders_open: 7, sales_orders_open: 3 };
  }
  return {
    sections,
    meta: {
      financial_included: financial,
      operational_included: operational,
      generated_at: "2026-12-15T10:00:00Z",
      as_of: "2026-12-15",
    },
  };
}

async function mockApi(
  page: Page,
  state: State,
  permissions: string[],
  opts: SetupOptions = {},
) {
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/v1/, "") || "";
    const method = request.method();
    try {
      if (path.startsWith("/auth/session")) {
        return json(route, {
          status: "authenticated",
          user: wireUser(authUser(permissions)),
        });
      }
      if (path.startsWith("/auth/preferences")) {
        return json(route, {
          status: "authenticated",
          user: wireUser(authUser(permissions)),
        });
      }
      if (path.startsWith("/auth/sign-out")) {
        return route.fulfill({ status: 204, body: "" });
      }
      if (path === "/health") return json(route, { status: "ok" });

      if (path === "/reports/dashboard" && method === "GET") {
        return json(route, dashboardPayload(permissions));
      }

      if (path === "/reports/financial/trial-balance" && method === "GET") {
        const includeClosing =
          url.searchParams.get("include_closing") === "true";
        const rows: MockRecord[] = [
          glRow({
            account_id: CASH_ID,
            account_code: "1100",
            account_name: "Cash at Bank",
            account_type: "ASSET",
            section: "ASSET",
            debit: "300.00",
            credit: "0.00",
          }),
          glRow({
            account_id: REV_ID,
            account_code: "4100",
            account_name: "Sales Revenue",
            account_type: "REVENUE",
            section: "REVENUE",
            debit: "0.00",
            credit: "300.00",
          }),
          glRow({
            account_name: "TOTAL ASSETS",
            account_type: "ASSET",
            row_kind: "SECTION_TOTAL",
            section: "ASSET",
            debit: "300.00",
            credit: "0.00",
          }),
        ];
        if (includeClosing) {
          rows.push(
            glRow({
              account_code: "9100",
              account_name: "CLOSING SUSPENSE",
              account_type: "EQUITY",
              section: "EQUITY",
              debit: "0.00",
              credit: "0.00",
            }),
          );
        }
        return json(route, {
          ...pageSlice(rows, url),
          totals: {
            total_debit: "300.00",
            total_credit: "300.00",
            per_bucket_totals: [],
          },
          meta: {
            report_key: "trial_balance",
            as_at: url.searchParams.get("as_at") ?? "2026-12-15",
            include_closing: includeClosing,
            show_zeros: url.searchParams.get("show_zeros") === "true",
            dimension_id: null,
            dimension_mode: null,
            dimension_value_id: null,
            dimension_code: null,
            dimension_value_code: null,
          },
        });
      }

      if (path === "/reports/financial/profit-loss" && method === "GET") {
        state.profitLossQueries.push(url.search);
        const comparatives =
          url.searchParams.get("show_comparatives") === "true";
        const rows: MockRecord[] = [
          glRow({
            account_id: REV_ID,
            account_code: "4100",
            account_name: "Sales Revenue",
            account_type: "REVENUE",
            section: "INCOME",
            amount: "1000.00",
            comparative_amount: comparatives ? "900.00" : null,
          }),
          glRow({
            account_name: "TOTAL INCOME",
            account_type: "REVENUE",
            row_kind: "SECTION_TOTAL",
            section: "INCOME",
            amount: "1000.00",
            comparative_amount: comparatives ? "900.00" : null,
          }),
          glRow({
            account_code: "5100",
            account_name: "Cost of Sales",
            account_type: "EXPENSE",
            section: "EXPENSES",
            amount: "400.00",
            comparative_amount: comparatives ? "350.00" : null,
          }),
          glRow({
            account_name: "Gross profit",
            row_kind: "COMPUTED",
            section: "GROSS_PROFIT",
            amount: "600.00",
            comparative_amount: comparatives ? "550.00" : null,
          }),
          glRow({
            account_name: "Profit for the period",
            row_kind: "COMPUTED",
            section: "PROFIT",
            amount: "600.00",
            comparative_amount: comparatives ? "550.00" : null,
          }),
        ];
        return json(route, {
          ...pageSlice(rows, url),
          totals: {
            income_total: "1000.00",
            expenses_total: "400.00",
            profit_for_period: "600.00",
            turnover_total: "1000.00",
            cost_of_sales_total: "400.00",
            gross_profit: "600.00",
            comparative_income_total: comparatives ? "900.00" : null,
            comparative_expenses_total: comparatives ? "350.00" : null,
            comparative_profit_for_period: comparatives ? "550.00" : null,
            comparative_turnover_total: comparatives ? "900.00" : null,
            comparative_cost_of_sales_total: comparatives ? "350.00" : null,
            comparative_gross_profit: comparatives ? "550.00" : null,
            per_bucket_totals: [],
          },
          meta: {
            report_key: "profit_loss",
            from_date: url.searchParams.get("from_date") ?? "2026-12-01",
            to_date: url.searchParams.get("to_date") ?? "2026-12-31",
            show_comparatives: comparatives,
            comparative_from_date: comparatives ? "2025-12-01" : null,
            comparative_to_date: comparatives ? "2025-12-31" : null,
            show_zeros: false,
            dimension_id: null,
            dimension_mode: null,
            dimension_value_id: null,
            dimension_code: null,
            dimension_value_code: null,
          },
        });
      }

      if (path === "/reports/financial/balance-sheet" && method === "GET") {
        const comparatives =
          url.searchParams.get("show_comparatives") === "true";
        const rows: MockRecord[] = [
          glRow({
            account_id: CASH_ID,
            account_code: "1100",
            account_name: "Cash at Bank",
            account_type: "ASSET",
            section: "ASSETS",
            amount: "500.00",
            comparative_amount: comparatives ? "450.00" : null,
          }),
          glRow({
            account_name: "TOTAL ASSETS",
            account_type: "ASSET",
            row_kind: "SECTION_TOTAL",
            section: "ASSETS",
            amount: "500.00",
            comparative_amount: comparatives ? "450.00" : null,
          }),
          glRow({
            account_code: "2100",
            account_name: "Accounts Payable",
            account_type: "LIABILITY",
            section: "LIABILITIES",
            amount: "200.00",
            comparative_amount: comparatives ? "180.00" : null,
          }),
          glRow({
            account_name: "Profit for the period to date",
            row_kind: "COMPUTED",
            section: "EQUITY",
            amount: "200.00",
            comparative_amount: comparatives ? "170.00" : null,
          }),
        ];
        return json(route, {
          ...pageSlice(rows, url),
          totals: {
            total_assets: "500.00",
            total_liabilities: "200.00",
            total_equity: "100.00",
            profit_for_period_to_date: "200.00",
            total_equity_including_profit: "300.00",
            total_liabilities_and_equity: "500.00",
            comparative_total_assets: comparatives ? "450.00" : null,
            comparative_total_liabilities: comparatives ? "180.00" : null,
            comparative_total_equity: comparatives ? "100.00" : null,
            comparative_profit_for_period_to_date: comparatives ? "170.00" : null,
            comparative_total_equity_including_profit: comparatives ? "270.00" : null,
            comparative_total_liabilities_and_equity: comparatives ? "450.00" : null,
            total_current_assets: "500.00",
            total_fixed_assets: "0.00",
            total_current_liabilities: "200.00",
            total_long_term_liabilities: "0.00",
            comparative_total_current_assets: comparatives ? "450.00" : null,
            comparative_total_fixed_assets: comparatives ? "0.00" : null,
            comparative_total_current_liabilities: comparatives ? "180.00" : null,
            comparative_total_long_term_liabilities: comparatives ? "0.00" : null,
            per_bucket_totals: [],
          },
          meta: {
            report_key: "balance_sheet",
            as_at: url.searchParams.get("as_at") ?? "2026-12-15",
            show_comparatives: comparatives,
            comparative_as_at: comparatives ? "2025-12-15" : null,
            show_zeros: false,
            dimension_id: null,
            dimension_mode: null,
            dimension_value_id: null,
            dimension_code: null,
            dimension_value_code: null,
          },
        });
      }

      const agedMatch = path.match(/^\/reports\/financial\/aged-(receivables|payables)$/);
      if (agedMatch && method === "GET") {
        const buckets = {
          current: "100.00",
          days_1_30: "50.00",
          days_31_60: "0.00",
          days_61_90: "0.00",
          days_91_120: "0.00",
          over_120: "0.00",
          total: "150.00",
        };
        return json(route, {
          ...pageSlice(
            [
              {
                ...buckets,
                control_account_id: CASH_ID,
                control_account_code: "1200",
                control_account_name: "Accounts Receivable",
                party_id: "party-1",
                party_code: "ACME-001",
                party_name: "Acme Retail",
                nearest_due_date: "2026-12-20",
                invoice_count: 2,
              },
            ],
            url,
          ),
          control_totals: [
            {
              ...buckets,
              control_account_id: CASH_ID,
              control_account_code: "1200",
              control_account_name: "Accounts Receivable",
              invoice_count: 2,
            },
          ],
          grand_total_buckets: buckets,
          reconciliation: {
            as_of: url.searchParams.get("as_of") ?? "2026-12-15",
            tie_claimed: true,
            per_control: [
              {
                control_account_id: CASH_ID,
                control_account_code: "1200",
                control_account_name: "Accounts Receivable",
                aged_total: "150.00",
                tb_balance: "150.00",
                difference: "0.00",
                unapplied_credit: "0.00",
                debit_notes: "0.00",
                residual_other: "0.00",
              },
            ],
            grand_aged_total: "150.00",
            grand_tb_balance: "150.00",
            grand_difference: "0.00",
            grand_unapplied_credit: "0.00",
            grand_debit_notes: "0.00",
            grand_residual_other: "0.00",
          },
          meta: {
            report_key: `aged_${agedMatch[1]}`,
            as_of: url.searchParams.get("as_of") ?? "2026-12-15",
            null_due_count: 1,
            no_control_count: 0,
            semantics_note:
              "Buckets are by due date versus the as-of date. Current means not yet due.",
            tie_claimed: true,
          },
        });
      }

      if (path === "/reports/financial/vat-return" && method === "GET") {
        const repayment = Boolean(opts.vatRepayment);
        return json(route, {
          from_date: url.searchParams.get("from") ?? "2026-12-01",
          to_date: url.searchParams.get("to") ?? "2026-12-31",
          due_date: "2027-01-31",
          box1: repayment ? "80.00" : "120.00",
          box2: "0.00",
          box3: repayment ? "80.00" : "120.00",
          box4: repayment ? "120.00" : "80.00",
          box5: repayment ? "-40.00" : "40.00",
          box6: "600.00",
          box7: "400.00",
          box8: "0.00",
          box9: "0.00",
          is_repayment: repayment,
          box5_label: repayment ? "REPAYMENT" : "PAYABLE",
          sales_output_vat: "120.00",
          credit_note_output_vat: "0.00",
          purchase_input_vat: "80.00",
          debit_note_input_vat: "0.00",
          box6_net_raw: "600.00",
          box7_net_raw: "400.00",
        });
      }

      if (path === "/reports/operational/supplier-performance" && method === "GET") {
        state.supplierQueries.push(url.search);
        const rows: MockRecord[] = [
          {
            supplier_id: "supplier-1",
            supplier_code: "SUP-001",
            supplier_name: "Acme Supplies",
            fill_rate: "0.9000",
            ordered_quantity: "100",
            received_quantity: "90",
            on_time_rate: "0.8000",
            on_time_receipt_lines: 8,
            receipt_lines_with_expected_date: 10,
            price_variance_total: "12.50",
            variance_line_count: 2,
            return_rate: "0.0100",
            returned_quantity: "1",
          },
        ];
        return json(route, {
          ...pageSlice(rows, url),
          meta: {
            report_key: "supplier_performance",
            from_date: url.searchParams.get("from_date") ?? "2026-12-01",
            to_date: url.searchParams.get("to_date") ?? "2026-12-31",
            population_current_only: false,
            semantics_note:
              "Derived from posted receipts, invoices and returns.",
          },
        });
      }

      if (path === "/reports/operational/sales-analysis" && method === "GET") {
        state.salesAnalysisQueries.push(url.search);
        const rows: MockRecord[] = [
          {
            party_id: "customer-1",
            party_code: "ACME-001",
            party_name: "Acme Retail",
            product_id: null,
            product_code: null,
            product_name: null,
            category_code: null,
            category_name: null,
            net_revenue: "600.00",
            vat_amount: "120.00",
            document_count: 3,
          },
        ];
        return json(route, {
          ...pageSlice(rows, url),
          meta: {
            report_key: "sales_analysis",
            from_date: url.searchParams.get("from_date") ?? "2026-12-01",
            to_date: url.searchParams.get("to_date") ?? "2026-12-31",
            group_by: url.searchParams.get("group_by") ?? "customer",
            semantics_note:
              "Posted sales invoices and credit notes.",
          },
        });
      }

      if (path === "/reports/operational/purchase-analysis" && method === "GET") {
        state.purchaseAnalysisQueries.push(url.search);
        const rows: MockRecord[] = [
          {
            party_id: "supplier-1",
            party_code: "SUP-001",
            party_name: "Acme Supplies",
            product_id: null,
            product_code: null,
            product_name: null,
            category_code: null,
            category_name: null,
            net_amount: "400.00",
            vat_amount: "80.00",
            document_count: 2,
          },
        ];
        return json(route, {
          ...pageSlice(rows, url),
          meta: {
            report_key: "purchase_analysis",
            from_date: url.searchParams.get("from_date") ?? "2026-12-01",
            to_date: url.searchParams.get("to_date") ?? "2026-12-31",
            group_by: url.searchParams.get("group_by") ?? "supplier",
            semantics_note:
              "Posted purchase invoices and supplier credits.",
          },
        });
      }

      if (path === "/reports/exports" && method === "POST") {
        const body = bodyJson(route);
        state.exportCreates.push(body);
        return json(
          route,
          {
            export_id: EXPORT_ID,
            job_id: JOB_ID,
            status: "QUEUED",
            report_key: body.report_key ?? "trial_balance",
            expires_at: "2026-12-20T00:00:00Z",
          },
          202,
        );
      }
      const exportMatch = path.match(/^\/reports\/exports\/([^/]+)(\/download)?$/);
      if (exportMatch && method === "GET") {
        if (exportMatch[2] === "/download") {
          state.downloads += 1;
          return route.fulfill({
            status: 200,
            contentType: "text/csv",
            headers: {
              "Content-Disposition":
                'attachment; filename="trial_balance-export-1.csv"',
            },
            body: "account_code,account_name\n1100,Cash at Bank\n",
          });
        }
        state.exportStatusCalls += 1;
        const succeeded = state.exportStatusCalls > 1;
        return json(route, {
          export_id: EXPORT_ID,
          job_id: JOB_ID,
          report_key: "trial_balance",
          params: {},
          columns: [],
          requested_by: "MSBUK1",
          requested_by_user_id: null,
          status: succeeded ? "SUCCEEDED" : "RUNNING",
          progress: succeeded ? 100 : 50,
          error: null,
          rows: succeeded ? 3 : null,
          sha256: succeeded ? "abc123" : null,
          byte_size: succeeded ? 42 : null,
          expires_at: "2026-12-20T00:00:00Z",
          created_at: "2026-12-15T10:00:00Z",
        });
      }

      // Ancillary reads (dimensions, accounts, master lists) stay quiet.
      const accountMatch = path.match(/^\/accounts\/([^/]+)$/);
      if (accountMatch && method === "GET") {
        return json(route, {
          id: accountMatch[1],
          code: "1100",
          name: "Cash at Bank",
          account_type: "ASSET",
          parent_id: null,
          is_header: false,
          is_control: false,
          is_system: false,
          is_active: true,
          description: null,
        });
      }
      if (path.includes("/balance") && method === "GET") {
        return json(route, {
          account_id: CASH_ID,
          account_code: "1100",
          account_name: "Cash at Bank",
          account_type: "ASSET",
          is_header: false,
          normal_side: "DEBIT",
          as_at: "2026-12-15",
          balance: "300.00",
          total_debit: "300.00",
          total_credit: "0.00",
        });
      }
      if (path.includes("/movements") && method === "GET") {
        return json(route, {
          account_id: CASH_ID,
          account_code: "1100",
          account_name: "Cash at Bank",
          account_type: "ASSET",
          is_header: false,
          normal_side: "DEBIT",
          from_date: url.searchParams.get("from_date"),
          to_date: url.searchParams.get("to_date"),
          opening_balance: "0.00",
          closing_balance: "0.00",
          total_debit: "0.00",
          total_credit: "0.00",
          data: [],
          pagination: { page: 1, page_size: 20, total: 0 },
        });
      }

      if (method === "GET") return json(route, emptyPage(url));
      return json(route, {});
    } catch {
      return json(route, emptyPage(url));
    }
  });
}

async function setup(
  page: Page,
  permissions: string[] = FULL_PERMISSIONS,
  opts: SetupOptions = {},
) {
  const state: State = {
    exportCreates: [],
    exportStatusCalls: 0,
    downloads: 0,
    profitLossQueries: [],
    supplierQueries: [],
    salesAnalysisQueries: [],
    purchaseAnalysisQueries: [],
  };
  await mockApi(page, state, permissions, opts);
  return state;
}

test("launcher shows financial links only to a financial session", async ({ page }) => {
  await setup(page, FINANCIAL_PERMISSIONS);
  await page.goto("/reports");
  await expect(
    page.getByRole("heading", { name: "Reports", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByTestId("financial-link-trial_balance"),
  ).toBeVisible();
  await expect(page.getByTestId("financial-link-vat_return")).toBeVisible();
  await expect(
    page.getByTestId("operational-link-stock_position"),
  ).toHaveCount(0);
});

test("launcher shows operational links only to an operational session", async ({ page }) => {
  await setup(page, OPERATIONAL_PERMISSIONS);
  await page.goto("/reports");
  await expect(
    page.getByTestId("operational-link-stock_position"),
  ).toBeVisible();
  await expect(
    page.getByTestId("operational-link-supplier_performance"),
  ).toBeVisible();
  await expect(page.getByTestId("financial-link-trial_balance")).toHaveCount(0);
});

test("reports routes deny without reports:view", async ({ page }) => {
  await setup(page, ["dashboard:view"]);
  await page.goto("/reports");
  await expect(page).toHaveURL(/\/denied/);
});

test("financial child route denies an operational-only session", async ({ page }) => {
  await setup(page, OPERATIONAL_PERMISSIONS);
  await page.goto("/reports/trial-balance");
  await expect(page).toHaveURL(/\/denied/);
});

test("trial balance renders rows, totals and the balanced indicator", async ({ page }) => {
  await setup(page);
  await page.goto("/reports/trial-balance?as_at=2026-12-15");
  await expect(page.getByText("Cash at Bank")).toBeVisible();
  await expect(page.getByText("Sales Revenue")).toBeVisible();
  await expect(page.getByTestId("tb-total-debit")).toHaveText("£300.00");
  await expect(page.getByTestId("tb-total-credit")).toHaveText("£300.00");
  await expect(page.getByTestId("tb-balanced")).toContainText("Balanced");
});

test("include closing toggle switches the trial balance to post-closing", async ({ page }) => {
  await setup(page);
  await page.goto("/reports/trial-balance?as_at=2026-12-15");
  await expect(page.getByText("CLOSING SUSPENSE")).toHaveCount(0);
  await page.locator("#tb-include-closing").check();
  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.locator(".page-sub")).toContainText("Post-closing");
  await expect(page.getByText("CLOSING SUSPENSE")).toBeVisible();
});

test("trial balance account drill carries the as-at prefill", async ({ page }) => {
  await setup(page);
  await page.goto("/reports/trial-balance?as_at=2026-12-15");
  const link = page.getByRole("link", { name: "Cash at Bank" });
  await expect(link).toHaveAttribute(
    "href",
    new RegExp(`/finance/accounts/${CASH_ID}.*as_at=2026-12-15`),
  );
});

test("profit and loss comparatives label the comparative dates", async ({ page }) => {
  await setup(page);
  await page.goto("/reports/profit-loss?show_comparatives=true");
  await expect(page.getByText("Profit for the period").first()).toBeVisible();
  await expect(
    page.getByTestId("report-gl-table").getByText(/2025-12-01/),
  ).toBeVisible();
  await expect(page.getByTestId("pl-profit-total")).toHaveText("£600.00");
  await expect(page.getByTestId("pl-gross-profit-total")).toHaveText("£600.00");
  await expect(
    page.getByTestId("pl-comparative-profit-total"),
  ).toHaveText("£550.00");
});

test("profit and loss runs between the chosen start and end dates", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/reports/profit-loss");
  await expect(page.getByTestId("pl-profit-total")).toHaveText("£600.00");

  await page.locator("#pl-from").fill("2026-11-01");
  await page.locator("#pl-to").fill("2026-11-30");
  await page.getByRole("button", { name: "Run" }).click();

  await expect(page.locator(".page-sub")).toContainText(
    "2026-11-01 to 2026-11-30",
  );
  await expect(page).toHaveURL(/from_date=2026-11-01/);
  await expect(page).toHaveURL(/to_date=2026-11-30/);
  expect(
    state.profitLossQueries.some(
      (query) =>
        query.includes("from_date=2026-11-01") &&
        query.includes("to_date=2026-11-30"),
    ),
  ).toBe(true);
});

test("profit and loss refuses a start date after the end date", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/reports/profit-loss?from_date=2026-12-01&to_date=2026-12-31");
  await expect(page.getByTestId("pl-profit-total")).toHaveText("£600.00");
  const requestCount = state.profitLossQueries.length;

  await page.locator("#pl-from").fill("2026-12-31");
  await page.locator("#pl-to").fill("2026-12-01");
  await page.getByRole("button", { name: "Run" }).click();

  const alert = page.getByTestId("pl-date-error");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("From date must be on or before to date.");
  await expect(page.locator("#pl-from")).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#pl-to")).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#pl-from")).toHaveAttribute(
    "aria-describedby",
    "pl-date-error",
  );
  await expect(page.locator("#pl-to")).toHaveAttribute(
    "aria-describedby",
    "pl-date-error",
  );
  // The blocked run sends no request and keeps the previous applied window.
  await expect(page).toHaveURL(/from_date=2026-12-01/);
  await expect(page).toHaveURL(/to_date=2026-12-31/);
  expect(state.profitLossQueries.length).toBe(requestCount);
  expect(
    state.profitLossQueries.filter((query) =>
      query.includes("from_date=2026-12-31"),
    ),
  ).toHaveLength(0);

  if (process.env.SCREENSHOT_DIR)
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/01-profit-loss-date-validation.png`,
      fullPage: true,
    });

  await page.getByRole("button", { name: "Reset" }).click();
  await expect(alert).toHaveCount(0);
  await expect(page.locator("#pl-from")).toHaveValue("");
  await expect(page.locator("#pl-to")).toHaveValue("");
  await expect(page.locator("#pl-from")).not.toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(page.locator("#pl-to")).not.toHaveAttribute(
    "aria-invalid",
    "true",
  );
});

test("balance sheet shows profit for the period to date inside equity", async ({ page }) => {
  await setup(page);
  await page.goto("/reports/balance-sheet?as_at=2026-12-15");
  await expect(page.getByTestId("report-row-3")).toContainText(
    "Profit for the period to date",
  );
  await expect(page.getByTestId("report-row-3")).toContainText("Computed");
  await expect(page.getByTestId("bs-total-assets")).toHaveText("£500.00");
  await expect(page.getByTestId("bs-current-assets")).toHaveText("£500.00");
  await expect(page.getByTestId("bs-fixed-assets")).toHaveText("£0.00");
  await expect(page.getByTestId("bs-balanced")).toContainText("Balanced");
});

test("aged receivables render buckets and the reconciliation panel", async ({ page }) => {
  await setup(page);
  await page.goto("/reports/aged-receivables");
  await expect(page.getByText("Acme Retail")).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "1–30" }).first(),
  ).toBeVisible();
  await expect(page.getByTestId("aged-semantics-note")).toContainText(
    "due date versus the as-of date",
  );
  await expect(page.getByTestId("aged-reconciliation")).toBeVisible();
  await expect(page.getByTestId("aged-reconciliation")).toContainText(
    "TB balance",
  );
  await expect(page.getByTestId("aged-grand-total")).toHaveText("£150.00");
});

test("VAT return renders boxes 1-9 with the filing due date", async ({ page }) => {
  await setup(page);
  await page.goto("/reports/vat-return");
  await expect(page.getByTestId("vat-box1")).toContainText("£120.00");
  await expect(page.getByTestId("vat-box5")).toContainText("payable");
  await expect(page.getByTestId("vat-due-date")).toContainText("2027-01-31");
  await expect(page.getByTestId("vat-breakdown")).toContainText(
    "Sales output VAT",
  );
});

test("VAT return labels box 5 as a repayment when is_repayment", async ({ page }) => {
  await setup(page, FULL_PERMISSIONS, { vatRepayment: true });
  await page.goto("/reports/vat-return");
  await expect(page.getByTestId("vat-box5")).toContainText("repayment");
  await expect(page.getByText("Repayment due to you")).toBeVisible();
});

test("VAT return refuses a start date after the end date", async ({ page }) => {
  await setup(page);
  await page.goto("/reports/vat-return?from=2026-12-01&to=2026-12-31");
  await expect(page.getByTestId("vat-box1")).toContainText("£120.00");

  await page.locator("#vat-from").fill("2026-12-31");
  await page.locator("#vat-to").fill("2026-12-01");
  await page.getByRole("button", { name: "Run" }).click();

  const alert = page.getByTestId("vat-date-error");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("From date must be on or before to date.");
  await expect(page.locator("#vat-from")).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#vat-to")).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#vat-from")).toHaveAttribute(
    "aria-describedby",
    "vat-date-error",
  );
  await expect(page.locator("#vat-to")).toHaveAttribute(
    "aria-describedby",
    "vat-date-error",
  );
  await expect(page).toHaveURL(/from=2026-12-01/);
  await expect(page).toHaveURL(/to=2026-12-31/);

  await page.getByRole("button", { name: "Reset" }).click();
  await expect(alert).toHaveCount(0);
  await expect(page.locator("#vat-from")).toHaveValue("");
  await expect(page.locator("#vat-to")).toHaveValue("");
});

test("supplier performance runs between the chosen start and end dates", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/reports/supplier-performance");
  await expect(page.getByRole("cell", { name: /Acme Supplies/ })).toBeVisible();

  await page.locator("#supplier-perf-from").fill("2026-11-01");
  await page.locator("#supplier-perf-to").fill("2026-11-30");
  await page.getByRole("button", { name: "Run" }).click();

  await expect(page).toHaveURL(/from_date=2026-11-01/);
  await expect(page).toHaveURL(/to_date=2026-11-30/);
  expect(
    state.supplierQueries.some(
      (query) =>
        query.includes("from_date=2026-11-01") &&
        query.includes("to_date=2026-11-30"),
    ),
  ).toBe(true);
});

test("supplier performance refuses a start date after the end date", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/reports/supplier-performance?from_date=2026-12-01&to_date=2026-12-31");
  await expect(page.getByRole("cell", { name: /Acme Supplies/ })).toBeVisible();
  const requestCount = state.supplierQueries.length;

  await page.locator("#supplier-perf-from").fill("2026-12-31");
  await page.locator("#supplier-perf-to").fill("2026-12-01");
  await page.getByRole("button", { name: "Run" }).click();

  const alert = page.getByTestId("supplier-perf-date-error");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("From date must be on or before to date.");
  await expect(page.locator("#supplier-perf-from")).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(page.locator("#supplier-perf-to")).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(page.locator("#supplier-perf-from")).toHaveAttribute(
    "aria-describedby",
    "supplier-perf-date-error",
  );
  await expect(page.locator("#supplier-perf-to")).toHaveAttribute(
    "aria-describedby",
    "supplier-perf-date-error",
  );
  await expect(page).toHaveURL(/from_date=2026-12-01/);
  await expect(page).toHaveURL(/to_date=2026-12-31/);
  expect(state.supplierQueries.length).toBe(requestCount);
  expect(
    state.supplierQueries.filter((query) =>
      query.includes("from_date=2026-12-31"),
    ),
  ).toHaveLength(0);

  await page.getByRole("button", { name: "Reset" }).click();
  await expect(alert).toHaveCount(0);
  await expect(page.locator("#supplier-perf-from")).toHaveValue("");
  await expect(page.locator("#supplier-perf-to")).toHaveValue("");
  await expect(page.locator("#supplier-perf-from")).not.toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(page.locator("#supplier-perf-to")).not.toHaveAttribute(
    "aria-invalid",
    "true",
  );
});

test("sales analysis runs between the chosen start and end dates", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/reports/sales-analysis");
  await expect(page.getByRole("cell", { name: /Acme Retail/ })).toBeVisible();

  await page.locator("#sales-analysis-from").fill("2026-11-01");
  await page.locator("#sales-analysis-to").fill("2026-11-30");
  await page.getByRole("button", { name: "Run" }).click();

  await expect(page).toHaveURL(/from_date=2026-11-01/);
  await expect(page).toHaveURL(/to_date=2026-11-30/);
  expect(
    state.salesAnalysisQueries.some(
      (query) =>
        query.includes("from_date=2026-11-01") &&
        query.includes("to_date=2026-11-30"),
    ),
  ).toBe(true);
});

test("sales analysis refuses a start date after the end date", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/reports/sales-analysis?from_date=2026-12-01&to_date=2026-12-31");
  await expect(page.getByRole("cell", { name: /Acme Retail/ })).toBeVisible();
  const requestCount = state.salesAnalysisQueries.length;

  await page.locator("#sales-analysis-from").fill("2026-12-31");
  await page.locator("#sales-analysis-to").fill("2026-12-01");
  await page.getByRole("button", { name: "Run" }).click();

  const alert = page.getByTestId("sales-analysis-date-error");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("From date must be on or before to date.");
  await expect(page.locator("#sales-analysis-from")).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(page.locator("#sales-analysis-to")).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(page.locator("#sales-analysis-from")).toHaveAttribute(
    "aria-describedby",
    "sales-analysis-date-error",
  );
  await expect(page.locator("#sales-analysis-to")).toHaveAttribute(
    "aria-describedby",
    "sales-analysis-date-error",
  );
  await expect(page).toHaveURL(/from_date=2026-12-01/);
  await expect(page).toHaveURL(/to_date=2026-12-31/);
  expect(state.salesAnalysisQueries.length).toBe(requestCount);
  expect(
    state.salesAnalysisQueries.filter((query) =>
      query.includes("from_date=2026-12-31"),
    ),
  ).toHaveLength(0);

  await page.getByRole("button", { name: "Reset" }).click();
  await expect(alert).toHaveCount(0);
  await expect(page.locator("#sales-analysis-from")).toHaveValue("");
  await expect(page.locator("#sales-analysis-to")).toHaveValue("");
  await expect(page.locator("#sales-analysis-from")).not.toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(page.locator("#sales-analysis-to")).not.toHaveAttribute(
    "aria-invalid",
    "true",
  );
});

test("purchase analysis runs between the chosen start and end dates", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/reports/purchase-analysis");
  await expect(page.getByRole("cell", { name: /Acme Supplies/ })).toBeVisible();

  await page.locator("#purchase-analysis-from").fill("2026-11-01");
  await page.locator("#purchase-analysis-to").fill("2026-11-30");
  await page.getByRole("button", { name: "Run" }).click();

  await expect(page).toHaveURL(/from_date=2026-11-01/);
  await expect(page).toHaveURL(/to_date=2026-11-30/);
  expect(
    state.purchaseAnalysisQueries.some(
      (query) =>
        query.includes("from_date=2026-11-01") &&
        query.includes("to_date=2026-11-30"),
    ),
  ).toBe(true);
});

test("purchase analysis refuses a start date after the end date", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/reports/purchase-analysis?from_date=2026-12-01&to_date=2026-12-31");
  await expect(page.getByRole("cell", { name: /Acme Supplies/ })).toBeVisible();
  const requestCount = state.purchaseAnalysisQueries.length;

  await page.locator("#purchase-analysis-from").fill("2026-12-31");
  await page.locator("#purchase-analysis-to").fill("2026-12-01");
  await page.getByRole("button", { name: "Run" }).click();

  const alert = page.getByTestId("purchase-analysis-date-error");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("From date must be on or before to date.");
  await expect(page.locator("#purchase-analysis-from")).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(page.locator("#purchase-analysis-to")).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(page.locator("#purchase-analysis-from")).toHaveAttribute(
    "aria-describedby",
    "purchase-analysis-date-error",
  );
  await expect(page.locator("#purchase-analysis-to")).toHaveAttribute(
    "aria-describedby",
    "purchase-analysis-date-error",
  );
  await expect(page).toHaveURL(/from_date=2026-12-01/);
  await expect(page).toHaveURL(/to_date=2026-12-31/);
  expect(state.purchaseAnalysisQueries.length).toBe(requestCount);
  expect(
    state.purchaseAnalysisQueries.filter((query) =>
      query.includes("from_date=2026-12-31"),
    ),
  ).toHaveLength(0);

  await page.getByRole("button", { name: "Reset" }).click();
  await expect(alert).toHaveCount(0);
  await expect(page.locator("#purchase-analysis-from")).toHaveValue("");
  await expect(page.locator("#purchase-analysis-to")).toHaveValue("");
  await expect(page.locator("#purchase-analysis-from")).not.toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(page.locator("#purchase-analysis-to")).not.toHaveAttribute(
    "aria-invalid",
    "true",
  );
});

test("dashboard KPIs come from the dashboard read model", async ({ page }) => {
  await setup(page);
  await page.goto("/");
  await expect(page.getByText("Cash at bank", { exact: true })).toBeVisible();
  await expect(page.getByText("£12,345.00").first()).toBeVisible();
  await expect(page.getByText("AR overdue", { exact: true })).toBeVisible();
  await expect(page.getByText("Reorder watch").first()).toBeVisible();
});

test("operational-only dashboard omits the financial tiles", async ({ page }) => {
  await setup(page, OPERATIONAL_PERMISSIONS);
  await page.goto("/");
  await expect(page.getByText("Stock value", { exact: true })).toBeVisible();
  await expect(page.getByText("Cash at bank")).toHaveCount(0);
  await expect(page.getByText("AR overdue", { exact: true })).toHaveCount(0);
});

test("export flow queues, polls to success and downloads the CSV", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/reports/trial-balance?as_at=2026-12-15");
  await page.getByTestId("report-export-button").click();
  await expect(page.getByTestId("report-export-status")).toContainText(
    "Export ready",
  );
  expect(state.exportCreates[0]).toMatchObject({
    report_key: "trial_balance",
  });
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("report-export-download").click(),
  ]);
  expect(await download.suggestedFilename()).toContain("trial_balance");
  expect(state.downloads).toBe(1);
});
