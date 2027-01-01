import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const USER_ID = "00000000-0000-0000-0000-000000000001";
const QUERY_PERMISSIONS = [
  "reports:query:view",
  "reports:query:run",
  "reports:query:save",
  "reports:query:manage",
];
const VIEW_ONLY_PERMISSIONS = ["reports:query:view"];

const BASE_USER = {
  id: USER_ID,
  login: "MSBUK1",
  displayName: "MSBUK1",
  role: "REPORTING",
  roles: ["REPORTING"],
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

const SCHEMA = {
  views: [
    {
      name: "reporting_journal_lines",
      columns: [
        {
          name: "journal_entry_id",
          category: "text",
          data_type: "uuid",
          is_key: true,
        },
        {
          name: "account_code",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "account_name",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "debit",
          category: "numeric",
          data_type: "numeric",
          is_key: false,
        },
        {
          name: "credit",
          category: "numeric",
          data_type: "numeric",
          is_key: false,
        },
        {
          name: "dimensions",
          category: "jsonb",
          data_type: "jsonb",
          is_key: false,
        },
      ],
    },
    {
      name: "reporting_account_daily_balances",
      columns: [
        {
          name: "account_code",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "accounting_date",
          category: "date",
          data_type: "date",
          is_key: false,
        },
        {
          name: "total_debit",
          category: "numeric",
          data_type: "numeric",
          is_key: false,
        },
      ],
    },
    {
      name: "reporting_sales_invoice_lines",
      columns: [
        {
          name: "customer_code",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "customer_name",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "product_code",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "product_name",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "quantity",
          category: "numeric",
          data_type: "numeric",
          is_key: false,
        },
        {
          name: "line_amount",
          category: "numeric",
          data_type: "numeric",
          is_key: false,
        },
        {
          name: "customer_id",
          category: "text",
          data_type: "uuid",
          is_key: true,
        },
        {
          name: "product_id",
          category: "text",
          data_type: "uuid",
          is_key: true,
        },
        {
          name: "vat_code_id",
          category: "text",
          data_type: "uuid",
          is_key: true,
        },
        {
          name: "dimension_value_ids",
          category: "jsonb",
          data_type: "jsonb",
          is_key: true,
        },
      ],
    },
    {
      name: "reporting_sales_order_lines",
      columns: [
        {
          name: "order_number",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "customer_code",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "customer_name",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "product_code",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "product_name",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "ordered_quantity",
          category: "numeric",
          data_type: "numeric",
          is_key: false,
        },
        {
          name: "line_amount",
          category: "numeric",
          data_type: "numeric",
          is_key: false,
        },
        {
          name: "sales_order_id",
          category: "text",
          data_type: "uuid",
          is_key: true,
        },
        {
          name: "customer_id",
          category: "text",
          data_type: "uuid",
          is_key: true,
        },
        {
          name: "product_id",
          category: "text",
          data_type: "uuid",
          is_key: true,
        },
        {
          name: "dimension_value_ids",
          category: "jsonb",
          data_type: "jsonb",
          is_key: true,
        },
      ],
    },
    {
      name: "reporting_purchase_order_lines",
      columns: [
        {
          name: "order_number",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "supplier_code",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "supplier_name",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "product_code",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "product_name",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "ordered_quantity",
          category: "numeric",
          data_type: "numeric",
          is_key: false,
        },
        {
          name: "line_amount",
          category: "numeric",
          data_type: "numeric",
          is_key: false,
        },
        {
          name: "purchase_order_id",
          category: "text",
          data_type: "uuid",
          is_key: true,
        },
        {
          name: "supplier_id",
          category: "text",
          data_type: "uuid",
          is_key: true,
        },
        {
          name: "product_id",
          category: "text",
          data_type: "uuid",
          is_key: true,
        },
        {
          name: "dimension_value_ids",
          category: "jsonb",
          data_type: "jsonb",
          is_key: true,
        },
      ],
    },
    {
      name: "reporting_goods_receipt_lines",
      columns: [
        {
          name: "receipt_number",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "supplier_code",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "product_code",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "product_name",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "received_quantity",
          category: "numeric",
          data_type: "numeric",
          is_key: false,
        },
        {
          name: "line_amount",
          category: "numeric",
          data_type: "numeric",
          is_key: false,
        },
        {
          name: "goods_receipt_id",
          category: "text",
          data_type: "uuid",
          is_key: true,
        },
        {
          name: "purchase_order_id",
          category: "text",
          data_type: "uuid",
          is_key: true,
        },
        {
          name: "supplier_id",
          category: "text",
          data_type: "uuid",
          is_key: true,
        },
        {
          name: "product_id",
          category: "text",
          data_type: "uuid",
          is_key: true,
        },
        {
          name: "warehouse_id",
          category: "text",
          data_type: "uuid",
          is_key: true,
        },
        {
          name: "location_id",
          category: "text",
          data_type: "uuid",
          is_key: true,
        },
        {
          name: "lot_id",
          category: "text",
          data_type: "uuid",
          is_key: true,
        },
        {
          name: "dimension_value_ids",
          category: "jsonb",
          data_type: "jsonb",
          is_key: true,
        },
      ],
    },
    {
      name: "reporting_shipment_lines",
      columns: [
        {
          name: "shipment_number",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "customer_code",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "customer_name",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "product_code",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "product_name",
          category: "text",
          data_type: "text",
          is_key: false,
        },
        {
          name: "shipped_quantity",
          category: "numeric",
          data_type: "numeric",
          is_key: false,
        },
        {
          name: "line_amount",
          category: "numeric",
          data_type: "numeric",
          is_key: false,
        },
        {
          name: "shipment_id",
          category: "text",
          data_type: "uuid",
          is_key: true,
        },
        {
          name: "sales_order_id",
          category: "text",
          data_type: "uuid",
          is_key: true,
        },
        {
          name: "customer_id",
          category: "text",
          data_type: "uuid",
          is_key: true,
        },
        {
          name: "product_id",
          category: "text",
          data_type: "uuid",
          is_key: true,
        },
        {
          name: "warehouse_id",
          category: "text",
          data_type: "uuid",
          is_key: true,
        },
        {
          name: "dimension_value_ids",
          category: "jsonb",
          data_type: "jsonb",
          is_key: true,
        },
      ],
    },
    {
      name: "reporting_stock_balances",
      columns: [
        { name: "product_code", category: "text", data_type: "text", is_key: false },
        { name: "product_name", category: "text", data_type: "text", is_key: false },
        { name: "warehouse_code", category: "text", data_type: "text", is_key: false },
        { name: "location_code", category: "text", data_type: "text", is_key: false },
        { name: "on_hand", category: "numeric", data_type: "numeric", is_key: false },
        { name: "allocated", category: "numeric", data_type: "numeric", is_key: false },
        { name: "available", category: "numeric", data_type: "numeric", is_key: false },
        { name: "reorder_point", category: "numeric", data_type: "numeric", is_key: false },
      ],
    },
    {
      name: "reporting_products",
      columns: [
        { name: "product_code", category: "text", data_type: "text", is_key: false },
        { name: "product_name", category: "text", data_type: "text", is_key: false },
        { name: "type_code", category: "text", data_type: "text", is_key: false },
        { name: "type_name", category: "text", data_type: "text", is_key: false },
        { name: "category_code", category: "text", data_type: "text", is_key: false },
        { name: "category_name", category: "text", data_type: "text", is_key: false },
        { name: "retail_price", category: "numeric", data_type: "numeric", is_key: false },
        { name: "wac", category: "numeric", data_type: "numeric", is_key: false },
      ],
    },
  ],
  limits: { default_limit: 1000, max_limit: 5000, timeout_ms: 30000 },
  configured: true,
};

interface State {
  runBodies: MockRecord[];
  savedCreates: MockRecord[];
  savedPatches: MockRecord[];
  savedDeletes: string[];
  shares: MockRecord[];
  exportCreates: MockRecord[];
  exportStatusCalls: number;
  downloads: number;
  saved: MockRecord[];
}

interface SetupOptions {
  permissions?: string[];
  configured?: boolean;
  saved?: MockRecord[];
  runs?: MockRecord[];
}

function savedRow(overrides: MockRecord): MockRecord {
  return {
    id: "saved-1",
    owner_user_id: USER_ID,
    name: "My saved query",
    description: null,
    mode: "RAW",
    definition: null,
    sql_text: "SELECT 1",
    shared: false,
    created_at: "2026-12-16T09:00:00Z",
    updated_at: "2026-12-16T09:00:00Z",
    ...overrides,
  };
}

function runRow(overrides: MockRecord): MockRecord {
  return {
    id: "run-1",
    actor_user_id: USER_ID,
    saved_query_id: null,
    mode: "RAW",
    statement_text: "SELECT account_code FROM reporting_journal_lines",
    params: {},
    duration_ms: 7,
    row_count: 2,
    truncated: false,
    outcome: "SUCCEEDED",
    error_code: null,
    error_message: null,
    created_at: "2026-12-16T09:30:00Z",
    ...overrides,
  };
}

const BUILDER_CELL_VALUES: Record<string, unknown> = {
  account_code: "4000",
  customer_code: "CUST-001",
  customer_name: "ACME LTD",
  product_code: "SKU-100",
  product_name: "WIDGET",
  customer_id: "11111111-1111-1111-1111-111111111111",
  product_id: "22222222-2222-2222-2222-222222222222",
  vat_code_id: "33333333-3333-3333-3333-333333333333",
  dimension_value_ids: ["dim-a"],
};

function builderResult(body: MockRecord): MockRecord {
  const definition = (body.definition ?? {}) as MockRecord;
  const groupBy = Array.isArray(definition.group_by)
    ? (definition.group_by as string[])
    : [];
  const fields = Array.isArray(definition.fields)
    ? (definition.fields as string[])
    : [];
  const aggregates = Array.isArray(definition.aggregates)
    ? (definition.aggregates as { function: string; field: string }[])
    : [];
  const aggAliases = aggregates.map(
    (agg) => `${agg.function}_${agg.field === "*" ? "all" : agg.field}`,
  );
  const columns =
    groupBy.length > 0
      ? [...groupBy, ...aggAliases]
      : aggregates.length > 0
        ? aggAliases
        : fields;
  const rows = [
    Object.fromEntries(
      columns.map((column) => [
        column,
        Object.prototype.hasOwnProperty.call(BUILDER_CELL_VALUES, column)
          ? BUILDER_CELL_VALUES[column]
          : "125.50",
      ]),
    ),
  ];
  return {
    run_id: "run-build-1",
    mode: "BUILDER",
    outcome: "SUCCEEDED",
    columns,
    rows,
    truncated: false,
    row_count: rows.length,
    duration_ms: 8,
  };
}

async function mockApi(page: Page, state: State, opts: SetupOptions) {
  const permissions = opts.permissions ?? QUERY_PERMISSIONS;
  const configured = opts.configured ?? true;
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

      if (path === "/reports/query/schema" && method === "GET") {
        return json(route, { ...SCHEMA, configured });
      }

      if (path === "/reports/query/run" && method === "POST") {
        const body = bodyJson(route);
        state.runBodies.push(body);
        if (body.mode === "RAW") {
          const sql = typeof body.sql === "string" ? body.sql : "";
          if (sql.toUpperCase().includes("DELETE")) {
            return json(
              route,
              {
                error: {
                  code: "unprocessable",
                  message: "Raw queries must start with SELECT or WITH.",
                  details: { error_code: "NOT_A_SELECT" },
                },
              },
              422,
            );
          }
          if (sql.includes("TRUNCATED")) {
            return json(route, {
              run_id: "run-trunc-1",
              mode: "RAW",
              outcome: "SUCCEEDED",
              columns: ["account_code"],
              rows: [
                { account_code: "A" },
                { account_code: "B" },
                { account_code: "C" },
              ],
              truncated: true,
              row_count: 3,
              duration_ms: 12,
            });
          }
          if (sql.includes(":code")) {
            const params = (body.params ?? {}) as MockRecord;
            return json(route, {
              run_id: "run-raw-code",
              mode: "RAW",
              outcome: "SUCCEEDED",
              columns: ["account_code"],
              rows: [{ account_code: String(params.code ?? "") }],
              truncated: false,
              row_count: 1,
              duration_ms: 5,
            });
          }
          return json(route, {
            run_id: "run-raw-1",
            mode: "RAW",
            outcome: "SUCCEEDED",
            columns: ["db_user"],
            rows: [{ db_user: "warehouse2_reporting" }],
            truncated: false,
            row_count: 1,
            duration_ms: 5,
          });
        }
        return json(route, builderResult(body));
      }

      if (path === "/reports/query/runs" && method === "GET") {
        return json(route, opts.runs ?? []);
      }

      if (path === "/reports/query/saved" && method === "GET") {
        return json(route, state.saved);
      }
      if (path === "/reports/query/saved" && method === "POST") {
        const body = bodyJson(route);
        state.savedCreates.push(body);
        const created = savedRow({
          id: `saved-new-${state.savedCreates.length}`,
          owner_user_id: USER_ID,
          name: body.name,
          description: body.description ?? null,
          mode: body.mode,
          definition: body.definition ?? null,
          sql_text: body.sql_text ?? null,
          shared: Boolean(body.shared),
        });
        state.saved = [created, ...state.saved];
        return json(route, created, 201);
      }
      const shareMatch = /^\/reports\/query\/saved\/([^/]+)\/share$/.exec(path);
      if (shareMatch && method === "POST") {
        const body = bodyJson(route);
        state.shares.push({ id: shareMatch[1], shared: body.shared });
        state.saved = state.saved.map((row) =>
          row.id === shareMatch[1] ? { ...row, shared: body.shared } : row,
        );
        return json(route, state.saved.find((row) => row.id === shareMatch[1]));
      }
      const savedMatch = /^\/reports\/query\/saved\/([^/]+)$/.exec(path);
      if (savedMatch && method === "PATCH") {
        const body = bodyJson(route);
        state.savedPatches.push({ id: savedMatch[1], ...body });
        state.saved = state.saved.map((row) =>
          row.id === savedMatch[1] ? { ...row, ...body } : row,
        );
        return json(route, state.saved.find((row) => row.id === savedMatch[1]));
      }
      if (savedMatch && method === "DELETE") {
        state.savedDeletes.push(savedMatch[1]);
        state.saved = state.saved.filter((row) => row.id !== savedMatch[1]);
        return route.fulfill({ status: 204, body: "" });
      }

      if (path === "/reports/query/export" && method === "POST") {
        state.exportCreates.push(bodyJson(route));
        return json(
          route,
          {
            export_id: "export-1",
            job_id: "job-1",
            status: "QUEUED",
            report_key: "custom_query",
            expires_at: "2026-12-23T00:00:00Z",
          },
          202,
        );
      }
      if (path === "/reports/exports/export-1" && method === "GET") {
        state.exportStatusCalls += 1;
        const finished = state.exportStatusCalls >= 2;
        return json(route, {
          export_id: "export-1",
          job_id: "job-1",
          report_key: "custom_query",
          params: {},
          columns: finished
            ? [{ key: "db_user", label: "db_user" }]
            : [],
          requested_by: "MSBUK1",
          requested_by_user_id: USER_ID,
          status: finished ? "SUCCEEDED" : "QUEUED",
          progress: finished ? null : 40,
          error: null,
          rows: finished ? 1 : null,
          sha256: finished ? "a".repeat(64) : null,
          byte_size: finished ? 10 : null,
          expires_at: "2026-12-23T00:00:00Z",
          created_at: "2026-12-16T10:00:00Z",
        });
      }
      if (path === "/reports/exports/export-1/download" && method === "GET") {
        state.downloads += 1;
        return route.fulfill({
          status: 200,
          contentType: "text/csv",
          headers: {
            "Content-Disposition":
              'attachment; filename="custom_query-export-1.csv"',
          },
          body: "db_user\nwarehouse2_reporting\n",
        });
      }

      if (method === "GET") {
        return json(route, {
          data: [],
          pagination: { page: 1, page_size: 20, total: 0, pages: 0 },
        });
      }
      return json(route, {});
    } catch {
      return json(route, {});
    }
  });
}

