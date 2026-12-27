import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const BANK_ID = "00000000-0000-0000-0000-000000000101";
const BANK2_ID = "00000000-0000-0000-0000-000000000102";
const BANK_NEW_ID = "00000000-0000-0000-0000-000000000199";
const GL_CASH_ID = "00000000-0000-0000-0000-000000001002";
const GL_CASH2_ID = "00000000-0000-0000-0000-000000001003";
const GL_AR_ID = "00000000-0000-0000-0000-000000001004";
const GL_REVENUE_ID = "00000000-0000-0000-0000-000000001005";
const GL_INT_REC_ID = "00000000-0000-0000-0000-000000001006";
const GL_EXPENSE_ID = "00000000-0000-0000-0000-000000001007";
const GL_BANK_CHARGES_ID = "00000000-0000-0000-0000-000000001008";
const GL_AP_ID = "00000000-0000-0000-0000-000000001009";
const GL_CASH3_ID = "00000000-0000-0000-0000-000000001010";
const TXN1_ID = "00000000-0000-0000-0000-000000000201";
const TXN2_ID = "00000000-0000-0000-0000-000000000202";
const TXN3_ID = "00000000-0000-0000-0000-000000000203";
const SESSION_ID = "00000000-0000-0000-0000-000000000301";
const JOURNAL1_ID = "00000000-0000-0000-0000-000000000401";
const JOURNAL_CHARGE_ID = "00000000-0000-0000-0000-000000000499";
const JL1_ID = "00000000-0000-0000-0000-000000000501";
const JL2_ID = "00000000-0000-0000-0000-000000000502";
const JL3_ID = "00000000-0000-0000-0000-000000000503";
const SUPPLIER_ID = "00000000-0000-0000-0000-000000000601";
const CUSTOMER_ID = "00000000-0000-0000-0000-000000000602";
const METHOD_ID = "00000000-0000-0000-0000-000000000701";
const PAYMENT_NEW_ID = "00000000-0000-0000-0000-000000000801";

