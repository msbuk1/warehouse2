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
  theme: "as400" as const,
  themeMode: "dark" as const,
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
        { name: "journal_entry_id", category: "text", data_type: "uuid" },
        { name: "account_code", category: "text", data_type: "text" },
        { name: "account_name", category: "text", data_type: "text" },
        { name: "debit", category: "numeric", data_type: "numeric" },
        { name: "credit", category: "numeric", data_type: "numeric" },
        { name: "dimensions", category: "jsonb", data_type: "jsonb" },
      ],
    },
    {
      name: "reporting_account_daily_balances",
      columns: [
        { name: "account_code", category: "text", data_type: "text" },
        { name: "accounting_date", category: "date", data_type: "date" },
        { name: "total_debit", category: "numeric", data_type: "numeric" },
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
      columns.map((column) => [column, column === "account_code" ? "4000" : "125.50"]),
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
  await page.getByRole("button", { name: "RAW SQL", exact: true }).click();
  const editor = page.getByTestId("qw-sql-editor").locator(".cm-content");
  await editor.click();
  await page.keyboard.insertText(sql);
}

test("reporter sees the workspace, approved views and schema browser", async ({ page }) => {
  await setup(page, { runs: [runRow({})] });
  await page.goto("/query-writer");
  await expect(
    page.getByRole("heading", { name: "QUERY WRITER", exact: true }),
  ).toBeVisible();
  const firstView = page.getByTestId("qw-schema-view-reporting_journal_lines");
  await expect(firstView).toBeVisible();
  await expect(firstView).toContainText("account_code");
  await expect(firstView).toContainText("NOT IN BUILDER");
  await expect(page.getByTestId("qw-view-select")).toHaveValue(
    "reporting_journal_lines",
  );
  await expect(page.getByTestId("qw-run-button")).toBeVisible();
  await expect(page.getByTestId("qw-save-button")).toBeVisible();
  await expect(page.getByTestId("qw-no-results")).toBeVisible();
  await expect(page.getByTestId("qw-run-statement-run-1")).toBeVisible();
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
    "reports:query:run REQUIRED",
  );
  await expect(page.getByTestId("qw-run-button")).toHaveCount(0);
  await expect(page.getByTestId("qw-save-button")).toHaveCount(0);
});

test("visual builder run posts a parameterised definition and renders results", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/query-writer");
  await page.getByTestId("qw-field-select").selectOption("account_code");
  await page.getByTestId("qw-add-field").click();
  await page.getByTestId("qw-field-select").selectOption("debit");
  await page.getByTestId("qw-add-field").click();
  await expect(page.getByTestId("qw-field-chip-account_code")).toBeVisible();
  await expect(page.getByTestId("qw-field-chip-debit")).toBeVisible();

  await page.getByTestId("qw-add-filter").click();
  await page.getByTestId("qw-filter-field-0").selectOption("debit");
  await page.getByTestId("qw-filter-op-0").selectOption("gte");
  await page.getByTestId("qw-filter-value-0").fill("100");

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
    "PROVIDE A VALUE FOR :code.",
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
  await expect(notice).toContainText("TRUNCATED");
  await expect(notice).toContainText("FIRST 3 ROWS");
  await expect(notice).toContainText("ROW CAP HIT");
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
  await expect(page.getByText("QUERY SAVED.")).toBeVisible();
  expect(state.savedCreates[0]).toMatchObject({
    name: "My audit query",
    mode: "RAW",
    sql_text: "SELECT 1",
    shared: true,
  });
  await expect(page.locator("#qw-saved-title")).toContainText("SAVED QUERIES");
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
  await expect(page.getByTestId("qw-view-select")).toHaveValue(
    "reporting_account_daily_balances",
  );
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
    "[ UNSHARE ]",
  );
  expect(state.shares[0]).toEqual({ id: "saved-own", shared: true });

  await page.getByTestId("qw-saved-delete-saved-own").click();
  await expect(page.locator("dialog[open]")).toContainText("DELETE SAVED QUERY");
  await page
    .locator("dialog[open]")
    .getByRole("button", { name: "[ DELETE ]" })
    .click();
  await expect(page.getByText("QUERY DELETED.")).toBeVisible();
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
  await expect(page.getByText("[ BLOCKED ]").first()).toBeVisible();
  await page.getByTestId("qw-run-statement-run-ok").click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog).toContainText("RUN HISTORY");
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
    "EXPORT READY (AS AT EXPORT TIME)",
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
    "THE QUERY WRITER IS NOT CONFIGURED",
  );
  await expect(page.getByTestId("qw-run-button")).toBeDisabled();
});