async function setup(page: Page, opts: SetupOptions = {}) {
  const state: State = {
    runBodies: [],
    savedCreates: [],
    savedPatches: [],
    savedDeletes: [],
    shares: [],
    exportCreates: [],
    exportStatusCalls: 0,
    downloads: 0,
    saved: opts.saved ?? [],
  };
  await mockApi(page, state, opts);
  return state;
}

async function typeSql(page: Page, sql: string) {
  await page.getByRole("button", { name: "Raw SQL", exact: true }).click();
  const editor = page.getByTestId("qw-sql-editor").locator(".cm-content");
  await editor.click();
  await page.keyboard.insertText(sql);
}

async function continueBuilder(page: Page) {
  await page.getByTestId("qw-step-continue").click();
}

async function goToBuilderStep(page: Page, step: number) {
  await page.getByTestId(`qw-step-button-${step}`).click();
}

async function optionValues(page: Page, testId: string): Promise<string[]> {
  return page
    .getByTestId(testId)
    .locator("option")
    .evaluateAll((options) =>
      options.map((option) => (option as HTMLOptionElement).value),
    );
}

test("reporter sees the workspace, reporting cubes and schema browser", async ({ page }) => {
  await setup(page, { runs: [runRow({})] });
  await page.goto("/query-writer");
  await expect(
    page.getByRole("heading", { name: "Query Writer", exact: true }),
  ).toBeVisible();
  const firstView = page.getByTestId("qw-schema-view-reporting_journal_lines");
  await expect(firstView).toBeVisible();
  await expect(firstView).toContainText("account_code");
  await expect(firstView).toContainText("Not in builder");
  await expect(page.getByTestId("qw-view-select")).toHaveValue(
    "reporting_journal_lines",
  );
  await expect(page.getByTestId("qw-run-button")).toBeVisible();
  await expect(page.getByTestId("qw-save-button")).toBeVisible();
  await expect(page.getByTestId("qw-no-results")).toBeVisible();
  await expect(page.getByTestId("qw-run-statement-run-1")).toBeVisible();
});