const FULL_PERMISSIONS = [
  "dashboard:view",
  "accounting:bank:view",
  "accounting:bank:edit",
  "accounting:bank:reveal",
  "accounting:reconciliation:view",
  "accounting:reconciliation:run",
  "accounting:reconciliation:finalise",
  "accounting:account:view",
  "accounting:account:edit",
  "partners:supplier:view",
  "partners:supplier:edit",
  "partners:customer:view",
  "partners:customer:edit",
  "purchasing:payment:view",
  "purchasing:payment:create",
  "purchasing:payment:reverse",
  "finance:receipt:post",
  "finance:receipt:view",
  "sales:invoice:view",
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

function money(value: number): string {
  return value.toFixed(2);
}

// ---------------------------------------------------------------------------
// Mock state + rows
// ---------------------------------------------------------------------------

interface BankRecord {
  id: string;
  name: string;
  gl_account_id: string;
  gl_account_code: string;
  gl_account_name: string;
  plain_number: string | null;
  plain_sort: string | null;
  currency_code: string;
  opening_balance: string;
  opening_balance_date: string | null;
  is_active: boolean;
  version: number;
}

interface MatchRecord {
  match_type: string;
  journal_line_id: string | null;
  journal_entry_id: string | null;
  journal_number: string | null;
  reason: string | null;
  session_id: string;
}

interface State {
  banks: BankRecord[];
  matches: Record<string, MatchRecord>;
  session: MockRecord | null;
  bankCreates: MockRecord[];
  bankUpdates: MockRecord[];
  revealIds: string[];
  importKeys: Array<string | undefined>;
  reconCreates: MockRecord[];
  matchBodies: MockRecord[];
  matchKeys: Array<string | undefined>;
  chargeBodies: MockRecord[];
  excludeBodies: MockRecord[];
  finaliseIfMatch: Array<string | undefined>;
  paymentBodies: MockRecord[];
  lastPayment: MockRecord | null;
}

const ACCOUNTS: MockRecord[] = [
  { id: GL_CASH_ID, code: "1100", name: "Cash at Bank", account_type: "ASSET", parent_id: null, is_header: false, is_control: false, is_system: false, is_active: true, description: null },
  { id: GL_CASH2_ID, code: "1110", name: "Second Bank GL", account_type: "ASSET", parent_id: null, is_header: false, is_control: false, is_system: false, is_active: true, description: null },
  { id: GL_CASH3_ID, code: "1120", name: "Savings Bank GL", account_type: "ASSET", parent_id: null, is_header: false, is_control: false, is_system: false, is_active: true, description: null },
  { id: GL_AR_ID, code: "1200", name: "Accounts Receivable", account_type: "ASSET", parent_id: null, is_header: false, is_control: true, is_system: true, is_active: true, description: null },
  { id: GL_AP_ID, code: "2100", name: "Accounts Payable", account_type: "LIABILITY", parent_id: null, is_header: false, is_control: true, is_system: true, is_active: true, description: null },
  { id: GL_REVENUE_ID, code: "4100", name: "Sales Revenue", account_type: "REVENUE", parent_id: null, is_header: false, is_control: false, is_system: true, is_active: true, description: null },
  { id: GL_INT_REC_ID, code: "4900", name: "Interest Received", account_type: "REVENUE", parent_id: null, is_header: false, is_control: false, is_system: false, is_active: true, description: null },
  { id: GL_EXPENSE_ID, code: "5100", name: "Cost of Sales", account_type: "EXPENSE", parent_id: null, is_header: false, is_control: false, is_system: true, is_active: true, description: null },
  { id: GL_BANK_CHARGES_ID, code: "5200", name: "Bank Charges", account_type: "EXPENSE", parent_id: null, is_header: false, is_control: false, is_system: false, is_active: true, description: null },
];

const TXNS: MockRecord[] = [
  { id: TXN1_ID, bank_account_id: BANK_ID, transaction_date: "2026-12-01", amount: "-120.00", reference: "PAY-001", external_id: null, statement_balance: "880.00", description: "Supplier payment", import_file_name: "stmt.csv", imported_by: "MSBUK1", imported_at: "2026-12-13T10:00:00Z", created_at: "2026-12-13T10:00:00Z", updated_at: "2026-12-13T10:00:00Z" },
  { id: TXN2_ID, bank_account_id: BANK_ID, transaction_date: "2026-12-02", amount: "-12.50", reference: "BANK-FEE", external_id: null, statement_balance: "867.50", description: "Bank charge", import_file_name: "stmt.csv", imported_by: "MSBUK1", imported_at: "2026-12-13T10:00:00Z", created_at: "2026-12-13T10:00:00Z", updated_at: "2026-12-13T10:00:00Z" },
  { id: TXN3_ID, bank_account_id: BANK_ID, transaction_date: "2026-12-03", amount: "50.00", reference: "DUPLICATE", external_id: null, statement_balance: "917.50", description: "Duplicate line", import_file_name: "stmt.csv", imported_by: "MSBUK1", imported_at: "2026-12-13T10:00:00Z", created_at: "2026-12-13T10:00:00Z", updated_at: "2026-12-13T10:00:00Z" },
];

function candidate(opts: {
  lineId: string;
  journalId: string;
  journalNumber: string;
  date: string;
  signed: string;
  diff: string;
  days: number;
  description: string;
}): MockRecord {
  return {
    journal_line_id: opts.lineId,
    journal_id: opts.journalId,
    journal_number: opts.journalNumber,
    accounting_date: opts.date,
    document_date: opts.date,
    debit: opts.signed.startsWith("-") ? "0.00" : opts.signed,
    credit: opts.signed.startsWith("-") ? opts.signed.slice(1) : "0.00",
    signed_amount: opts.signed,
    description: opts.description,
    source_type: "PAYMENT",
    source_id: null,
    amount_diff: opts.diff,
    date_diff_days: opts.days,
  };
}

const EXACT_CANDIDATE = candidate({
  lineId: JL1_ID, journalId: JOURNAL1_ID, journalNumber: "JE-2026-001",
  date: "2026-12-01", signed: "-120.00", diff: "0.00", days: 0,
  description: "Supplier payment",
});
const FUZZY_CANDIDATE = candidate({
  lineId: JL2_ID, journalId: JOURNAL1_ID, journalNumber: "JE-2026-001",
  date: "2026-12-03", signed: "-119.99", diff: "0.01", days: 2,
  description: "Supplier payment (estimated)",
});
const EXTRA_CANDIDATE = candidate({
  lineId: JL3_ID, journalId: JOURNAL_CHARGE_ID, journalNumber: "JE-2026-003",
  date: "2026-11-30", signed: "75.00", diff: "45.00", days: 3,
  description: "Other journal",
});

const SUPPLIER: MockRecord = {
  id: SUPPLIER_ID, code: "NW-001", name: "Northwind Components", is_active: true,
  default_bank_account_id: BANK_ID, payment_term_id: null,
  vat_registration_number: null, tax_status: null, vat_code_id: null,
  currency: "GBP", email: null, phone: null, lead_time_days: null,
  has_bank_details: false, account_number_masked: null,
  address_line1: null, address_line2: null, city: null, county: null,
  postcode: null, country_code: null,
  created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
};

const CUSTOMER: MockRecord = {
  id: CUSTOMER_ID, code: "ACME-001", name: "Acme Retail", is_active: true,
  default_bank_account_id: BANK_ID, payment_term_id: null, credit_limit: "1000.00",
  vat_registration_number: null, tax_status: null, vat_code_id: null,
  customer_group_id: null, credit_hold: false, credit_warn_only: false,
  currency: "GBP", email: null, phone: null,
  has_bank_details: false, account_number_masked: null,
  address_line1: null, address_line2: null, city: null, county: null,
  postcode: null, country_code: null,
  created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
};

function mask(value: string | null): string | null {
  if (!value) return null;
  return `••••${value.slice(-4)}`;
}

function bankOut(bank: BankRecord, full: boolean): MockRecord {
  return {
    id: bank.id,
    name: bank.name,
    gl_account_id: bank.gl_account_id,
    gl_account_code: bank.gl_account_code,
    gl_account_name: bank.gl_account_name,
    account_number: full ? bank.plain_number : mask(bank.plain_number),
    sort_code: full ? bank.plain_sort : mask(bank.plain_sort),
    currency_code: bank.currency_code,
    opening_balance: bank.opening_balance,
    opening_balance_date: bank.opening_balance_date,
    is_active: bank.is_active,
    has_full_details: full,
    version: bank.version,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

function newState(): State {
  return {
    banks: [
      {
        id: BANK_ID, name: "Main Bank Account", gl_account_id: GL_CASH_ID,
        gl_account_code: "1100", gl_account_name: "Cash at Bank",
        plain_number: "12345678", plain_sort: "12-34-56", currency_code: "GBP",
        opening_balance: "1000.00", opening_balance_date: "2026-12-01",
        is_active: true, version: 1,
      },
      {
        id: BANK2_ID, name: "Reserve Bank Account", gl_account_id: GL_CASH2_ID,
        gl_account_code: "1110", gl_account_name: "Second Bank GL",
        plain_number: "87654321", plain_sort: "98-76-54", currency_code: "GBP",
        opening_balance: "0.00", opening_balance_date: null,
        is_active: true, version: 1,
      },
    ],
    matches: {},
    session: null,
    bankCreates: [],
    bankUpdates: [],
    revealIds: [],
    importKeys: [],
    reconCreates: [],
    matchBodies: [],
    matchKeys: [],
    chargeBodies: [],
    excludeBodies: [],
    finaliseIfMatch: [],
    paymentBodies: [],
    lastPayment: null,
  };
}

function lineState(state: State, txnId: string): string {
  const match = state.matches[txnId];
  if (!match) return "UNMATCHED";
  if (match.match_type === "EXCLUDED") return "EXCLUDED";
  if (match.match_type === "CHARGE") return "CHARGE";
  return "MATCHED";
}

function txnOut(state: State, txn: MockRecord): MockRecord {
  const match = state.matches[String(txn.id)] ?? null;
  const normalised = {
    ...txn,
    state: lineState(state, String(txn.id)),
    matched_finalised: Boolean(
      match && state.session && state.session.status === "FINALISED",
    ),
    matched_session_id: match ? match.session_id : null,
    match_id: match ? `match-${String(txn.id)}` : null,
    match_type: match ? match.match_type : null,
    journal_line_id: match?.journal_line_id ?? null,
    journal_entry_id: match?.journal_entry_id ?? null,
    journal_number: match?.journal_number ?? null,
    amount_diff: match ? "0.00" : null,
    date_diff: match ? 0 : null,
    reason: match?.reason ?? null,
  };
  return normalised;
}

function sessionOut(state: State): MockRecord {
  const session = state.session as MockRecord;
  const matchedSum = TXNS.filter(
    (txn) => ["MATCHED", "CHARGE"].includes(lineState(state, String(txn.id))),
  ).reduce((sum, txn) => sum + Number(txn.amount), 0);
  const closing = 1000 + matchedSum;
  const statement = 917.5;
  return {
    id: SESSION_ID,
    bank_account_id: BANK_ID,
    as_at_date: session.as_at_date ?? "2026-12-31",
    status: session.status ?? "OPEN",
    version: session.version ?? 1,
    opening_balance: "1000.00",
    closing_balance: null,
    statement_closing_balance: money(statement),
    difference: null,
    closing_current: money(closing),
    difference_current: money(statement - closing),
    finalised_at: session.status === "FINALISED" ? "2026-12-13T12:00:00Z" : null,
    finalised_by: session.status === "FINALISED" ? "MSBUK1" : null,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-12-13T10:00:00Z",
    updated_at: "2026-12-13T10:00:00Z",
  };
}

function bumpSession(state: State) {
  if (!state.session) return;
  state.session.version = Number(state.session.version ?? 1) + 1;
}

async function mockApi(page: Page, state: State, permissions: string[]) {
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/v1/, "") || "";
    const method = request.method();
    try {
      // Auth / shell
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
      if (path.startsWith("/auth/sign-out")) return route.fulfill({ status: 204, body: "" });
      if (path === "/health") return json(route, { status: "ok" });

      // Bank accounts
      if (path === "/bank-accounts" && method === "GET") {
        let rows = state.banks;
        const search = url.searchParams.get("search")?.toLowerCase();
        const active = url.searchParams.get("is_active");
        if (search) rows = rows.filter((b) => b.name.toLowerCase().includes(search));
        if (active !== null) rows = rows.filter((b) => String(b.is_active) === active);
        return json(route, pageSlice(rows.map((b) => bankOut(b, false)), url));
      }
      if (path === "/bank-accounts" && method === "POST") {
        const body = bodyJson(route);
        state.bankCreates.push(body);
        const gl = ACCOUNTS.find((a) => a.id === body.gl_account_id);
        const bank: BankRecord = {
          id: BANK_NEW_ID,
          name: String(body.name ?? "New Bank"),
          gl_account_id: String(body.gl_account_id),
          gl_account_code: String(gl?.code ?? ""),
          gl_account_name: String(gl?.name ?? ""),
          plain_number: (body.account_number as string | null) ?? null,
          plain_sort: (body.sort_code as string | null) ?? null,
          currency_code: String(body.currency_code ?? "GBP"),
          opening_balance: String(body.opening_balance ?? "0.00"),
          opening_balance_date: (body.opening_balance_date as string | null) ?? null,
          is_active: body.is_active !== false,
          version: 1,
        };
        state.banks = [...state.banks, bank];
        return json(route, bankOut(bank, false), 201, '"1"');
      }
      const bankMatch = path.match(/^\/bank-accounts\/([^/]+)(\/reveal)?$/);
      if (bankMatch) {
        const bank = state.banks.find((b) => b.id === bankMatch[1]);
        if (!bank) return json(route, { error: { code: "not_found", message: "Bank account not found.", details: null, request_id: "t" } }, 404);
        if (bankMatch[2] === "/reveal" && method === "POST") {
          state.revealIds.push(bank.id);
          return json(route, bankOut(bank, true), 200, `"${bank.version}"`);
        }
        if (method === "GET") return json(route, bankOut(bank, false), 200, `"${bank.version}"`);
        if (method === "PATCH") {
          const body = bodyJson(route);
          state.bankUpdates.push(body);
          if (typeof body.name === "string") bank.name = body.name;
          if (typeof body.opening_balance === "string") bank.opening_balance = body.opening_balance;
          if ("account_number" in body) bank.plain_number = body.account_number as string | null;
          if ("sort_code" in body) bank.plain_sort = body.sort_code as string | null;
          bank.version += 1;
          return json(route, bankOut(bank, false), 200, `"${bank.version}"`);
        }
      }

      // Statement import (multipart: capture key, return canned banner)
      if (path === "/bank-statements/import" && method === "POST") {
        state.importKeys.push(request.headers()["idempotency-key"]);
        return json(route, {
          imported: 3,
          duplicates: 1,
          rejected: 1,
          errors: [{ row: 5, column: "amount", message: "AMOUNT IS REQUIRED", value: "" }],
        });
      }

      // Accounts (ledger)
      if (path === "/accounts" && method === "GET") {
        return json(route, pageSlice(ACCOUNTS, url));
      }
      const accountMatch = path.match(/^\/accounts\/([^/]+)$/);
      if (accountMatch && method === "GET") {
        const row = ACCOUNTS.find((a) => a.id === accountMatch[1]);
        return json(route, row ?? {}, 200, '"1"');
      }

      // Reconciliations
      if (path === "/reconciliations" && method === "POST") {
        const body = bodyJson(route);
        state.reconCreates.push(body);
        state.session = { as_at_date: body.as_at_date ?? "2026-12-31", status: "OPEN", version: 1 };
        return json(route, sessionOut(state), 201, '"1"');
      }
      if (path === "/reconciliations" && method === "GET") {
        const rows = state.session ? [sessionOut(state)] : [];
        return json(route, pageSlice(rows, url));
      }
      const reconMatch = path.match(/^\/reconciliations\/([^/]+)(?:\/(.+))?$/);
      if (reconMatch) {
        const action = reconMatch[2] ?? "";
        if (method === "GET" && action === "") {
          const version = state.session ? Number(state.session.version ?? 1) : 1;
          return json(route, { ...sessionOut(state), lines: TXNS.map((t) => txnOut(state, t)) }, 200, `"${version}"`);
        }
        if (method === "GET" && action === "suggestions") {
          const txnId = url.searchParams.get("bank_transaction_id");
          return json(route, {
            exact: txnId === TXN1_ID ? [EXACT_CANDIDATE] : [],
            fuzzy: txnId === TXN1_ID ? [FUZZY_CANDIDATE] : [],
          });
        }
        if (method === "GET" && action === "candidates") {
          return json(route, pageSlice([EXACT_CANDIDATE, FUZZY_CANDIDATE, EXTRA_CANDIDATE], url));
        }
        if (method === "POST" && action === "match") {
          const body = bodyJson(route);
          state.matchBodies.push(body);
          state.matchKeys.push(request.headers()["idempotency-key"]);
          state.matches[String(body.bank_transaction_id)] = {
            match_type: "EXACT",
            journal_line_id: String(body.journal_line_id),
            journal_entry_id: JOURNAL1_ID,
            journal_number: "JE-2026-001",
            reason: null,
            session_id: SESSION_ID,
          };
          bumpSession(state);
          return json(route, {
            id: "match-1", reconciliation_id: SESSION_ID,
            bank_transaction_id: body.bank_transaction_id,
            journal_line_id: body.journal_line_id, match_type: "EXACT",
            state: "MATCHED", amount_diff: "0.00", date_diff: 0, reason: null,
            created_by: "MSBUK1", created_at: "2026-12-13T11:00:00Z", updated_at: "2026-12-13T11:00:00Z",
          }, 201, `"${Number(state.session?.version ?? 2)}"`);
        }
        if (method === "POST" && action === "unmatch") {
          const body = bodyJson(route);
          delete state.matches[String(body.bank_transaction_id)];
          bumpSession(state);
          return json(route, { bank_transaction_id: body.bank_transaction_id, deleted_match_id: "match-1", state: "UNMATCHED" }, 200, `"${Number(state.session?.version ?? 2)}"`);
        }
        if (method === "POST" && action === "exclude") {
          const body = bodyJson(route);
          state.excludeBodies.push(body);
          state.matches[String(body.bank_transaction_id)] = {
            match_type: "EXCLUDED", journal_line_id: null, journal_entry_id: null,
            journal_number: null, reason: String(body.reason ?? ""), session_id: SESSION_ID,
          };
          bumpSession(state);
          return json(route, {
            id: "match-x", reconciliation_id: SESSION_ID,
            bank_transaction_id: body.bank_transaction_id, journal_line_id: null,
            match_type: "EXCLUDED", state: "EXCLUDED", amount_diff: null, date_diff: null,
            reason: body.reason, created_by: "MSBUK1",
            created_at: "2026-12-13T11:00:00Z", updated_at: "2026-12-13T11:00:00Z",
          }, 201, `"${Number(state.session?.version ?? 2)}"`);
        }
        if (method === "POST" && action === "unexclude") {
          const body = bodyJson(route);
          delete state.matches[String(body.bank_transaction_id)];
          bumpSession(state);
          return json(route, { bank_transaction_id: body.bank_transaction_id, deleted_match_id: "match-x", state: "UNMATCHED" }, 200, `"${Number(state.session?.version ?? 2)}"`);
        }
        const chargeMatch = action.match(/^bank-transactions\/([^/]+)\/post-charge$/);
        if (method === "POST" && chargeMatch) {
          const body = bodyJson(route);
          state.chargeBodies.push(body);
          const accountId = (body.account_id as string | null) ?? GL_BANK_CHARGES_ID;
          const account = ACCOUNTS.find((a) => a.id === accountId);
          state.matches[chargeMatch[1]] = {
            match_type: "CHARGE", journal_line_id: JL2_ID,
            journal_entry_id: JOURNAL_CHARGE_ID, journal_number: "JE-2026-099",
            reason: null, session_id: SESSION_ID,
          };
          bumpSession(state);
          return json(route, {
            journal_entry_id: JOURNAL_CHARGE_ID, journal_number: "JE-2026-099",
            kind: body.kind, account_id: accountId,
            account_code: account?.code ?? "5200", account_name: account?.name ?? "Bank Charges",
            bank_gl_account_id: GL_CASH_ID,
            match: {
              id: "match-c", reconciliation_id: SESSION_ID,
              bank_transaction_id: chargeMatch[1], journal_line_id: JL2_ID,
              match_type: "CHARGE", state: "CHARGE", amount_diff: "0.00", date_diff: 0,
              reason: null, created_by: "MSBUK1",
              created_at: "2026-12-13T11:00:00Z", updated_at: "2026-12-13T11:00:00Z",
            },
          }, 201, `"${Number(state.session?.version ?? 2)}"`);
        }
        if (method === "POST" && action === "finalise") {
          state.finaliseIfMatch.push(request.headers()["if-match"]);
          if (state.session) state.session.status = "FINALISED";
          bumpSession(state);
          return json(route, { ...sessionOut(state), lines: TXNS.map((t) => txnOut(state, t)) }, 200, `"${Number(state.session?.version ?? 2)}"`);
        }
      }

      // Bank transactions list
      if (path === "/bank-transactions" && method === "GET") {
        let rows = TXNS.map((t) => txnOut(state, t));
        const stateFilter = url.searchParams.get("state");
        const bankId = url.searchParams.get("bank_account_id");
        if (bankId) rows = rows.filter((r) => r.bank_account_id === bankId);
        if (stateFilter) rows = rows.filter((r) => r.state === stateFilter);
        return json(route, pageSlice(rows, url));
      }

      // Partners / methods for entry screens
      if (path === "/suppliers" && method === "GET") return json(route, pageSlice([SUPPLIER], url));
      if (path === `/suppliers/${SUPPLIER_ID}` && method === "GET") return json(route, SUPPLIER, 200, '"1"');
      if (path === "/customers" && method === "GET") return json(route, pageSlice([CUSTOMER], url));
      if (path === `/customers/${CUSTOMER_ID}` && method === "GET") return json(route, CUSTOMER, 200, '"1"');
      if (path === "/payment-methods" && method === "GET") {
        return json(route, pageSlice([{ id: METHOD_ID, code: "BACS", name: "Bank Transfer", is_active: true }], url));
      }
      if (path === "/purchase-invoices" && method === "GET") return json(route, emptyPage(url));
      if (path === "/sales-invoices" && method === "GET") return json(route, emptyPage(url));
      if (path === "/party-credits" && method === "GET") return json(route, emptyPage(url));

      // Payments (shared PAYMENT/RECEIPT aggregate)
      if (path === "/payments" && method === "GET") return json(route, emptyPage(url));
      if (path === "/payments" && method === "POST") {
        const body = bodyJson(route);
        state.paymentBodies.push(body);
        const isReceipt = body.payment_type === "RECEIPT";
        state.lastPayment = {
          id: PAYMENT_NEW_ID,
          document_type: isReceipt ? "RECEIPT" : "PAYMENT",
          document_number: isReceipt ? "RCP-20261213-001" : "PAY-20261213-001",
          status: "POSTED", status_label: "Posted", version: 1,
          currency_code: "GBP",
          payment_type: isReceipt ? "RECEIPT" : "PAYMENT",
          party_type: isReceipt ? "CUSTOMER" : "SUPPLIER",
          source_type: "MANUAL_ENTRY",
          supplier_id: body.supplier_id ?? null,
          customer_id: body.customer_id ?? null,
          payment_method_id: body.payment_method_id,
          ap_gl_account_id: isReceipt ? null : GL_AP_ID,
          ar_gl_account_id: isReceipt ? GL_AR_ID : null,
          bank_gl_account_id: GL_CASH_ID,
          bank_account_id: body.bank_account_id ?? null,
          amount: String(body.amount ?? "0.00"),
          allocated_amount: "0.00",
          unallocated_amount: String(body.amount ?? "0.00"),
          is_prepayment: Boolean(body.is_prepayment),
          reference: body.reference ?? null,
          document_date: String(body.document_date ?? "2026-12-13"),
          accounting_date: String(body.document_date ?? "2026-12-13"),
          is_late: false, journal_entry_id: JOURNAL1_ID,
          reversal_journal_entry_id: null, party_credit_id: null,
          reversed_by: null, reversed_at: null, reversal_reason: null,
          created_by: "MSBUK1", created_at: "2026-12-13T10:00:00Z",
          updated_at: "2026-12-13T10:00:00Z", allocations: [],
        };
        return json(route, state.lastPayment, 201, '"1"');
      }
      const paymentMatch = path.match(/^\/payments\/([^/]+)$/);
      if (paymentMatch && method === "GET") {
        return json(route, state.lastPayment ?? {}, 200, '"1"');
      }

      // Journals
      const journalMatch = path.match(/^\/journals\/([^/]+)$/);
      if (journalMatch && method === "GET") {
        return json(route, {
          id: journalMatch[1],
          journal_number: journalMatch[1] === JOURNAL_CHARGE_ID ? "JE-2026-099" : "JE-2026-001",
          document_date: "2026-12-13", accounting_date: "2026-12-13",
          description: null, status: "POSTED", is_closing: false,
          closing_fiscal_year_id: null, reverses_id: null, reversed_by_id: null,
          total_debit: "0.00", total_credit: "0.00",
          source_type: null, source_id: null,
          created_at: "2026-12-13T10:00:00Z", lines: [],
        });
      }

      // Fallback: empty envelopes keep unmocked ancillary queries quiet.
      if (method === "GET") return json(route, emptyPage(url));
      return json(route, {});
    } catch {
      return json(route, emptyPage(url));
    }
  });
}

