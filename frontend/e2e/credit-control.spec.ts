import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const CUSTOMER1_ID = "00000000-0000-0000-0000-000000000101";
const CUSTOMER2_ID = "00000000-0000-0000-0000-000000000102";
const GROUP_ID = "00000000-0000-0000-0000-000000000201";
const TERM_ID = "00000000-0000-0000-0000-000000000202";
const RUN_ID = "00000000-0000-0000-0000-000000000301";
const RUN_NEW_ID = "00000000-0000-0000-0000-000000000302";
const JOB_NEW_ID = "00000000-0000-0000-0000-000000000303";
const STATEMENT1_ID = "00000000-0000-0000-0000-000000000401";
const STATEMENT_NEW_ID = "00000000-0000-0000-0000-000000000402";
const REMINDER1_ID = "00000000-0000-0000-0000-000000000501";
const REMINDER2_ID = "00000000-0000-0000-0000-000000000502";
const POLICY1_ID = "00000000-0000-0000-0000-000000000601";
const POLICY_ACTIVE_ID = "00000000-0000-0000-0000-000000000602";
const POLICY_NEW_ID = "00000000-0000-0000-0000-000000000603";
const STEP1_ID = "00000000-0000-0000-0000-000000000701";
const STEP_NEW_ID = "00000000-0000-0000-0000-000000000702";
const TEMPLATE1_ID = "00000000-0000-0000-0000-000000000801";
const TEMPLATE2_ID = "00000000-0000-0000-0000-000000000802";
const INVOICE_ID = "00000000-0000-0000-0000-000000000901";
const INVOICE2_ID = "00000000-0000-0000-0000-000000000902";
const INVOICE3_ID = "00000000-0000-0000-0000-000000000903";
const SO_ID = "00000000-0000-0000-0000-000000001001";
const AR_ACCOUNT_ID = "00000000-0000-0000-0000-000000001101";
const JOURNAL_ID = "00000000-0000-0000-0000-000000001201";
const DISPUTE_NEW_ID = "00000000-0000-0000-0000-000000001301";
const PROMISE_NEW_ID = "00000000-0000-0000-0000-000000001401";

const FULL_PERMISSIONS = [
  "dashboard:view",
  "sales:statements:view",
  "sales:statements:run",
  "sales:creditcontrol:view",
  "sales:creditcontrol:manage",
  "sales:reminder:suggest",
  "sales:reminder:release",
  "partners:customer:view",
  "partners:customer:edit",
  "partners:customer:hold",
  "partners:payment-term:view",
  "partners:customer-group:view",
  "sales:invoice:view",
  "sales:invoice:void",
  "sales:invoice:writeoff",
  "sales:creditnote:issue",
];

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