test("reporting cubes panel and builder present friendly cube metadata", async ({ page }) => {
  await setup(page);
  await page.goto("/query-writer");
  await expect(page.locator("#qw-schema-title")).toHaveText("Reporting cubes");
  await expect(page.getByText("9 cubes · Read only")).toBeVisible();
  await expect(page.getByText("Approved views")).toHaveCount(0);

  const journalCube = page.getByTestId(
    "qw-schema-view-reporting_journal_lines",
  );
  await expect(journalCube.locator("summary")).toContainText("Journal lines");
  await expect(journalCube.locator("summary")).toContainText(
    "One row per journal line",
  );
  await expect(journalCube).toContainText("reporting_journal_lines");
  await expect(journalCube).toContainText(
    "Posted journal entry, line, account and dimension maps already joined.",
  );

  const salesCube = page.getByTestId(
    "qw-schema-view-reporting_sales_invoice_lines",
  );
  await expect(salesCube.locator("summary")).toContainText(
    "Sales invoice lines",
  );
  await expect(salesCube.locator("summary")).toContainText(
    "Invoice line ∪ charge row",
  );
  await salesCube.locator("summary").click();
  await expect(salesCube).toContainText("reporting_sales_invoice_lines");
  await expect(salesCube).toContainText(
    "Invoice header, customer, product, VAT and accounts already joined.",
  );

  const viewSelect = page.getByTestId("qw-view-select");
  await expect(
    viewSelect.locator('option[value="reporting_journal_lines"]'),
  ).toHaveText("Journal lines — reporting_journal_lines");
  await expect(
    viewSelect.locator('option[value="reporting_sales_invoice_lines"]'),
  ).toHaveText("Sales invoice lines — reporting_sales_invoice_lines");
  const viewHint = page.locator("#qw-builder-view-hint");
  await expect(viewHint).toContainText("One row per journal line");
  await expect(viewHint).toContainText(
    "Posted journal entry, line, account and dimension maps already joined.",
  );
  await viewSelect.selectOption("reporting_sales_invoice_lines");
  await expect(viewSelect).toHaveValue("reporting_sales_invoice_lines");
  await expect(viewHint).toContainText("Invoice line ∪ charge row");
  await expect(viewHint).toContainText(
    "Invoice header, customer, product, VAT and accounts already joined.",
  );
});