async function setup(page: Page, permissions: string[] = FULL_PERMISSIONS) {
  const state = newState();
  await mockApi(page, state, permissions);
  return state;
}

async function openReconSession(page: Page) {
  await page.goto("/finance/reconciliation");
  await expect(page.getByRole("heading", { name: "BANK RECONCILIATION", exact: true })).toBeVisible();
  await page.getByTestId("recon-bank-select").selectOption(BANK_ID);
  await page.getByTestId("recon-create-session").click();
  await expect(page.getByText("PAY-001")).toBeVisible();
  await expect(page.getByText("BANK-FEE")).toBeVisible();
}

// ---------------------------------------------------------------------------
// Bank accounts
// ---------------------------------------------------------------------------

test("bank list is masked and REVEAL is gated without the reveal scope", async ({ page }) => {
  const permissions = FULL_PERMISSIONS.filter((p) => p !== "accounting:bank:reveal");
  await setup(page, permissions);
  await page.goto("/finance/bank-accounts");
  await expect(page.getByRole("heading", { name: "BANK ACCOUNTS", exact: true })).toBeVisible();
  await expect(page.getByText("••••5678")).toBeVisible();
  await expect(page.getByText("••••4-56")).toBeVisible();
  await expect(page.getByTestId(`bank-account-reveal-${BANK_ID}`)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "[ REVEAL ]" })).toHaveCount(0);
});