function json(route: Route, body: unknown, status = 200, etag?: string) {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: etag ? { ETag: etag } : undefined,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function bodyJson(route: Route): MockRecord {
  try {
    return (route.request().postDataJSON() ?? {}) as MockRecord;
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

function errorBody(message: string, code = "unprocessable") {
  return { error: { code, message, details: null, request_id: "test-req" } };
}

const CUSTOMERS: MockRecord[] = [
  {
    id: CUSTOMER1_ID,
    code: "ACM-001",
    name: "Acme Manufacturing",
    is_active: true,
    default_bank_account_id: null,
    payment_term_id: TERM_ID,
    credit_limit: "10000.00",
    currency: "GBP",
    vat_registration_number: null,
    tax_status: null,
    vat_code_id: null,
    customer_group_id: GROUP_ID,
    credit_hold: false,
    credit_warn_only: false,
    email: "orders@acme.example",
    phone: "0113 496 1000",
    has_bank_details: false,
    account_number_masked: null,
    address_line1: "Unit 4, Canal Works",
    address_line2: "Armley",
    city: "Leeds",
    county: "West Yorkshire",
    postcode: "LS1 1AA",
    country_code: "GB",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: CUSTOMER2_ID,
    code: "BET-001",
    name: "Beta Wholesale",
    is_active: true,
    default_bank_account_id: null,
    payment_term_id: TERM_ID,
    credit_limit: "5000.00",
    currency: "GBP",
    vat_registration_number: null,
    tax_status: null,
    vat_code_id: null,
    customer_group_id: GROUP_ID,
    credit_hold: false,
    credit_warn_only: false,
    email: null,
    phone: null,
    has_bank_details: false,
    account_number_masked: null,
    address_line1: null,
    address_line2: null,
    city: null,
    county: null,
    postcode: null,
    country_code: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

function statementOut(overrides: MockRecord = {}): MockRecord {
  return {
    id: STATEMENT1_ID,
    statement_run_id: RUN_ID,
    customer_id: CUSTOMER1_ID,
    version: 2,
    period_from: "2026-11-01",
    period_to: "2026-11-30",
    opening_balance: "50.00",
    closing_balance: "120.00",
    ageing: {
      current: "10.00",
      days_1_30: "20.00",
      days_31_60: "30.00",
      days_61_90: "40.00",
      days_91_120: "15.00",
      over_120: "5.00",
      total: "120.00",
      as_at: "2026-11-30",
    },
    customer_name: "Acme Manufacturing",
    customer_address_line1: "Unit 4, Canal Works",
    customer_address_line2: "Armley",
    customer_city: "Leeds",
    customer_county: "West Yorkshire",
    customer_postcode: "LS1 1AA",
    customer_country_code: "GB",
    sha256: "abc123",
    byte_size: 1234,
    status: "RENDERED",
    error_text: null,
    ...overrides,
  };
}

function reminderSummary(id: string, customerId: string): MockRecord {
  return {
    id,
    customer_id: customerId,
    policy_id: POLICY1_ID,
    step_id: STEP1_ID,
    step_days_overdue: 7,
    interval_days: 7,
    status: "SUGGESTED",
    generation_date: "2026-12-15",
    issued_at: null,
    issued_by: null,
    cancel_reason: null,
    sha256: null,
    byte_size: null,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-12-15T09:00:00Z",
    updated_at: "2026-12-15T09:00:00Z",
  };
}

function reminderDetail(id: string, customerId: string): MockRecord {
  const summary = reminderSummary(id, customerId);
  if (id === REMINDER2_ID) {
    return {
      ...summary,
      invoices: [
        {
          id: "ri-3",
          reminder_id: id,
          sales_invoice_id: INVOICE3_ID,
          step_id: STEP1_ID,
          coverage_status: "ACTIVE",
          exclusion_reason: null,
          open_amount_snapshot: "60.00",
          sales_invoice_number: "SIN-20261201-003",
          due_date: "2026-11-20",
        },
      ],
      template_code: "REMINDER_1",
      template_subject: "Reminder",
      template_body: "Body",
      overdue_amount: "60.00",
      oldest_due_date: "2026-11-20",
    };
  }
  return {
    ...summary,
    invoices: [
      {
        id: "ri-1",
        reminder_id: id,
        sales_invoice_id: INVOICE_ID,
        step_id: STEP1_ID,
        coverage_status: "ACTIVE",
        exclusion_reason: null,
        open_amount_snapshot: "120.00",
        sales_invoice_number: "SIN-20261201-001",
        due_date: "2026-11-01",
      },
      {
        id: "ri-2",
        reminder_id: id,
        sales_invoice_id: INVOICE2_ID,
        step_id: STEP1_ID,
        coverage_status: "EXCLUDED",
        exclusion_reason: "PAID",
        open_amount_snapshot: "0.00",
        sales_invoice_number: "SIN-20261201-002",
        due_date: "2026-10-15",
      },
    ],
    template_code: "REMINDER_1",
    template_subject: "Reminder",
    template_body: "Body",
    overdue_amount: "120.00",
    oldest_due_date: "2026-11-01",
  };
}

interface State {
  runNowConflict: boolean;
  statements: MockRecord[];
  runs: Map<string, { polls: number; run: MockRecord }>;
  runBodies: MockRecord[];
  retryCount: number;
  reminders: MockRecord[];
  reminderDetails: Map<string, MockRecord>;
  runNowCount: number;
  releaseIds: string[];
  cancelBodies: MockRecord[];
  policies: MockRecord[];
  stepBodies: MockRecord[];
  templates: MockRecord[];
  templateCreates: MockRecord[];
  disputes: MockRecord[];
  disputeBodies: MockRecord[];
  closeBodies: MockRecord[];
  promises: MockRecord[];
  promiseBodies: MockRecord[];
}

function newState(opts?: { runNowConflict?: boolean }): State {
  return {
    runNowConflict: opts?.runNowConflict ?? false,
    statements: [statementOut()],
    runs: new Map(),
    runBodies: [],
    retryCount: 0,
    reminders: [],
    reminderDetails: new Map(),
    runNowCount: 0,
    releaseIds: [],
    cancelBodies: [],
    policies: [
      {
        id: POLICY1_ID,
        name: "Standard Chase",
        is_active: false,
        version: 1,
        created_by: "MSBUK1",
        updated_by: "MSBUK1",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
        steps: [
          {
            id: STEP1_ID,
            policy_id: POLICY1_ID,
            template_id: TEMPLATE1_ID,
            days_overdue: 7,
            interval_days: 7,
            is_active: true,
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
          },
        ],
      },
      {
        id: POLICY_ACTIVE_ID,
        name: "Legacy Chase",
        is_active: true,
        version: 1,
        created_by: "MSBUK1",
        updated_by: "MSBUK1",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
        steps: [],
      },
    ],
    stepBodies: [],
    templates: [
      {
        id: TEMPLATE1_ID,
        code: "REMINDER_1",
        subject: "Payment reminder for {{customer_name}}",
        body: "Dear {{customer_name}}, overdue {{overdue_amount}}.",
        is_active: true,
        version: 1,
        created_by: "MSBUK1",
        updated_by: "MSBUK1",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
      {
        id: TEMPLATE2_ID,
        code: "STATEMENT_COVER",
        subject: "Your statement",
        body: "Statement period {{statement_period}}.",
        is_active: true,
        version: 1,
        created_by: "MSBUK1",
        updated_by: "MSBUK1",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
    ],
    templateCreates: [],
    disputes: [],
    disputeBodies: [],
    closeBodies: [],
    promises: [],
    promiseBodies: [],
  };
}

function seedReminders(state: State) {
  if (state.reminders.length === 0) {
    state.reminders = [
      reminderSummary(REMINDER1_ID, CUSTOMER1_ID),
      reminderSummary(REMINDER2_ID, CUSTOMER2_ID),
    ];
    state.reminderDetails.set(
      REMINDER1_ID,
      reminderDetail(REMINDER1_ID, CUSTOMER1_ID),
    );
    state.reminderDetails.set(
      REMINDER2_ID,
      reminderDetail(REMINDER2_ID, CUSTOMER2_ID),
    );
  }
}

const HISTORY: MockRecord[] = [
  {
    kind: "statement",
    occurred_at: "2026-12-01T09:00:00Z",
    id: STATEMENT1_ID,
    title: null,
    status: "RENDERED",
    period_from: "2026-11-01",
    period_to: "2026-11-30",
    version: 2,
    closing_balance: "120.00",
    step_days_overdue: null,
    interval_days: null,
    sales_invoice_id: null,
    reason: null,
    outcome: null,
    opened_at: null,
    closed_at: null,
    promised_date: null,
    amount: null,
    note: null,
    action: null,
    actor: null,
  },
  {
    kind: "dispute",
    occurred_at: "2026-12-02T09:00:00Z",
    id: "history-dispute-1",
    title: null,
    status: "ACTIVE",
    period_from: null,
    period_to: null,
    version: null,
    closing_balance: null,
    step_days_overdue: null,
    interval_days: null,
    sales_invoice_id: INVOICE_ID,
    reason: "PRICE QUERY ON LINE 2",
    outcome: null,
    opened_at: "2026-12-02T09:00:00Z",
    closed_at: null,
    promised_date: null,
    amount: null,
    note: null,
    action: null,
    actor: null,
  },
  {
    kind: "hold",
    occurred_at: "2026-12-03T09:00:00Z",
    id: "history-hold-1",
    title: null,
    status: null,
    period_from: null,
    period_to: null,
    version: null,
    closing_balance: null,
    step_days_overdue: null,
    interval_days: null,
    sales_invoice_id: null,
    reason: null,
    outcome: null,
    opened_at: null,
    closed_at: null,
    promised_date: null,
    amount: null,
    note: null,
    action: "CREDIT_HOLD_PLACED",
    actor: "MSBUK1",
  },
  {
    kind: "promise",
    occurred_at: "2026-12-04T09:00:00Z",
    id: "history-promise-1",
    title: null,
    status: "CANCELLED",
    period_from: null,
    period_to: null,
    version: null,
    closing_balance: null,
    step_days_overdue: null,
    interval_days: null,
    sales_invoice_id: null,
    reason: null,
    outcome: null,
    opened_at: null,
    closed_at: null,
    promised_date: "2026-12-10",
    amount: "40.00",
    note: "OLD PROMISE",
    action: null,
    actor: null,
  },
];

const INVOICE: MockRecord = {
  id: INVOICE_ID,
  document_type: "SALES_INVOICE",
  document_number: "SIN-20261201-001",
  invoice_type: "INVOICE",
  status: "ISSUED",
  status_label: "Issued",
  version: 1,
  currency_code: "GBP",
  sales_order_id: SO_ID,
  customer_id: CUSTOMER1_ID,
  warehouse_id: null,
  customer_code: "ACM-001",
  customer_name: "Acme Manufacturing",
  shipment_id: null,
  shipment_ids: [],
  original_invoice_id: null,
  ar_control_account_id: AR_ACCOUNT_ID,
  document_date: "2026-11-01",
  accounting_date: "2026-11-01",
  due_date: "2026-11-01",
  line_net_total: "100.00",
  line_vat_total: "20.00",
  charge_net_total: "0.00",
  charge_vat_total: "0.00",
  grand_total: "120.00",
  open_balance: "120.00",
  applied_amount: "0.00",
  unapplied_amount: "0.00",
  party_credit_id: null,
  journal_entry_id: JOURNAL_ID,
  reversal_journal_entry_id: null,
  voided_by: null,
  voided_at: null,
  void_reason: null,
  created_by: "MSBUK1",
  created_at: "2026-11-01T09:00:00Z",
  updated_at: "2026-11-01T09:00:00Z",
  lines: [
    {
      id: "inv-line-1",
      line_number: 1,
      sales_order_line_id: "so-line-1",
      shipment_line_id: null,
      product_id: "p-1",
      product_sku: "WIDGET-1",
      product_description: "Standard widget",
      is_stock_line: true,
      quantity: "1.0000",
      uom_code: "EA",
      unit_price: "100.0000",
      discount_percent: "0.0000",
      vat_rate_pct: "20.0000",
      net_amount: "100.00",
      vat_amount: "20.00",
      gross_amount: "120.00",
    },
  ],
  charges: [],
};

const ALLOWED_TOKENS = new Set([
  "customer_name",
  "closing_balance",
  "overdue_amount",
  "oldest_due_date",
  "statement_period",
]);

function unknownTokens(texts: string[]): string[] {
  const unknown = new Set<string>();
  for (const text of texts) {
    for (const match of text.matchAll(/\{\{(.*?)\}\}/gs)) {
      const token = (match[1] ?? "").trim();
      if (!ALLOWED_TOKENS.has(token)) unknown.add(token);
    }
  }
  return [...unknown].sort();
}

async function mockApi(page: Page, state: State) {
  await page.route("**/api/v1/**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/v1/, "") || "";
    const method = request.method();
    try {
      if (path.startsWith("/auth/session")) {
        return json(route, {
          status: "authenticated",
          user: wireUser(authUser(FULL_PERMISSIONS)),
        });
      }
      if (path.startsWith("/auth/preferences")) {
        return json(route, {
          status: "authenticated",
          user: wireUser(authUser(FULL_PERMISSIONS)),
        });
      }
      if (path.startsWith("/auth/sign-out"))
        return route.fulfill({ status: 204, body: "" });
      if (path === "/health") return json(route, { status: "ok" });

      const cc = "/creditcontrol";

      // Statement runs
      if (path === `${cc}/statement-runs` && method === "POST") {
        const body = bodyJson(route);
        state.runBodies.push(body);
        const newStatement = statementOut({
          id: STATEMENT_NEW_ID,
          statement_run_id: RUN_NEW_ID,
          version: 1,
          status: "PENDING",
          error_text: null,
          period_from: String(body.period_from ?? "2026-11-01"),
          period_to: String(body.period_to ?? "2026-11-30"),
        });
        state.statements = [...state.statements, newStatement];
        state.runs.set(RUN_NEW_ID, {
          polls: 0,
          run: {
            id: RUN_NEW_ID,
            run_id: RUN_NEW_ID,
            job_id: JOB_NEW_ID,
            period_from: String(body.period_from ?? "2026-11-01"),
            period_to: String(body.period_to ?? "2026-11-30"),
            selection_kind: String(
              (body.selection as MockRecord | undefined)?.kind ?? "ALL",
            ),
            customer_group_id:
              ((body.selection as MockRecord | undefined)
                ?.customer_group_id as string | null) ?? null,
            customer_ids:
              ((body.selection as MockRecord | undefined)
                ?.customer_ids as string[] | null) ?? [],
          },
        });
        return json(
          route,
          {
            run_id: RUN_NEW_ID,
            job_id: JOB_NEW_ID,
            statement_count: 1,
            period_from: String(body.period_from ?? "2026-11-01"),
            period_to: String(body.period_to ?? "2026-11-30"),
          },
          202,
        );
      }
      const runRetry = path.match(
        new RegExp(`^${cc}/statement-runs/([^/]+)/retry-failed$`),
      );
      if (runRetry && method === "POST") {
        state.retryCount += 1;
        const entry = state.runs.get(runRetry[1]);
        if (entry) entry.polls = 0;
        return json(
          route,
          { run_id: runRetry[1], job_id: JOB_NEW_ID, reset_count: 0 },
          202,
        );
      }
      const runDetail = path.match(
        new RegExp(`^${cc}/statement-runs/([^/]+)$`),
      );
      if (runDetail && method === "GET") {
        const entry = state.runs.get(runDetail[1]);
        if (!entry) {
          return json(route, errorBody("Statement run not found.", "not_found"), 404);
        }
        entry.polls += 1;
        const status =
          entry.polls >= 3 ? "SUCCEEDED" : entry.polls === 2 ? "RUNNING" : "QUEUED";
        if (status === "SUCCEEDED") {
          for (const s of state.statements) {
            if (s.statement_run_id === runDetail[1]) {
              s.status = "RENDERED";
              s.error_text = null;
            }
          }
        }
        const stmts = state.statements.filter(
          (s) => s.statement_run_id === runDetail[1],
        );
        return json(route, {
          ...entry.run,
          job_status: status,
          job_progress: status === "SUCCEEDED" ? 100 : entry.polls * 50,
          job_error: null,
          statements: stmts,
          counts: {
            total: stmts.length,
            rendered: stmts.filter((s) => s.status === "RENDERED").length,
            failed: stmts.filter((s) => s.status === "FAILED").length,
            pending: stmts.filter((s) => s.status === "PENDING").length,
          },
        });
      }

      // Statements
      if (path === `${cc}/statements` && method === "GET") {
        let rows = [...state.statements];
        const status = url.searchParams.get("status");
        const customerId = url.searchParams.get("customer_id");
        if (status) rows = rows.filter((r) => r.status === status);
        if (customerId) rows = rows.filter((r) => r.customer_id === customerId);
        return json(route, pageSlice(rows, url));
      }
      const stmtPdf = path.match(new RegExp(`^${cc}/statements/([^/]+)/pdf$`));
      if (stmtPdf && method === "GET") {
        return route.fulfill({
          status: 200,
          contentType: "application/pdf",
          headers: {
            "Content-Disposition": `attachment; filename="statement-${stmtPdf[1]}.pdf"`,
          },
          body: Buffer.from("%PDF-1.4 mock statement\n"),
        });
      }
      const stmtDetail = path.match(new RegExp(`^${cc}/statements/([^/]+)$`));
      if (stmtDetail && method === "GET") {
        const row = state.statements.find((s) => s.id === stmtDetail[1]);
        if (!row) return json(route, errorBody("Statement not found.", "not_found"), 404);
        return json(route, {
          ...row,
          lines: [
            {
              type: "INVOICE",
              date: "2026-11-01",
              reference: "SIN-20261201-001",
              due_date: "2026-11-01",
              debit: "120.00",
              credit: "0.00",
              running_balance: "170.00",
            },
            {
              type: "RECEIPT",
              date: "2026-11-15",
              reference: "RCP-001",
              due_date: null,
              debit: "0.00",
              credit: "50.00",
              running_balance: "120.00",
            },
          ],
          credit_held_footer: "25.00",
        });
      }

      // Reminders
      if (path === `${cc}/reminders/run-now` && method === "POST") {
        state.runNowCount += 1;
        if (state.runNowConflict) {
          return json(
            route,
            errorBody("A suggestion job is already in progress.", "conflict"),
            409,
          );
        }
        seedReminders(state);
        return json(route, { job_id: "job-suggest-1" }, 202);
      }
      if (path === `${cc}/reminders` && method === "GET") {
        let rows = [...state.reminders];
        const status = url.searchParams.get("status");
        const customerId = url.searchParams.get("customer_id");
        if (status) rows = rows.filter((r) => r.status === status);
        if (customerId) rows = rows.filter((r) => r.customer_id === customerId);
        return json(route, pageSlice(rows, url));
      }
      const remPdf = path.match(new RegExp(`^${cc}/reminders/([^/]+)/pdf$`));
      if (remPdf && method === "GET") {
        return route.fulfill({
          status: 200,
          contentType: "application/pdf",
          headers: {
            "Content-Disposition": `attachment; filename="reminder-${remPdf[1]}.pdf"`,
          },
          body: Buffer.from("%PDF-1.4 mock reminder\n"),
        });
      }
      const remRelease = path.match(new RegExp(`^${cc}/reminders/([^/]+)/release$`));
      if (remRelease && method === "POST") {
        state.releaseIds.push(remRelease[1]);
        if (remRelease[1] === REMINDER2_ID) {
          return json(
            route,
            errorBody("No covered invoice remains eligible."),
            422,
          );
        }
        const summary = state.reminders.find((r) => r.id === remRelease[1]);
        const detail = state.reminderDetails.get(remRelease[1]);
        if (!summary || !detail) {
          return json(route, errorBody("Reminder not found.", "not_found"), 404);
        }
        summary.status = "ISSUED";
        summary.issued_at = "2026-12-15T10:00:00Z";
        summary.issued_by = "MSBUK1";
        summary.sha256 = "def456";
        summary.byte_size = 999;
        detail.status = "ISSUED";
        detail.issued_at = "2026-12-15T10:00:00Z";
        detail.issued_by = "MSBUK1";
        const invoices = detail.invoices as MockRecord[];
        const excluded = invoices.find((r) => r.coverage_status === "EXCLUDED");
        if (excluded) {
          excluded.coverage_status = "DROPPED";
          excluded.exclusion_reason = "PAID";
        }
        return json(route, detail);
      }
      const remCancel = path.match(new RegExp(`^${cc}/reminders/([^/]+)/cancel$`));
      if (remCancel && method === "POST") {
        const body = bodyJson(route);
        state.cancelBodies.push(body);
        const summary = state.reminders.find((r) => r.id === remCancel[1]);
        const detail = state.reminderDetails.get(remCancel[1]);
        if (!summary || !detail) {
          return json(route, errorBody("Reminder not found.", "not_found"), 404);
        }
        summary.status = "CANCELLED";
        summary.cancel_reason = String(body.reason ?? "");
        detail.status = "CANCELLED";
        detail.cancel_reason = String(body.reason ?? "");
        return json(route, detail);
      }
      const remDetail = path.match(new RegExp(`^${cc}/reminders/([^/]+)$`));
      if (remDetail && method === "GET") {
        const detail = state.reminderDetails.get(remDetail[1]);
        if (!detail) return json(route, errorBody("Reminder not found.", "not_found"), 404);
        return json(route, detail);
      }

      // Reminder policies + steps (steps routes before policy detail)
      const stepMatch = path.match(
        new RegExp(`^${cc}/reminder-policies/steps/([^/]+)$`),
      );
      if (stepMatch && method === "PATCH") {
        const body = bodyJson(route);
        for (const policy of state.policies) {
          const step = (policy.steps as MockRecord[]).find(
            (s) => s.id === stepMatch[1],
          );
          if (step) {
            Object.assign(step, body);
            return json(route, step);
          }
        }
        return json(route, errorBody("Step not found.", "not_found"), 404);
      }
      if (stepMatch && method === "DELETE") {
        if (stepMatch[1] === STEP1_ID) {
          // Referenced step: deactivated instead of deleted (200).
          for (const policy of state.policies) {
            const step = (policy.steps as MockRecord[]).find(
              (s) => s.id === stepMatch[1],
            );
            if (step) {
              step.is_active = false;
              return json(route, step, 200);
            }
          }
        }
        for (const policy of state.policies) {
          policy.steps = (policy.steps as MockRecord[]).filter(
            (s) => s.id !== stepMatch[1],
          );
        }
        return route.fulfill({ status: 204, body: "" });
      }
      const stepCreate = path.match(
        new RegExp(`^${cc}/reminder-policies/([^/]+)/steps$`),
      );
      if (stepCreate && method === "POST") {
        const body = bodyJson(route);
        state.stepBodies.push(body);
        const policy = state.policies.find((p) => p.id === stepCreate[1]);
        if (!policy) return json(route, errorBody("Policy not found.", "not_found"), 404);
        const step = {
          id: STEP_NEW_ID,
          policy_id: stepCreate[1],
          template_id: String(body.template_id ?? ""),
          days_overdue: Number(body.days_overdue ?? 0),
          interval_days: Number(body.interval_days ?? 0),
          is_active: body.is_active !== false,
          created_at: "2026-12-15T10:00:00Z",
          updated_at: "2026-12-15T10:00:00Z",
        };
        (policy.steps as MockRecord[]).push(step);
        return json(route, step, 201);
      }
      if (path === `${cc}/reminder-policies` && method === "GET") {
        return json(route, pageSlice(state.policies, url));
      }
      if (path === `${cc}/reminder-policies` && method === "POST") {
        const body = bodyJson(route);
        const policy = {
          id: POLICY_NEW_ID,
          name: String(body.name ?? "New Policy"),
          is_active: false,
          version: 1,
          created_by: "MSBUK1",
          updated_by: "MSBUK1",
          created_at: "2026-12-15T10:00:00Z",
          updated_at: "2026-12-15T10:00:00Z",
          steps: [],
        };
        state.policies.push(policy);
        return json(route, policy, 201);
      }
      const policyActivate = path.match(
        new RegExp(`^${cc}/reminder-policies/([^/]+)/activate$`),
      );
      if (policyActivate && method === "POST") {
        let activated: MockRecord | null = null;
        for (const p of state.policies) {
          p.is_active = p.id === policyActivate[1];
          if (p.id === policyActivate[1]) activated = p;
        }
        return json(route, activated ?? {});
      }
      const policyDetail = path.match(
        new RegExp(`^${cc}/reminder-policies/([^/]+)$`),
      );
      if (policyDetail && method === "PATCH") {
        const body = bodyJson(route);
        const policy = state.policies.find((p) => p.id === policyDetail[1]);
        if (!policy) return json(route, errorBody("Policy not found.", "not_found"), 404);
        if (typeof body.name === "string") policy.name = body.name;
        return json(route, policy);
      }
      if (policyDetail && method === "GET") {
        const policy = state.policies.find((p) => p.id === policyDetail[1]);
        return json(route, policy ?? {});
      }

      // Message templates
      if (path === `${cc}/message-templates` && method === "GET") {
        return json(route, pageSlice(state.templates, url));
      }
      if (path === `${cc}/message-templates` && method === "POST") {
        const body = bodyJson(route);
        const unknown = unknownTokens([
          String(body.subject ?? ""),
          String(body.body ?? ""),
        ]);
        if (unknown.length > 0) {
          return json(
            route,
            errorBody(`Unknown merge token(s): ${unknown.join(", ")}.`),
            422,
          );
        }
        state.templateCreates.push(body);
        const tpl = {
          id: "00000000-0000-0000-0000-000000000803",
          code: String(body.code ?? ""),
          subject: String(body.subject ?? ""),
          body: String(body.body ?? ""),
          is_active: body.is_active !== false,
          version: 1,
          created_by: "MSBUK1",
          updated_by: "MSBUK1",
          created_at: "2026-12-15T10:00:00Z",
          updated_at: "2026-12-15T10:00:00Z",
        };
        state.templates.push(tpl);
        return json(route, tpl, 201);
      }
      const tplMatch = path.match(new RegExp(`^${cc}/message-templates/([^/]+)$`));
      if (tplMatch && method === "PATCH") {
        const body = bodyJson(route);
        const unknown = unknownTokens([
          String(body.subject ?? ""),
          String(body.body ?? ""),
        ]);
        if (unknown.length > 0) {
          return json(
            route,
            errorBody(`Unknown merge token(s): ${unknown.join(", ")}.`),
            422,
          );
        }
        const tpl = state.templates.find((t) => t.id === tplMatch[1]);
        if (!tpl) return json(route, errorBody("Template not found.", "not_found"), 404);
        if (typeof body.subject === "string") tpl.subject = body.subject;
        if (typeof body.body === "string") tpl.body = body.body;
        if (typeof body.is_active === "boolean") tpl.is_active = body.is_active;
        return json(route, tpl);
      }

      // Disputes (per sales invoice, under the creditcontrol prefix)
      const disputesList = path.match(
        new RegExp(`^${cc}/sales-invoices/([^/]+)/disputes$`),
      );
      if (disputesList && method === "GET") {
        return json(route, pageSlice(state.disputes, url));
      }
      if (disputesList && method === "POST") {
        const body = bodyJson(route);
        state.disputeBodies.push(body);
        const dispute = {
          id: DISPUTE_NEW_ID,
          sales_invoice_id: disputesList[1],
          status: "ACTIVE",
          reason: String(body.reason ?? ""),
          outcome: null,
          opened_by: "MSBUK1",
          opened_at: "2026-12-15T10:00:00Z",
          closed_by: null,
          closed_at: null,
          created_at: "2026-12-15T10:00:00Z",
          updated_at: "2026-12-15T10:00:00Z",
        };
        state.disputes.push(dispute);
        return json(route, dispute, 201);
      }
      const disputeClose = path.match(new RegExp(`^${cc}/disputes/([^/]+)/close$`));
      if (disputeClose && method === "POST") {
        const body = bodyJson(route);
        state.closeBodies.push(body);
        const dispute = state.disputes.find((d) => d.id === disputeClose[1]);
        if (!dispute) return json(route, errorBody("Dispute not found.", "not_found"), 404);
        dispute.status = "CLOSED";
        dispute.outcome = String(body.outcome ?? "");
        dispute.closed_by = "MSBUK1";
        dispute.closed_at = "2026-12-15T11:00:00Z";
        return json(route, dispute);
      }

      // Promises + account history (under creditcontrol/customers)
      const promisesPath = path.match(
        new RegExp(`^${cc}/customers/([^/]+)/promises$`),
      );
      if (promisesPath && method === "GET") {
        return json(route, pageSlice(state.promises, url));
      }
      if (promisesPath && method === "POST") {
        const body = bodyJson(route);
        state.promiseBodies.push(body);
        const promise = {
          id: PROMISE_NEW_ID,
          customer_id: promisesPath[1],
          promised_date: String(body.promised_date ?? ""),
          amount: String(body.amount ?? "0.00"),
          note: (body.note as string | null) ?? null,
          status: "ACTIVE",
          fulfilled_at: null,
          fulfilled_by: null,
          broken_at: null,
          broken_by: null,
          broken_reason: null,
          cancelled_at: null,
          cancelled_by: null,
          cancel_reason: null,
          is_overdue: false,
          created_by: "MSBUK1",
          updated_by: "MSBUK1",
          created_at: "2026-12-15T10:00:00Z",
          updated_at: "2026-12-15T10:00:00Z",
        };
        state.promises.push(promise);
        return json(route, promise, 201);
      }
      const promiseAction = path.match(
        new RegExp(`^${cc}/promises/([^/]+)/(cancel|break)$`),
      );
      if (promiseAction && method === "POST") {
        const promise = state.promises.find((p) => p.id === promiseAction[1]);
        if (!promise) return json(route, errorBody("Promise not found.", "not_found"), 404);
        promise.status = promiseAction[2] === "cancel" ? "CANCELLED" : "BROKEN";
        return json(route, promise);
      }
      const historyPath = path.match(
        new RegExp(`^${cc}/customers/([^/]+)/account-history$`),
      );
      if (historyPath && method === "GET") {
        const types = url.searchParams.get("types");
        let rows = [...HISTORY];
        if (types) {
          const kinds = types.split(",");
          rows = rows.filter((r) => kinds.includes(String(r.kind)));
        }
        return json(route, pageSlice(rows, url));
      }

      // Partners / master data
      if (path === "/customers" && method === "GET") {
        return json(route, pageSlice(CUSTOMERS, url));
      }
      if (path === `/customers/${CUSTOMER1_ID}/bank-details` && method === "GET") {
        return json(route, {
          customer_id: CUSTOMER1_ID,
          account_name: null,
          account_number: null,
          sort_code: null,
          iban: null,
          swift_bic: null,
        });
      }
      const customerDetail = path.match(/^\/customers\/([^/]+)$/);
      if (customerDetail && method === "GET") {
        const found =
          CUSTOMERS.find((c) => c.id === customerDetail[1]) ?? CUSTOMERS[0];
        return json(route, found, 200, '"1"');
      }
      if (path === "/customer-groups" && method === "GET") {
        return json(
          route,
          pageSlice(
            [
              {
                id: GROUP_ID,
                code: "TRADE",
                name: "Trade Customers",
                is_active: true,
                default_price_list_id: null,
                created_at: "2026-01-01T00:00:00Z",
                updated_at: "2026-01-01T00:00:00Z",
              },
            ],
            url,
          ),
        );
      }
      if (path === "/payment-terms" && method === "GET") {
        return json(
          route,
          pageSlice(
            [
              {
                id: TERM_ID,
                code: "NET30",
                name: "Net 30",
                days: 30,
                valid_from: null,
                valid_to: null,
                is_active: true,
                created_at: "2026-01-01T00:00:00Z",
                updated_at: "2026-01-01T00:00:00Z",
              },
            ],
            url,
          ),
        );
      }
      if (path === "/bank-accounts" && method === "GET") {
        return json(route, pageSlice([], url));
      }

      // Sales invoice detail support
      const writeOffs = path.match(/^\/sales-invoices\/([^/]+)\/write-offs$/);
      if (writeOffs && method === "GET") return json(route, []);
      if (path === "/sales-invoices" && method === "GET") {
        return json(route, pageSlice([], url));
      }
      const invoiceDetail = path.match(/^\/sales-invoices\/([^/]+)$/);
      if (invoiceDetail && method === "GET") {
        return json(route, INVOICE, 200, '"1"');
      }
      const soDetail = path.match(/^\/sales-orders\/([^/]+)$/);
      if (soDetail && method === "GET") {
        return json(route, { id: SO_ID, document_number: "SO-20261201-001", lines: [] }, 200, '"1"');
      }
      if (path === "/accounts" && method === "GET") {
        return json(
          route,
          pageSlice(
            [
              {
                id: AR_ACCOUNT_ID,
                code: "1200",
                name: "Accounts Receivable",
                account_type: "ASSET",
                parent_id: null,
                is_header: false,
                is_control: true,
                is_system: true,
                is_active: true,
                description: null,
              },
            ],
            url,
          ),
        );
      }
      const journalDetail = path.match(/^\/journals\/([^/]+)$/);
      if (journalDetail && method === "GET") {
        return json(route, {
          id: JOURNAL_ID,
          journal_number: "JE-2026-001",
          document_date: "2026-11-01",
          accounting_date: "2026-11-01",
          description: null,
          status: "POSTED",
          is_closing: false,
          closing_fiscal_year_id: null,
          reverses_id: null,
          reversed_by_id: null,
          total_debit: "120.00",
          total_credit: "120.00",
          source_type: null,
          source_id: null,
          created_at: "2026-11-01T09:00:00Z",
          lines: [],
        });
      }

      if (method === "GET") return json(route, emptyPage(url));
      return json(route, {});
    } catch {
      return json(route, emptyPage(url));
    }
  });
}

async function setup(page: Page, opts?: { runNowConflict?: boolean }) {
  const state = newState(opts);
  await mockApi(page, state);
  return state;
}

test("statements list renders the stored statement row", async ({ page }) => {
  await setup(page);
  await page.goto("/sales/statements");
  await expect(
    page.getByRole("heading", { name: "STATEMENTS", exact: true, level: 1 }),
  ).toBeVisible();
  await expect(page.getByText("Acme Manufacturing")).toBeVisible();
  await expect(page.getByText("V2")).toBeVisible();
  await expect(page.getByText("£120.00")).toBeVisible();
  await expect(page.locator(".status-pill", { hasText: "Rendered" }).first()).toBeVisible();
});

test("statement run with LIST selection posts the payload and polls to SUCCEEDED", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto("/sales/statements");
  await page.getByTestId("statement-run-open").click();
  await page.getByTestId("statement-run-from").fill("2026-11-01");
  await page.getByTestId("statement-run-to").fill("2026-11-30");
  await page.getByTestId("statement-run-kind-LIST").click();
  await page.getByTestId("statement-run-add-customer").click();
  await page.locator(".picker-table tr", { hasText: "ACM-001" }).first().click();
  await expect(page.getByTestId("statement-run-customers")).toContainText(
    "ACM-001",
  );
  await page.getByTestId("statement-run-submit").click();
  await expect(page.getByTestId("statement-run-banner")).toContainText(
    "Succeeded",
    { timeout: 15000 },
  );
  await expect(page.getByTestId("statement-run-banner")).toContainText(
    "RENDERED 1",
  );
  expect(state.runBodies).toHaveLength(1);
  expect(state.runBodies[0]).toMatchObject({
    period_from: "2026-11-01",
    period_to: "2026-11-30",
    selection: { kind: "LIST", customer_ids: [CUSTOMER1_ID] },
  });
});

test("statement detail shows balances, ageing, credit held and downloads the PDF", async ({
  page,
}) => {
  await setup(page);
  await page.goto(`/sales/statements/${STATEMENT1_ID}`);
  await expect(page.getByTestId("statement-opening-balance")).toContainText("£50.00");
  await expect(page.getByTestId("statement-closing-balance")).toContainText("£120.00");
  await expect(page.getByTestId("statement-ageing")).toContainText("OVER 120 DAYS");
  await expect(page.getByTestId("statement-ageing")).toContainText("£5.00");
  await expect(page.getByTestId("statement-credit-held")).toContainText(
    "CREDIT HELD",
  );
  await expect(page.getByText("SIN-20261201-001")).toBeVisible();
  const downloadPromise = page.waitForEvent("download");
  await page.getByTestId("statement-download").click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe(`statement-${STATEMENT1_ID}.pdf`);
});

test("run suggestions now (202) seeds a suggestion row", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/sales/credit-control");
  await expect(page.getByTestId("reminders-run-now")).toBeVisible();
  await page.getByTestId("reminders-run-now").click();
  await expect(page.getByText("Acme Manufacturing")).toBeVisible();
  await expect(page.locator(".status-pill", { hasText: "Suggested" }).first()).toBeVisible();
  expect(state.runNowCount).toBe(1);
});

test("run suggestions now conflict (409) shows a plain busy message", async ({
  page,
}) => {
  await setup(page, { runNowConflict: true });
  await page.goto("/sales/credit-control");
  await page.getByTestId("reminders-run-now").click();
  await expect(page.getByTestId("reminders-run-message")).toContainText(
    "A SUGGESTION RUN IS ALREADY QUEUED.",
  );
});

test("releasing a suggestion issues it and allows the letter download", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto("/sales/credit-control");
  await page.getByTestId("reminders-run-now").click();
  await expect(page.getByTestId(`reminder-detail-${REMINDER1_ID}`)).toBeVisible();
  await page.getByTestId(`reminder-detail-${REMINDER1_ID}`).click();
  await expect(page.getByText("SIN-20261201-001")).toBeVisible();
  await expect(page.getByText(/EXCLUDED · PAID/)).toBeVisible();
  await page.getByTestId("reminder-dialog-release").click();
  await page.getByRole("button", { name: "[ RELEASE ]" }).last().click();
  await expect(page.getByTestId("reminder-dialog-download")).toBeVisible({
    timeout: 10000,
  });
  await expect(page.locator(".status-pill", { hasText: "Issued" }).first()).toBeVisible();
  expect(state.releaseIds).toEqual([REMINDER1_ID]);
  const downloadPromise = page.waitForEvent("download");
  await page.getByTestId("reminder-dialog-download").click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe(`reminder-${REMINDER1_ID}.pdf`);
});

test("release with no eligible invoices left (422) is shown plainly", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto("/sales/credit-control");
  await page.getByTestId("reminders-run-now").click();
  await expect(page.getByTestId(`reminder-release-${REMINDER2_ID}`)).toBeVisible();
  await page.getByTestId(`reminder-release-${REMINDER2_ID}`).click();
  await page.getByRole("button", { name: "[ RELEASE ]" }).last().click();
  await expect(page.getByText("No covered invoice remains eligible.")).toBeVisible();
  expect(state.releaseIds).toEqual([REMINDER2_ID]);
});

test("cancelling a suggestion requires a reason, then cancels", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/sales/credit-control");
  await page.getByTestId("reminders-run-now").click();
  await page.getByTestId(`reminder-detail-${REMINDER1_ID}`).click();
  await page.getByTestId("reminder-dialog-cancel").click();
  const confirm = page.getByRole("button", { name: "[ CANCEL REMINDER ]" });
  await expect(confirm).toBeDisabled();
  await expect(page.getByText("A reason is required.")).toBeVisible();
  await page
    .getByPlaceholder("E.G. DUPLICATE OF ANOTHER RUN")
    .fill("CUSTOMER CALLED, WILL PAY FRIDAY");
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(page.getByText(/CUSTOMER CALLED, WILL PAY FRIDAY/)).toBeVisible({
    timeout: 10000,
  });
  expect(state.cancelBodies[0]).toMatchObject({
    reason: "CUSTOMER CALLED, WILL PAY FRIDAY",
  });
});

test("activating a policy deactivates the others", async ({ page }) => {
  await setup(page);
  await page.goto("/sales/credit-control/policies");
  await expect(
    page.getByTestId(`policy-select-${POLICY1_ID}`),
  ).toBeVisible();
  await page.getByTestId(`policy-activate-${POLICY1_ID}`).click();
  await page.getByRole("button", { name: "Activate" }).last().click();
  await expect(page.getByText("Active").first()).toBeVisible({
    timeout: 10000,
  });
  const row = page.locator("tr", { hasText: "Standard Chase" });
  await expect(row).toContainText("Active");
});

test("deleting a referenced step deactivates it instead of deleting", async ({
  page,
}) => {
  await setup(page);
  await page.goto("/sales/credit-control/policies");
  await page.getByTestId(`step-delete-${STEP1_ID}`).click();
  await page.getByRole("button", { name: "[ DELETE ]" }).last().click();
  await expect(
    page.getByText(/DEACTIVATED INSTEAD OF DELETED/),
  ).toBeVisible({ timeout: 10000 });
});

test("template dialog surfaces the unknown-token error from the server", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto("/sales/credit-control/policies");
  await page.getByTestId("template-new-open").click();
  await page.getByTestId("template-code").fill("BAD_TPL");
  await page.getByTestId("template-subject").fill("Hello");
  await page.getByTestId("template-body").fill("Dear {{unknown_token}}, pay up.");
  await page.getByTestId("template-submit").click();
  await expect(page.getByTestId("template-error")).toContainText(
    "Unknown merge token(s): unknown_token.",
  );
  expect(state.templateCreates).toHaveLength(0);
});