test("new reporting cubes show friendly metadata and appear in the picker", async ({ page }) => {
  await setup(page);
  await page.goto("/query-writer");
  await expect(page.getByText("9 cubes · Read only")).toBeVisible();
  const viewSelect = page.getByTestId("qw-view-select");
  const cubes = [
    {
      name: "reporting_sales_order_lines",
      title: "Sales order lines",
      grain: "Order line ∪ charge row",
      description:
        "Order header, customer, warehouse, product, VAT, fulfilment quantities and charges already joined.",
    },
    {
      name: "reporting_purchase_order_lines",
      title: "Purchase order lines",
      grain: "Order line ∪ charge row",
      description:
        "Order header, supplier, warehouse, product, VAT, receipt/invoice progress and charges already joined.",
    },
    {
      name: "reporting_goods_receipt_lines",
      title: "Goods receipt lines",
      grain: "Receipt line ∪ charge row",
      description:
        "Receipt header, purchase order, supplier, warehouse, product, location, lot and charges already joined.",
    },
    {
      name: "reporting_shipment_lines",
      title: "Shipment lines",
      grain: "Shipment line ∪ charge row",
      description:
        "Shipment header, sales order, customer, warehouse, product, picked/shipped quantities and COGS already joined.",
    },
  ];
  for (const cube of cubes) {
    const element = page.getByTestId(`qw-schema-view-${cube.name}`);
    await element.locator("summary").click();
    await expect(element.locator("summary")).toContainText(cube.title);
    await expect(element.locator("summary")).toContainText(cube.grain);
    await expect(element).toContainText(cube.name);
    await expect(element).toContainText(cube.description);
    await expect(
      viewSelect.locator(`option[value="${cube.name}"]`),
    ).toHaveText(`${cube.title} — ${cube.name}`);
  }

  await viewSelect.selectOption("reporting_shipment_lines");
  await expect(viewSelect).toHaveValue("reporting_shipment_lines");
  const viewHint = page.locator("#qw-builder-view-hint");
  await expect(viewHint).toContainText("Shipment line ∪ charge row");
  await expect(viewHint).toContainText(
    "Shipment header, sales order, customer, warehouse, product, picked/shipped quantities and COGS already joined.",
  );
  await page
    .getByTestId("qw-rail-column-reporting_shipment_lines-shipment_number")
    .click();
  await continueBuilder(page);
  await expect(
    page.getByTestId("qw-field-select").locator('option[value="shipment_number"]'),
  ).toHaveCount(1);
  await expect(
    page.getByTestId("qw-field-select").locator('option[value="shipment_id"]'),
  ).toHaveCount(0);
});

test("query writer route denies a session without reports:query:view", async ({ page }) => {
  await setup(page, { permissions: ["dashboard:view"] });
  await page.goto("/query-writer");
  await expect(page).toHaveURL(/\/denied/);
});

test("view-only reporter sees the read-only banner and no run or save buttons", async ({ page }) => {
  await setup(page, { permissions: VIEW_ONLY_PERMISSIONS });
  await page.goto("/query-writer");
  await expect(page.getByTestId("qw-readonly-banner")).toContainText(
    "reports:query:run required",
  );
  await expect(page.getByTestId("qw-run-button")).toHaveCount(0);
  await expect(page.getByTestId("qw-save-button")).toHaveCount(0);
});

test("visual builder run posts a parameterised definition and renders results", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/query-writer");
  await continueBuilder(page);
  await page.getByTestId("qw-field-select").selectOption("account_code");
  await page.getByTestId("qw-add-field").click();
  await page.getByTestId("qw-field-select").selectOption("debit");
  await page.getByTestId("qw-add-field").click();
  await expect(page.getByTestId("qw-field-chip-account_code")).toBeVisible();
  await expect(page.getByTestId("qw-field-chip-debit")).toBeVisible();

  await continueBuilder(page);
  await page.getByTestId("qw-add-filter").click();
  await page.getByTestId("qw-filter-field-0").selectOption("debit");
  await page.getByTestId("qw-filter-op-0").selectOption("gte");
  await page.getByTestId("qw-filter-value-0").fill("100");

  await continueBuilder(page);
  await page.getByTestId("qw-sort-key").selectOption("account_code");
  await page.getByTestId("qw-add-sort").click();

  await page.getByTestId("qw-run-button").click();
  await expect(page.getByTestId("qw-results-table")).toContainText("125.50");
  expect(state.runBodies[0]).toMatchObject({
    mode: "BUILDER",
    definition: {
      view: "reporting_journal_lines",
      fields: ["account_code", "debit"],
      filters: [{ field: "debit", operator: "gte", value: "100" }],
      group_by: [],
      aggregates: [],
      sort: [{ key: "account_code", direction: "asc" }],
      limit: null,
    },
    saved_query_id: null,
  });
});