test("reveal dialog shows full details with the audited scope", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/finance/bank-accounts");
  await page.getByTestId(`bank-account-reveal-${BANK_ID}`).click();
  await expect(page.getByTestId("revealed-account-number")).toHaveText("12345678");
  await expect(page.getByTestId("revealed-sort-code")).toHaveText("12-34-56");
  await expect(page.getByText("REVEAL IS AUDITED.")).toBeVisible();
  expect(state.revealIds).toEqual([BANK_ID]);
});

test("bank form create posts the GL id and full numbers", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/finance/bank-accounts/new");
  await expect(page.getByRole("heading", { name: "NEW BANK ACCOUNT" })).toBeVisible();
  await page.locator("#bank-account-name").fill("Reserve Account");
  await page.locator("#bank-account-gl").click();
  await page.locator(".picker-table tr", { hasText: "1120" }).first().click();
  await expect(page.getByTestId("bank-account-gl-display")).toHaveValue(
    "1120 · Savings Bank GL",
  );
  await page.locator("#bank-account-number").fill("87654321");
  await page.locator("#bank-account-sort-code").fill("98-76-54");
  await page.locator("#bank-account-opening-balance").fill("250.00");
  await page.locator("#bank-account-opening-date").fill("2026-12-01");
  await page.getByRole("button", { name: "[ SAVE ]" }).click();
  await expect(page.getByRole("heading", { name: "BANK ACCOUNTS", exact: true })).toBeVisible();
  expect(state.bankCreates).toHaveLength(1);
  expect(state.bankCreates[0]).toMatchObject({
    name: "Reserve Account",
    gl_account_id: GL_CASH3_ID,
    account_number: "87654321",
    sort_code: "98-76-54",
    opening_balance: "250.00",
    opening_balance_date: "2026-12-01",
  });
});