test("customer form shows account history and records a new promise", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/master-data/customers/${CUSTOMER1_ID}`);
  await expect(
    page.getByRole("heading", { name: "ACCOUNT HISTORY" }),
  ).toBeVisible({ timeout: 15000 });
  await expect(page.locator(".status-pill", { hasText: "Statement" }).first()).toBeVisible();
  await expect(page.getByText(/PRICE QUERY ON LINE 2/i)).toBeVisible();
  await expect(page.getByTestId("customer-no-active-promise")).toBeVisible();
  await page.getByTestId("customer-promise-new-open").click();
  await page.getByTestId("promise-date").fill("2026-12-31");
  await page.getByTestId("promise-amount").fill("75.00");
  await page.getByTestId("promise-note").fill("WILL PAY FRIDAY");
  await page.getByTestId("customer-promise-submit").click();
  await expect(page.getByTestId("customer-active-promise")).toContainText(
    "£75.00",
    { timeout: 10000 },
  );
  expect(state.promiseBodies[0]).toMatchObject({
    promised_date: "2026-12-31",
    amount: "75.00",
    note: "WILL PAY FRIDAY",
  });
});

test("invoice detail dispute opens, shows active, then closes with an outcome", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/sales/sales-invoices/${INVOICE_ID}`);
  await expect(page.getByTestId("invoice-no-dispute")).toBeVisible({
    timeout: 15000,
  });
  await page.getByTestId("invoice-dispute-open").click();
  await page
    .getByPlaceholder("E.G. DUPLICATE OF ANOTHER RUN")
    .fill("PRICE QUERY ON LINE 2");
  await page.getByRole("button", { name: "[ MARK DISPUTED ]" }).last().click();
  await expect(page.getByTestId("invoice-active-dispute")).toContainText(
    "PRICE QUERY ON LINE 2",
    { timeout: 10000 },
  );
  await expect(page.getByTestId("invoice-active-dispute")).toContainText(
    "MSBUK1",
  );
  expect(state.disputeBodies[0]).toMatchObject({
    reason: "PRICE QUERY ON LINE 2",
  });
  await page.getByTestId("invoice-dispute-close-open").click();
  await page
    .getByPlaceholder("E.G. DUPLICATE OF ANOTHER RUN")
    .fill("CUSTOMER ACCEPTED PRICE");
  await page.getByRole("button", { name: "[ CLOSE DISPUTE ]" }).last().click();
  await expect(page.getByTestId("invoice-no-dispute")).toBeVisible({
    timeout: 10000,
  });
  await expect(page.getByTestId("invoice-closed-disputes")).toContainText(
    "CUSTOMER ACCEPTED PRICE",
  );
  expect(state.closeBodies[0]).toMatchObject({
    outcome: "CUSTOMER ACCEPTED PRICE",
  });
});