test("builder group by and aggregate runs with the compiled definition", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/query-writer");
  await continueBuilder(page);
  await page.getByTestId("qw-group-select").selectOption("account_code");
  await page.getByTestId("qw-add-group").click();
  await page.getByTestId("qw-aggregate-function").selectOption("sum");
  await page.getByTestId("qw-aggregate-field").selectOption("debit");
  await page.getByTestId("qw-add-aggregate").click();
  await expect(page.getByTestId("qw-aggregate-chip-sum_debit")).toBeVisible();
  await page.getByTestId("qw-run-button").click();
  await expect(page.getByTestId("qw-results-table")).toContainText("125.50");
  expect(state.runBodies[0]).toMatchObject({
    mode: "BUILDER",
    definition: {
      view: "reporting_journal_lines",
      fields: [],
      group_by: ["account_code"],
      aggregates: [{ function: "sum", field: "debit" }],
    },
  });
});

test("builder hides ID columns by default in every selector", async ({ page }) => {
  await setup(page);
  await page.goto("/query-writer");
  await page
    .getByTestId("qw-view-select")
    .selectOption("reporting_sales_invoice_lines");

  await continueBuilder(page);
  const fieldValues = await optionValues(page, "qw-field-select");
  expect(fieldValues).toContain("customer_code");
  expect(fieldValues).toContain("product_code");
  expect(fieldValues).not.toContain("customer_id");
  expect(fieldValues).not.toContain("product_id");
  expect(fieldValues).not.toContain("vat_code_id");
  expect(fieldValues).not.toContain("dimension_value_ids");

  const groupValues = await optionValues(page, "qw-group-select");
  expect(groupValues).toContain("customer_name");
  expect(groupValues).not.toContain("customer_id");
  expect(groupValues).not.toContain("product_id");

  await page.getByTestId("qw-aggregate-function").selectOption("count");
  const countValues = await optionValues(page, "qw-aggregate-field");
  expect(countValues).toContain("*");
  expect(countValues).toContain("customer_code");
  expect(countValues).not.toContain("customer_id");
  expect(countValues).not.toContain("dimension_value_ids");

  await page.getByTestId("qw-aggregate-function").selectOption("sum");
  const sumValues = await optionValues(page, "qw-aggregate-field");
  expect(sumValues).toContain("line_amount");
  expect(sumValues).not.toContain("customer_code");
  expect(sumValues).not.toContain("customer_id");

  await page.getByTestId("qw-field-select").selectOption("customer_code");
  await page.getByTestId("qw-add-field").click();

  await continueBuilder(page);
  await page.getByTestId("qw-add-filter").click();
  const filterValues = await optionValues(page, "qw-filter-field-0");
  expect(filterValues).toContain("customer_code");
  expect(filterValues).not.toContain("customer_id");
  expect(filterValues).not.toContain("product_id");
  expect(filterValues).not.toContain("dimension_value_ids");
  await page.getByTestId("qw-filter-value-0").fill("test");

  await continueBuilder(page);
  const sortValues = await optionValues(page, "qw-sort-key");
  expect(sortValues).toContain("customer_code");
  expect(sortValues).not.toContain("customer_id");
});

test("toggling SHOW ID COLUMNS reveals ID columns with ID labels", async ({ page }) => {
  await setup(page);
  await page.goto("/query-writer");
  await page
    .getByTestId("qw-view-select")
    .selectOption("reporting_sales_invoice_lines");
  const showIds = page.getByTestId("qw-show-ids");
  await expect(showIds).not.toBeChecked();
  await showIds.check();
  await expect(showIds).toBeChecked();

  await continueBuilder(page);
  await expect(
    page.getByTestId("qw-field-select").locator('option[value="customer_id"]'),
  ).toHaveText("customer_id · text · ID");
  expect(await optionValues(page, "qw-field-select")).toContain("product_id");
  expect(await optionValues(page, "qw-field-select")).not.toContain(
    "dimension_value_ids",
  );

  await expect(
    page.getByTestId("qw-group-select").locator('option[value="customer_id"]'),
  ).toHaveCount(1);
  await page.getByTestId("qw-aggregate-function").selectOption("count");
  await expect(
    page.getByTestId("qw-aggregate-field").locator('option[value="customer_id"]'),
  ).toHaveText("customer_id · text · ID");

  await page.getByTestId("qw-field-select").selectOption("customer_id");
  await page.getByTestId("qw-add-field").click();

  await continueBuilder(page);
  await page.getByTestId("qw-add-filter").click();
  await expect(
    page.getByTestId("qw-filter-field-0").locator('option[value="product_id"]'),
  ).toHaveText("product_id · text · ID");
  await page.getByTestId("qw-filter-value-0").fill("test");

  await continueBuilder(page);
  await expect(
    page.getByTestId("qw-sort-key").locator('option[value="customer_id"]'),
  ).toHaveCount(1);

  await goToBuilderStep(page, 1);
  await showIds.uncheck();
  await goToBuilderStep(page, 2);
  expect(await optionValues(page, "qw-field-select")).not.toContain("product_id");
  expect(await optionValues(page, "qw-group-select")).not.toContain("product_id");
  expect(await optionValues(page, "qw-aggregate-field")).not.toContain(
    "product_id",
  );
  await goToBuilderStep(page, 3);
  expect(await optionValues(page, "qw-filter-field-0")).not.toContain(
    "product_id",
  );
});