test("edit form leaves number fields blank and omits them from the PATCH", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/finance/bank-accounts/${BANK_ID}`);
  await expect(page.locator("#bank-account-number")).toHaveValue("");
  await expect(page.locator("#bank-account-number")).toHaveAttribute("placeholder", "••••5678");
  await page.locator("#bank-account-name").fill("Main Bank Account Renamed");
  await page.getByRole("button", { name: "[ SAVE ]" }).click();
  await expect(page.getByRole("heading", { name: "BANK ACCOUNTS", exact: true })).toBeVisible();
  expect(state.bankUpdates).toHaveLength(1);
  expect(state.bankUpdates[0]).not.toHaveProperty("account_number");
  expect(state.bankUpdates[0]).not.toHaveProperty("sort_code");
  expect(state.bankUpdates[0]).not.toHaveProperty("gl_account_id");
});

test("import dialog from the list row shows the imported/duplicates/rejected banner", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/finance/bank-accounts");
  await page.getByTestId(`bank-account-import-${BANK_ID}`).click();
  await expect(page.getByTestId("statement-import-bank")).toHaveValue(BANK_ID);
  await page.getByTestId("statement-import-file").setInputFiles({
    name: "stmt.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("date,amount\n2026-12-01,-120.00\n"),
  });
  await page.getByTestId("statement-import-submit").click();
  await expect(page.getByTestId("statement-import-result")).toContainText("IMPORTED 3");
  await expect(page.getByTestId("statement-import-result")).toContainText("DUPLICATES 1");
  await expect(page.getByTestId("statement-import-result")).toContainText("REJECTED 1");
  await expect(page.getByTestId("statement-import-result")).toContainText("ROW 5");
  expect(state.importKeys[0]).toBeTruthy();
});

test("bank accounts route denies without accounting:bank:view", async ({ page }) => {
  const permissions = FULL_PERMISSIONS.filter((p) => p !== "accounting:bank:view");
  await setup(page, permissions);
  await page.goto("/finance/bank-accounts");
  await expect(page).toHaveURL(/\/denied/);
});

// ---------------------------------------------------------------------------
// Reconciliation
// ---------------------------------------------------------------------------

test("reconciliation EXACT suggestion MATCH flips the line to MATCHED", async ({ page }) => {
  const state = await setup(page);
  await openReconSession(page);
  await page.getByTestId(`recon-line-select-${TXN1_ID}`).click();
  await expect(page.getByText("EXACT SUGGESTIONS")).toBeVisible();
  await expect(page.getByText(/FUZZY SUGGESTIONS/)).toBeVisible();
  await expect(page.getByText("JE-2026-001").first()).toBeVisible();
  await page.getByTestId(`recon-candidate-match-${JL1_ID}`).click();
  await expect(page.locator("tr", { hasText: "PAY-001" })).toContainText("[ MATCHED ]");
  expect(state.matchBodies[0]).toMatchObject({
    bank_transaction_id: TXN1_ID,
    journal_line_id: JL1_ID,
  });
  expect(state.matchKeys[0]).toBeTruthy();
});

test("POST CHARGE with the determination default posts a CHARGE journal", async ({ page }) => {
  const state = await setup(page);
  await openReconSession(page);
  await page.getByTestId(`recon-line-select-${TXN2_ID}`).click();
  await page.getByTestId("recon-post-charge-open").click();
  await expect(page.getByTestId("post-charge-kind")).toHaveValue("CHARGE");
  await expect(page.getByTestId("post-charge-default-label")).toContainText(
    "ACCOUNT BLANK = DETERMINATION DEFAULT",
  );
  await expect(page.getByTestId("post-charge-account-display")).toHaveValue(
    "DETERMINATION DEFAULT",
  );
  await page.getByTestId("post-charge-submit").click();
  await expect(page.locator("tr", { hasText: "BANK-FEE" })).toContainText("[ CHARGE ]");
  await expect(page.getByText("JE-2026-099").first()).toBeVisible();
  expect(state.chargeBodies[0]).toMatchObject({ kind: "CHARGE", account_id: null });
});

test("EXCLUDE requires a reason, then flips the line to EXCLUDED", async ({ page }) => {
  const state = await setup(page);
  await openReconSession(page);
  await page.getByTestId(`recon-line-select-${TXN3_ID}`).click();
  await page.getByTestId("recon-exclude-open").click();
  await expect(page.getByTestId("exclude-reason-error")).toContainText("REASON IS REQUIRED");
  await expect(page.getByTestId("exclude-submit")).toBeDisabled();
  await page.getByTestId("exclude-reason").fill("DUPLICATE STATEMENT LINE");
  await expect(page.getByTestId("exclude-submit")).toBeEnabled();
  await page.getByTestId("exclude-submit").click();
  await expect(page.locator("tr", { hasText: "DUPLICATE" })).toContainText("[ EXCLUDED ]");
  expect(state.excludeBodies[0]).toMatchObject({
    bank_transaction_id: TXN3_ID,
    reason: "DUPLICATE STATEMENT LINE",
  });
});

test("FINALISE confirm locks the session and removes mutation actions", async ({ page }) => {
  const state = await setup(page);
  await openReconSession(page);
  await page.getByTestId(`recon-line-select-${TXN1_ID}`).click();
  await page.getByTestId("recon-finalise-open").click();
  await expect(page.getByText(/LOCKS ALL MATCHES PERMANENTLY/)).toBeVisible();
  await page.getByRole("button", { name: "[ FINALISE ]" }).last().click();
  await expect(page.getByText("[ FINALISED ]").first()).toBeVisible();
  await expect(page.getByTestId("recon-finalised-note")).toBeVisible();
  await expect(page.getByTestId("recon-post-charge-open")).toHaveCount(0);
  await expect(page.getByTestId("recon-exclude-open")).toHaveCount(0);
  // Create (v1) then finalise: the If-Match sent the session version.
  expect(state.finaliseIfMatch[0]).toBe('"1"');
});

// ---------------------------------------------------------------------------
// Entry pickers
// ---------------------------------------------------------------------------

test("supplier payment entry bank picker prefills from the supplier default and posts it", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/purchasing/supplier-payments/new");
  await expect(page.getByRole("heading", { name: "NEW SUPPLIER PAYMENT" })).toBeVisible();
  await page.locator("#payment-supplier").selectOption(SUPPLIER_ID);
  await expect(page.getByTestId("payment-bank-account")).toHaveValue(BANK_ID);
  await page.locator("#payment-method").selectOption(METHOD_ID);
  await page.locator("#payment-amount").fill("10");
  await page.locator("#payment-prepayment").check();
  await page.getByRole("button", { name: "[ POST PAYMENT ]" }).click();
  await expect(page.getByRole("heading", { name: "PAY-20261213-001" })).toBeVisible();
  expect(state.paymentBodies[0]).toMatchObject({
    supplier_id: SUPPLIER_ID,
    bank_account_id: BANK_ID,
  });
  await expect(page.getByTestId("payment-bank-account-name")).toContainText(
    "Main Bank Account",
  );
});

test("customer receipt entry bank picker prefills from the customer default and posts it", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/sales/customer-receipts/new");
  await expect(page.getByRole("heading", { name: "NEW CUSTOMER RECEIPT" })).toBeVisible();
  await page.locator("#receipt-customer").selectOption(CUSTOMER_ID);
  await expect(page.getByTestId("receipt-bank-account")).toHaveValue(BANK_ID);
  await page.locator("#receipt-method").selectOption(METHOD_ID);
  await page.locator("#receipt-amount").fill("25");
  await page.locator("#receipt-prepayment").check();
  await page.getByTestId("receipt-post-submit").click();
  await expect(page.getByRole("heading", { name: "RCP-20261213-001" })).toBeVisible();
  expect(state.paymentBodies[0]).toMatchObject({
    payment_type: "RECEIPT",
    customer_id: CUSTOMER_ID,
    bank_account_id: BANK_ID,
  });
  await expect(page.getByTestId("receipt-bank-account-name")).toContainText(
    "Main Bank Account",
  );
});