test("schema browser lists business columns before tagged ID columns", async ({ page }) => {
  await setup(page);
  await page.goto("/query-writer");
  const view = page.getByTestId("qw-schema-view-reporting_sales_invoice_lines");
  await view.locator("summary").click();
  await expect(
    view.getByTestId("qw-schema-id-group-reporting_sales_invoice_lines"),
  ).toHaveText("ID columns · Raw join only");
  const texts = await view.locator(".qw-schema-cols > li").allTextContents();
  const groupIndex = texts.findIndex((text) =>
    text.includes("ID columns · Raw join only"),
  );
  expect(groupIndex).toBeGreaterThan(0);
  for (const name of [
    "customer_code",
    "customer_name",
    "product_code",
    "product_name",
  ]) {
    const index = texts.findIndex((text) => text.startsWith(name));
    expect(index).toBeGreaterThanOrEqual(0);
    expect(index).toBeLessThan(groupIndex);
    expect(texts[index]).not.toContain("· ID");
  }
  for (const name of [
    "customer_id",
    "product_id",
    "vat_code_id",
    "dimension_value_ids",
  ]) {
    const index = texts.findIndex((text) => text.startsWith(name));
    expect(index).toBeGreaterThan(groupIndex);
    expect(texts[index]).toContain("· ID");
  }
  expect(
    texts.find((text) => text.startsWith("customer_id")),
  ).toContain("text · ID");
  expect(
    texts.find((text) => text.startsWith("dimension_value_ids")),
  ).toContain("jsonb · ID · Not in builder");
});

test("builder run over business columns shows friendly values", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/query-writer");
  await page
    .getByTestId("qw-view-select")
    .selectOption("reporting_sales_invoice_lines");
  await continueBuilder(page);
  await page.getByTestId("qw-field-select").selectOption("customer_code");
  await page.getByTestId("qw-add-field").click();
  await page.getByTestId("qw-field-select").selectOption("product_code");
  await page.getByTestId("qw-add-field").click();
  await page.getByTestId("qw-run-button").click();
  const table = page.getByTestId("qw-results-table");
  await expect(table).toContainText("customer_code");
  await expect(table).toContainText("product_code");
  await expect(table).toContainText("CUST-001");
  await expect(table).toContainText("SKU-100");
  expect(state.runBodies[0]).toMatchObject({
    mode: "BUILDER",
    definition: {
      view: "reporting_sales_invoice_lines",
      fields: ["customer_code", "product_code"],
      filters: [],
      group_by: [],
      aggregates: [],
      sort: [],
    },
  });
});

test("loading a saved builder query with ID columns keeps chips and filters editable", async ({ page }) => {
  const customerId = "11111111-1111-1111-1111-111111111111";
  const state = await setup(page, {
    saved: [
      savedRow({
        id: "saved-key",
        name: "Invoices per customer id",
        mode: "BUILDER",
        sql_text: null,
        definition: {
          view: "reporting_sales_invoice_lines",
          fields: ["customer_id", "customer_code"],
          filters: [
            { field: "customer_id", operator: "eq", value: customerId },
          ],
          group_by: [],
          aggregates: [],
          sort: [],
        },
      }),
    ],
  });
  await page.goto("/query-writer");
  await page.getByText("Invoices per customer id").click();
  await expect(page.getByTestId("qw-loaded-query")).toContainText(
    "Invoices per customer id",
  );
  await goToBuilderStep(page, 1);
  await expect(page.getByTestId("qw-show-ids")).not.toBeChecked();
  await goToBuilderStep(page, 2);
  await expect(page.getByTestId("qw-field-chip-customer_id")).toBeVisible();
  await expect(page.getByTestId("qw-field-chip-customer_id")).toContainText(
    "customer_id",
  );
  await expect(
    page.getByTestId("qw-field-select").locator('option[value="customer_id"]'),
  ).toHaveCount(1);
  await expect(
    page.getByTestId("qw-field-select").locator('option[value="product_id"]'),
  ).toHaveCount(0);
  await continueBuilder(page);
  const filterField = page.getByTestId("qw-filter-field-0");
  await expect(filterField).toHaveValue("customer_id");
  await expect(
    filterField.locator('option[value="customer_id"]'),
  ).toHaveText("customer_id · text · ID");
  await expect(page.getByTestId("qw-filter-value-0")).toHaveValue(customerId);
  await page.getByTestId("qw-run-button").click();
  await expect(page.getByTestId("qw-results-table")).toContainText("CUST-001");
  expect(state.runBodies[0]).toMatchObject({
    mode: "BUILDER",
    saved_query_id: "saved-key",
    definition: {
      view: "reporting_sales_invoice_lines",
      fields: ["customer_id", "customer_code"],
      filters: [{ field: "customer_id", operator: "eq", value: customerId }],
      group_by: [],
      aggregates: [],
      sort: [],
    },
  });
});

test("raw SQL run binds parameters from the parameter panel", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/query-writer");
  await typeSql(
    page,
    "SELECT account_code FROM reporting_journal_lines WHERE account_code = :code",
  );
  await expect(page.getByTestId("qw-params-panel")).toBeVisible();
  await page.getByTestId("qw-run-button").click();
  await expect(page.getByTestId("qw-run-error")).toContainText(
    "Enter a value for :code.",
  );
  expect(state.runBodies).toHaveLength(0);
  await page.getByTestId("qw-param-code").fill("4000");
  await page.getByTestId("qw-run-button").click();
  await expect(page.getByTestId("qw-results-table")).toContainText("4000");
  expect(state.runBodies[0]).toMatchObject({
    mode: "RAW",
    sql: "SELECT account_code FROM reporting_journal_lines WHERE account_code = :code",
    params: { code: "4000" },
    limit: null,
  });
});

test("blocked raw statement shows the server error plainly", async ({ page }) => {
  await setup(page);
  await page.goto("/query-writer");
  await typeSql(page, "DELETE FROM reporting_stock_balances");
  await page.getByTestId("qw-run-button").click();
  await expect(page.getByTestId("qw-run-error")).toContainText(
    "Raw queries must start with SELECT or WITH.",
  );
  await expect(page.getByTestId("qw-run-error")).toContainText("NOT_A_SELECT");
  await expect(page.getByTestId("qw-results-table")).toHaveCount(0);
  await expect(page.getByTestId("qw-no-results")).toBeVisible();
});

test("row cap hit shows the truncation notice beside the results", async ({ page }) => {
  await setup(page);
  await page.goto("/query-writer");
  await typeSql(page, "SELECT account_code FROM reporting_journal_lines TRUNCATED");
  await page.getByTestId("qw-run-button").click();
  const notice = page.getByTestId("qw-truncation-notice");
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("Only the first 3 rows are shown.");
  await expect(page.getByTestId("qw-results-table")).toContainText("C");
});

test("saving a query creates it and the list refreshes", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/query-writer");
  await typeSql(page, "SELECT 1");
  await page.getByTestId("qw-save-button").click();
  await expect(page.getByTestId("qw-save-name")).toBeVisible();
  await page.getByTestId("qw-save-name").fill("My audit query");
  await page.getByTestId("qw-save-shared").check();
  await page.getByTestId("qw-save-submit").click();
  await expect(page.getByText("Query saved.")).toBeVisible();
  expect(state.savedCreates[0]).toMatchObject({
    name: "My audit query",
    mode: "RAW",
    sql_text: "SELECT 1",
    shared: true,
  });
  await expect(page.locator("#qw-saved-title")).toContainText("Saved queries");
  const savedTable = page.getByRole("table", {
    name: /Saved queries visible to you/,
  });
  await expect(savedTable).toContainText("My audit query");
  await expect(page.getByTestId("qw-loaded-query")).toContainText(
    "My audit query",
  );
});

test("clicking a saved builder query loads it into the builder and runs it", async ({ page }) => {
  const state = await setup(page, {
    saved: [
      savedRow({
        id: "saved-b1",
        name: "Balances by account",
        mode: "BUILDER",
        sql_text: null,
        definition: {
          view: "reporting_account_daily_balances",
          fields: [],
          group_by: ["account_code"],
          aggregates: [{ field: "total_debit", function: "sum" }],
          filters: [{ field: "account_code", operator: "contains", value: "40" }],
          sort: [],
        },
      }),
    ],
  });
  await page.goto("/query-writer");
  await page.getByText("Balances by account").click();
  await expect(page.getByTestId("qw-loaded-query")).toContainText(
    "Balances by account",
  );
  await goToBuilderStep(page, 1);
  await expect(page.getByTestId("qw-view-select")).toHaveValue(
    "reporting_account_daily_balances",
  );
  await goToBuilderStep(page, 2);
  await expect(page.getByTestId("qw-group-chip-account_code")).toBeVisible();
  await expect(
    page.getByTestId("qw-aggregate-chip-sum_total_debit"),
  ).toBeVisible();
  await page.getByTestId("qw-run-button").click();
  await expect(page.getByTestId("qw-results-table")).toContainText("125.50");
  expect(state.runBodies[0]).toMatchObject({
    mode: "BUILDER",
    saved_query_id: "saved-b1",
    definition: {
      view: "reporting_account_daily_balances",
      fields: [],
      group_by: ["account_code"],
      aggregates: [{ function: "sum", field: "total_debit" }],
      filters: [{ field: "account_code", operator: "contains", value: "40" }],
      sort: [],
    },
  });
});

test("share toggle and delete confirmation act on saved queries", async ({ page }) => {
  const state = await setup(page, {
    saved: [
      savedRow({ id: "saved-own", name: "Mine", owner_user_id: USER_ID }),
      savedRow({
        id: "saved-other",
        name: "Theirs",
        owner_user_id: "00000000-0000-0000-0000-000000000002",
        shared: true,
      }),
    ],
  });
  await page.goto("/query-writer");
  await page.getByTestId("qw-saved-share-saved-own").click();
  await expect(page.getByTestId("qw-saved-share-saved-own")).toHaveText(
    "Unshare",
  );
  expect(state.shares[0]).toEqual({ id: "saved-own", shared: true });

  await page.getByTestId("qw-saved-delete-saved-own").click();
  await expect(page.locator("dialog[open]")).toContainText("Delete saved query");
  await page
    .locator("dialog[open]")
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(page.getByText("Query deleted.")).toBeVisible();
  expect(state.savedDeletes).toContain("saved-own");
  await expect(page.getByText("Mine", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Theirs")).toBeVisible();
});

test("run history opens a detail dialog with the full statement", async ({ page }) => {
  const statement =
    "WITH s AS (SELECT 1 AS n) SELECT n FROM s WHERE n > :min_n";
  await setup(page, {
    runs: [
      runRow({
        id: "run-ok",
        statement_text: statement,
        params: { min_n: "0" },
      }),
      runRow({
        id: "run-blocked",
        outcome: "BLOCKED",
        statement_text: "DELETE FROM reporting_stock_balances",
        params: {},
        row_count: 0,
        error_code: "NOT_A_SELECT",
        error_message: "Raw queries must start with SELECT or WITH.",
      }),
    ],
  });
  await page.goto("/query-writer");
  await expect(page.getByText("Blocked").first()).toBeVisible();
  await page.getByTestId("qw-run-statement-run-ok").click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog).toContainText("Run history");
  await expect(page.getByTestId("qw-history-statement")).toHaveText(statement);
  await expect(page.getByTestId("qw-history-params")).toContainText('"min_n": "0"');
});

test("export queues a background job and downloads the CSV", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/query-writer");
  await typeSql(page, "SELECT 1");
  await page.getByTestId("qw-run-button").click();
  await expect(page.getByTestId("qw-results-table")).toContainText(
    "warehouse2_reporting",
  );
  await page.getByTestId("qw-export-button").click();
  await expect(page.getByTestId("qw-export-status")).toContainText(
    "Export ready",
  );
  expect(state.exportCreates[0]).toMatchObject({
    mode: "RAW",
    sql: "SELECT 1",
    params: {},
  });
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("qw-export-download").click(),
  ]);
  expect(await download.suggestedFilename()).toBe("custom_query-export-1.csv");
  expect(state.downloads).toBe(1);
});

test("unconfigured reporting login disables running and shows a banner", async ({ page }) => {
  await setup(page, { configured: false });
  await page.goto("/query-writer");
  await expect(page.getByTestId("qw-not-configured")).toContainText(
    "The Query Writer is not configured",
  );
  await expect(page.getByTestId("qw-run-button")).toBeDisabled();
});

test("QRY-02 wizard steps build a grouped report in thinking order", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/query-writer");
  await expect(page.getByTestId("qw-step-button-1")).toBeVisible();
  await page
    .getByTestId("qw-view-select")
    .selectOption("reporting_sales_invoice_lines");
  await continueBuilder(page);

  await page.getByTestId("qw-group-select").selectOption("customer_code");
  await page.getByTestId("qw-add-group").click();
  await page.getByTestId("qw-aggregate-function").selectOption("sum");
  await page.getByTestId("qw-aggregate-field").selectOption("line_amount");
  await page.getByTestId("qw-add-aggregate").click();
  await expect(page.getByTestId("qw-builder-summary")).toContainText(
    "customer_code",
  );

  await continueBuilder(page);
  await expect(page.getByTestId("qw-field-select")).toHaveCount(0);
  await page.getByTestId("qw-add-filter").click();
  await page.getByTestId("qw-filter-value-0").fill("CUST-001");

  await continueBuilder(page);
  await expect(page.getByTestId("qw-row-limit")).toBeVisible();
  await page.getByTestId("qw-sort-key").selectOption("sum_line_amount");
  await page.getByTestId("qw-add-sort").click();

  await continueBuilder(page);
  await expect(page.getByTestId("qw-builder-review")).toContainText(
    "customer_code",
  );

  await page.getByTestId("qw-step-back").click();
  await page.getByTestId("qw-step-back").click();
  await page.getByTestId("qw-step-back").click();
  await expect(page.getByTestId("qw-group-chip-customer_code")).toBeVisible();

  await page.getByTestId("qw-run-button").click();
  await expect(page.getByTestId("qw-results-table")).toContainText("125.50");
  expect(state.runBodies[0]).toMatchObject({
    mode: "BUILDER",
    definition: {
      view: "reporting_sales_invoice_lines",
      group_by: ["customer_code"],
      aggregates: [{ function: "sum", field: "line_amount" }],
      filters: [{ field: "customer_code", operator: "eq", value: "CUST-001" }],
      sort: [{ key: "sum_line_amount", direction: "asc" }],
    },
  });
});

test("QRY-02 wizard validation stops a grouped report with a plain field and a total over text", async ({ page }) => {
  await setup(page, {
    saved: [
      savedRow({
        id: "saved-grouped-plain",
        name: "Grouped with plain field",
        mode: "BUILDER",
        sql_text: null,
        definition: {
          view: "reporting_sales_invoice_lines",
          fields: ["customer_code", "product_name"],
          group_by: ["customer_code"],
          aggregates: [{ field: "line_amount", function: "sum" }],
          filters: [],
          sort: [],
        },
      }),
      savedRow({
        id: "saved-sum-text",
        name: "Total over text",
        mode: "BUILDER",
        sql_text: null,
        definition: {
          view: "reporting_sales_invoice_lines",
          fields: [],
          group_by: ["customer_name"],
          aggregates: [{ field: "customer_code", function: "sum" }],
          filters: [],
          sort: [],
        },
      }),
    ],
  });
  await page.goto("/query-writer");
  await page.getByText("Grouped with plain field").click();
  await expect(page.getByTestId("qw-field-chip-product_name")).toBeVisible();
  await continueBuilder(page);
  await expect(page.getByTestId("qw-step-error")).toContainText("plain field");
  await expect(page.getByTestId("qw-add-filter")).toHaveCount(0);

  await page
    .getByTestId("qw-field-chip-product_name")
    .getByRole("button", { name: "Remove field product_name" })
    .click();
  await continueBuilder(page);
  await expect(page.getByTestId("qw-add-filter")).toBeVisible();

  await page.getByText("Total over text").click();
  await continueBuilder(page);
  await expect(page.getByTestId("qw-step-error")).toContainText(
    "needs a number column",
  );
});

test("QRY-03 raw mode suggests approved names and starters insert runnable SQL", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/query-writer");
  await page.getByRole("button", { name: "Raw SQL", exact: true }).click();
  await expect(page.getByTestId("qw-params-help")).toContainText(":code");

  await page.getByTestId("qw-starter-sales-by-customer").click();
  const editor = page.getByTestId("qw-sql-editor");
  await expect(editor).toContainText("reporting_sales_invoice_lines");
  await expect(editor).toContainText("SUM(net_amount)");
  await page.getByTestId("qw-run-button").click();
  await expect(page.getByTestId("qw-results-table")).toContainText(
    "warehouse2_reporting",
  );
  expect(String(state.runBodies[0]?.sql ?? "")).toContain(
    "FROM reporting_sales_invoice_lines",
  );

  await editor.locator(".cm-content").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" cust");
  await expect(page.locator(".cm-tooltip-autocomplete")).toContainText(
    "customer_code",
  );

  await page.getByTestId("qw-starter-stock-below-reorder-point").click();
  await expect(editor).toContainText("reporting_stock_balances");
  await expect(editor).toContainText("available < reorder_point");

  await page.getByTestId("qw-starter-products-by-type").click();
  await expect(editor).toContainText("reporting_products");
  await expect(editor).toContainText("type_code");
});

test("QRY-09 rail selects a cube in builder mode and inserts names in raw mode", async ({ page }) => {
  await setup(page);
  await page.goto("/query-writer");

  const salesCube = page.getByTestId(
    "qw-schema-view-reporting_sales_invoice_lines",
  );
  await salesCube.locator("summary").click();
  await page
    .getByTestId("qw-rail-cube-reporting_sales_invoice_lines")
    .click();
  await expect(page.getByTestId("qw-view-select")).toHaveValue(
    "reporting_sales_invoice_lines",
  );
  await salesCube
    .getByTestId("qw-rail-column-reporting_sales_invoice_lines-customer_code")
    .click();
  await continueBuilder(page);
  await expect(page.getByTestId("qw-field-chip-customer_code")).toBeVisible();

  await page.getByRole("button", { name: "Raw SQL", exact: true }).click();
  const editor = page.getByTestId("qw-sql-editor");
  await editor.locator(".cm-content").click();
  const journalCube = page.getByTestId(
    "qw-schema-view-reporting_journal_lines",
  );
  await journalCube
    .getByTestId("qw-rail-column-reporting_journal_lines-account_code")
    .click();
  await expect(editor).toContainText("account_code");
  await journalCube
    .getByTestId("qw-rail-cube-reporting_journal_lines")
    .click();
  await expect(editor).toContainText("SELECT * FROM reporting_journal_lines");
});
