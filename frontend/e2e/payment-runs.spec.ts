import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";
import { overlappingCells } from "./column-overlap";

const USER_ID = "00000000-0000-0000-0000-000000000001";
const BANK_1_ID = "00000000-0000-0000-0000-000000000901";
const BANK_2_ID = "00000000-0000-0000-0000-000000000902";
const SUPPLIER_1_ID = "00000000-0000-0000-0000-000000000101";
const SUPPLIER_2_ID = "00000000-0000-0000-0000-000000000102";
const SUPPLIER_3_ID = "00000000-0000-0000-0000-000000000103";
const SUPPLIER_4_ID = "00000000-0000-0000-0000-000000000104";
const SUPPLIER_5_ID = "00000000-0000-0000-0000-000000000105";
const INV_1_ID = "00000000-0000-0000-0000-000000000701";
const INV_2_ID = "00000000-0000-0000-0000-000000000702";
const INV_3_ID = "00000000-0000-0000-0000-000000000703";
const INV_4_ID = "00000000-0000-0000-0000-000000000704";
const PAYMENT_1_ID = "00000000-0000-0000-0000-000000000801";
const PAYMENT_2_ID = "00000000-0000-0000-0000-000000000802";
const RUN_PROPOSED_ID = "00000000-0000-0000-0000-000000001001";
const RUN_CANCELLED_ID = "00000000-0000-0000-0000-000000001002";
const RUN_CONFIRMED_ID = "00000000-0000-0000-0000-000000001003";
const RUN_NEW_ID = "00000000-0000-0000-0000-000000001009";

const FULL_PERMISSIONS = [
  "dashboard:view",
  "partners:supplier:view",
  "purchasing:invoice:view",
  "purchasing:payment:view",
  "purchasing:payment:reverse",
  "accounting:payment:view",
  "accounting:payment:run",
  "accounting:payment:pay",
  "accounting:payment:cancel",
];

const BASE_USER = {
  id: USER_ID,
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

function json(route: Route, body: unknown, status = 200, etag?: string) {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: etag ? { ETag: etag } : undefined,
    body: JSON.stringify(body),
  });
}

function errorBody(message: string, code = "unprocessable", details: unknown = null) {
  return { error: { code, message, details, request_id: "test-req" } };
}

type MockRecord = Record<string, unknown>;

function pageEnvelope(rows: MockRecord[], url: URL) {
  const page = Number(url.searchParams.get("page") ?? "1");
  const pageSize = Number(url.searchParams.get("page_size") ?? "20");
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

function money(value: string): string {
  return Number(value).toFixed(2);
}

// ---------------------------------------------------------------------------
// Master rows
// ---------------------------------------------------------------------------

function supplierRow(id: string, code: string, name: string, isActive = true): MockRecord {
  return {
    id,
    code,
    name,
    is_active: isActive,
    payment_term_id: null,
    vat_registration_number: null,
    tax_status: null,
    vat_code_id: null,
    currency: "GBP",
    email: null,
    phone: null,
    lead_time_days: 7,
    has_bank_details: true,
    account_number_masked: "••••1234",
    address_line1: null,
    address_line2: null,
    city: "Leeds",
    county: null,
    postcode: "LS1 1AA",
    country_code: "GB",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

const SUPPLIERS = [
  supplierRow(SUPPLIER_1_ID, "NW-001", "Northwind Components"),
  supplierRow(SUPPLIER_2_ID, "ACME-002", "Acme Supplies"),
  supplierRow(SUPPLIER_3_ID, "ZERO-003", "Zero Net Supplies"),
  supplierRow(SUPPLIER_4_ID, "MISS-004", "Missing Bank Ltd"),
  supplierRow(SUPPLIER_5_ID, "OLD-005", "Dormant Traders", false),
];

const BANK_ACCOUNTS = [
  {
    id: BANK_1_ID,
    name: "Current Account",
    gl_account_id: "00000000-0000-0000-0000-000000000201",
    gl_account_code: "1200",
    gl_account_name: "Bank Current",
    account_number: null,
    sort_code: null,
    currency_code: "GBP",
    opening_balance: "1000.00",
    opening_balance_date: "2026-01-01",
    is_active: true,
    has_full_details: false,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: BANK_2_ID,
    name: "Old Deposit Account",
    gl_account_id: "00000000-0000-0000-0000-000000000202",
    gl_account_code: "1210",
    gl_account_name: "Bank Deposit",
    account_number: null,
    sort_code: null,
    currency_code: "GBP",
    opening_balance: "500.00",
    opening_balance_date: "2026-01-01",
    is_active: false,
    has_full_details: false,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

// ---------------------------------------------------------------------------
// Payment-run fixtures
// ---------------------------------------------------------------------------
// Splits: INV1 open 120 − DN 20 − credit 10 = cash 90; INV2 cash 60;
// INV3 open 45 − credit 5 = cash 40; INV4 open 30 − DN 30 = cash 0 (zero-net).

function lineRow(opts: {
  id: string;
  supplierRowId: string;
  invoiceId: string;
  invoiceNumber: string;
  dueDate: string;
  openBalance: string;
  adjusted: string;
  dn: string;
  credit: string;
  cash: string;
}): MockRecord {
  return {
    id: opts.id,
    supplier_row_id: opts.supplierRowId,
    purchase_invoice_id: opts.invoiceId,
    invoice_number: opts.invoiceNumber,
    due_date: opts.dueDate,
    document_date: "2026-12-01",
    open_balance_at_proposal: opts.openBalance,
    adjusted_amount: opts.adjusted,
    included: true,
    exclusion_reason: null,
    dn_amount: opts.dn,
    credit_amount: opts.credit,
    cash_amount: opts.cash,
    version: 1,
    allocations: [],
  };
}

function makeProposedRun(): MockRecord {
  const supplierRow1 = "00000000-0000-0000-0000-000000001101";
  const supplierRow2 = "00000000-0000-0000-0000-000000001102";
  const supplierRow3 = "00000000-0000-0000-0000-000000001103";
  return {
    id: RUN_PROPOSED_ID,
    document_type: "PAYMENT_RUN",
    document_number: "PRUN-20261215-001",
    status: "PROPOSED",
    status_label: "Proposed",
    version: 1,
    currency_code: "GBP",
    bank_account_id: BANK_1_ID,
    supplier_filter_id: null,
    run_date: "2026-12-15",
    total_invoice_amount: "255.00",
    total_debit_note_amount: "50.00",
    total_credit_amount: "15.00",
    total_cash_amount: "190.00",
    payment_count: 2,
    file_name: null,
    file_sha256: null,
    file_byte_size: null,
    confirmed_at: null,
    confirmed_by: null,
    cancelled_at: null,
    cancelled_by: null,
    cancelled_reason: null,
    created_by: "MSBUK1",
    created_at: "2026-12-15T08:00:00Z",
    updated_at: "2026-12-15T08:00:00Z",
    suppliers: [
      {
        id: supplierRow1,
        run_id: RUN_PROPOSED_ID,
        supplier_id: SUPPLIER_1_ID,
        total_invoice_amount: "180.00",
        total_debit_note_amount: "20.00",
        total_credit_amount: "10.00",
        total_cash_amount: "150.00",
        resulting_payment_id: null,
        remittance_sha256: null,
        remittance_byte_size: null,
        remittance_file_name: null,
        version: 1,
        lines: [
          lineRow({
            id: "00000000-0000-0000-0000-000000001201",
            supplierRowId: supplierRow1,
            invoiceId: INV_1_ID,
            invoiceNumber: "PIN-20261206-001",
            dueDate: "2026-12-10",
            openBalance: "120.00",
            adjusted: "120.00",
            dn: "20.00",
            credit: "10.00",
            cash: "90.00",
          }),
          lineRow({
            id: "00000000-0000-0000-0000-000000001202",
            supplierRowId: supplierRow1,
            invoiceId: INV_2_ID,
            invoiceNumber: "PIN-20261207-001",
            dueDate: "2026-12-12",
            openBalance: "60.00",
            adjusted: "60.00",
            dn: "0.00",
            credit: "0.00",
            cash: "60.00",
          }),
        ],
      },
      {
        id: supplierRow2,
        run_id: RUN_PROPOSED_ID,
        supplier_id: SUPPLIER_2_ID,
        total_invoice_amount: "45.00",
        total_debit_note_amount: "0.00",
        total_credit_amount: "5.00",
        total_cash_amount: "40.00",
        resulting_payment_id: null,
        remittance_sha256: null,
        remittance_byte_size: null,
        remittance_file_name: null,
        version: 1,
        lines: [
          lineRow({
            id: "00000000-0000-0000-0000-000000001203",
            supplierRowId: supplierRow2,
            invoiceId: INV_3_ID,
            invoiceNumber: "PIN-20261208-001",
            dueDate: "2026-12-11",
            openBalance: "45.00",
            adjusted: "45.00",
            dn: "0.00",
            credit: "5.00",
            cash: "40.00",
          }),
        ],
      },
      {
        id: supplierRow3,
        run_id: RUN_PROPOSED_ID,
        supplier_id: SUPPLIER_3_ID,
        total_invoice_amount: "30.00",
        total_debit_note_amount: "30.00",
        total_credit_amount: "0.00",
        total_cash_amount: "0.00",
        resulting_payment_id: null,
        remittance_sha256: null,
        remittance_byte_size: null,
        remittance_file_name: null,
        version: 1,
        lines: [
          lineRow({
            id: "00000000-0000-0000-0000-000000001204",
            supplierRowId: supplierRow3,
            invoiceId: INV_4_ID,
            invoiceNumber: "PIN-20261209-001",
            dueDate: "2026-12-09",
            openBalance: "30.00",
            adjusted: "30.00",
            dn: "30.00",
            credit: "0.00",
            cash: "0.00",
          }),
        ],
      },
    ],
    exceptions: [
      {
        id: "00000000-0000-0000-0000-000000001301",
        run_id: RUN_PROPOSED_ID,
        exception_type: "MISSING_BANK_DETAILS",
        supplier_id: SUPPLIER_4_ID,
        purchase_invoice_id: INV_4_ID,
        debit_note_id: null,
        party_credit_id: null,
        amount: "80.00",
        message:
          "Supplier of invoice PIN-20261209-001 is missing complete bank details (account name, number and sort code).",
      },
      {
        id: "00000000-0000-0000-0000-000000001302",
        run_id: RUN_PROPOSED_ID,
        exception_type: "INACTIVE_SUPPLIER",
        supplier_id: SUPPLIER_5_ID,
        purchase_invoice_id: INV_2_ID,
        debit_note_id: null,
        party_credit_id: null,
        amount: "55.00",
        message: "Supplier of invoice PIN-20261207-001 is inactive.",
      },
      {
        id: "00000000-0000-0000-0000-000000001303",
        run_id: RUN_PROPOSED_ID,
        exception_type: "UNAPPLIED_CREDIT",
        supplier_id: SUPPLIER_1_ID,
        purchase_invoice_id: null,
        debit_note_id: null,
        party_credit_id: "00000000-0000-0000-0000-000000001401",
        amount: "25.00",
        message: "Supplier credit remains unapplied after this proposal.",
      },
      {
        id: "00000000-0000-0000-0000-000000001304",
        run_id: RUN_PROPOSED_ID,
        exception_type: "UNAPPLIED_DEBIT_NOTE",
        supplier_id: SUPPLIER_2_ID,
        purchase_invoice_id: null,
        debit_note_id: "00000000-0000-0000-0000-000000001402",
        party_credit_id: null,
        amount: "12.00",
        message: "Debit note balance remains unapplied after this proposal.",
      },
      {
        id: "00000000-0000-0000-0000-000000001305",
        run_id: RUN_PROPOSED_ID,
        exception_type: "ZERO_NET_SUPPLIER",
        supplier_id: SUPPLIER_3_ID,
        purchase_invoice_id: null,
        debit_note_id: null,
        party_credit_id: null,
        amount: "30.00",
        message:
          "Debit notes and credit fully offset this supplier's selected invoices; no payment is proposed.",
      },
    ],
  };
}

const DN_POOLS: Record<string, number> = {
  [INV_1_ID]: 20,
  [INV_4_ID]: 30,
};
const CREDIT_POOLS: Record<string, number> = {
  [SUPPLIER_1_ID]: 10,
  [SUPPLIER_2_ID]: 5,
  [SUPPLIER_3_ID]: 0,
};

function replanSupplier(run: MockRecord, supplierId: string) {
  const suppliers = run.suppliers as MockRecord[];
  const supplier = suppliers.find((row) => row.supplier_id === supplierId);
  if (!supplier) return;
  const lines = supplier.lines as MockRecord[];
  const dnRemaining = { ...DN_POOLS };
  let creditRemaining = CREDIT_POOLS[supplierId] ?? 0;
  let totalInvoice = 0;
  let totalDn = 0;
  let totalCredit = 0;
  let totalCash = 0;
  for (const line of lines) {
    if (!line.included || Number(line.adjusted_amount) <= 0) {
      line.dn_amount = "0.00";
      line.credit_amount = "0.00";
      line.cash_amount = "0.00";
      continue;
    }
    let target = Number(line.adjusted_amount);
    const dn = Math.min(dnRemaining[String(line.purchase_invoice_id)] ?? 0, target);
    dnRemaining[String(line.purchase_invoice_id)] =
      (dnRemaining[String(line.purchase_invoice_id)] ?? 0) - dn;
    target -= dn;
    const credit = Math.min(creditRemaining, target);
    creditRemaining -= credit;
    target -= credit;
    line.dn_amount = money(String(dn));
    line.credit_amount = money(String(credit));
    line.cash_amount = money(String(target));
    totalInvoice += Number(line.adjusted_amount);
    totalDn += dn;
    totalCredit += credit;
    totalCash += target;
  }
  supplier.total_invoice_amount = money(String(totalInvoice));
  supplier.total_debit_note_amount = money(String(totalDn));
  supplier.total_credit_amount = money(String(totalCredit));
  supplier.total_cash_amount = money(String(totalCash));

  // Regenerate this supplier's mutable exceptions (backend precedent).
  const mutable = ["USER_EXCLUDED", "UNAPPLIED_DEBIT_NOTE", "UNAPPLIED_CREDIT", "ZERO_NET_SUPPLIER"];
  run.exceptions = (run.exceptions as MockRecord[]).filter(
    (row) => !(row.supplier_id === supplierId && mutable.includes(String(row.exception_type))),
  );
  let counter = 310 + (run.exceptions as MockRecord[]).length;
  const pushException = (row: MockRecord) => {
    counter += 1;
    (run.exceptions as MockRecord[]).push({
      id: `00000000-0000-0000-0000-0000000013${String(counter).padStart(2, "0")}`,
      run_id: run.id,
      debit_note_id: null,
      party_credit_id: null,
      purchase_invoice_id: null,
      ...row,
    });
  };
  for (const line of lines) {
    if (!line.included) {
      pushException({
        exception_type: "USER_EXCLUDED",
        supplier_id: supplierId,
        purchase_invoice_id: line.purchase_invoice_id,
        amount: line.adjusted_amount,
        message: String(line.exclusion_reason ?? "Excluded by the user."),
      });
    }
  }
  for (const [invoiceId, remaining] of Object.entries(dnRemaining)) {
    if (remaining > 0 && lines.some((line) => line.purchase_invoice_id === invoiceId)) {
      pushException({
        exception_type: "UNAPPLIED_DEBIT_NOTE",
        supplier_id: supplierId,
        debit_note_id: "00000000-0000-0000-0000-000000001402",
        amount: money(String(remaining)),
        message: "Debit note balance remains unapplied after this proposal.",
      });
    }
  }
  if (creditRemaining < (CREDIT_POOLS[supplierId] ?? 0) && creditRemaining > 0) {
    pushException({
      exception_type: "UNAPPLIED_CREDIT",
      supplier_id: supplierId,
      party_credit_id: "00000000-0000-0000-0000-000000001401",
      amount: money(String(creditRemaining)),
      message: "Supplier credit remains unapplied after this proposal.",
    });
  }
  if (totalCash === 0 && lines.some((line) => line.included)) {
    pushException({
      exception_type: "ZERO_NET_SUPPLIER",
      supplier_id: supplierId,
      amount: money(String(totalInvoice)),
      message:
        "Debit notes and credit fully offset this supplier's included invoices; no payment is proposed.",
    });
  }

  let runInvoice = 0;
  let runDn = 0;
  let runCredit = 0;
  let runCash = 0;
  let payments = 0;
  for (const row of suppliers) {
    runInvoice += Number(row.total_invoice_amount);
    runDn += Number(row.total_debit_note_amount);
    runCredit += Number(row.total_credit_amount);
    runCash += Number(row.total_cash_amount);
    if (Number(row.total_cash_amount) > 0) payments += 1;
  }
  run.total_invoice_amount = money(String(runInvoice));
  run.total_debit_note_amount = money(String(runDn));
  run.total_credit_amount = money(String(runCredit));
  run.total_cash_amount = money(String(runCash));
  run.payment_count = payments;
  run.version = Number(run.version ?? 1) + 1;
}

function applyConfirmed(run: MockRecord) {
  run.status = "CONFIRMED";
  run.status_label = "Confirmed";
  run.confirmed_at = "2026-12-15T10:00:00Z";
  run.confirmed_by = "MSBUK1";
  run.file_name = `${String(run.document_number)}-bacs.txt`;
  run.file_sha256 =
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  run.file_byte_size = 480;
  run.version = Number(run.version ?? 1) + 1;
  const paymentBySupplier: Record<string, string> = {
    [SUPPLIER_1_ID]: PAYMENT_1_ID,
    [SUPPLIER_2_ID]: PAYMENT_2_ID,
  };
  let allocationCounter = 200;
  for (const supplier of run.suppliers as MockRecord[]) {
    const paymentId = paymentBySupplier[String(supplier.supplier_id)] ?? null;
    supplier.resulting_payment_id =
      Number(supplier.total_cash_amount) > 0 ? paymentId : null;
    if (paymentId) {
      supplier.remittance_sha256 =
        "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
      supplier.remittance_byte_size = 2048;
      supplier.remittance_file_name = `remittance-${String(run.document_number)}-${String(supplier.supplier_id).slice(-4)}.pdf`;
    }
    for (const line of supplier.lines as MockRecord[]) {
      const allocations: MockRecord[] = [];
      const pushAllocation = (sourceType: string, amount: string) => {
        allocationCounter += 1;
        allocations.push({
          id: `00000000-0000-0000-0000-0000000015${String(allocationCounter).padStart(2, "0")}`,
          run_line_id: line.id,
          allocation_id: `00000000-0000-0000-0000-0000000016${String(allocationCounter).padStart(2, "0")}`,
          source_type: sourceType,
        });
        void amount;
      };
      if (Number(line.dn_amount) > 0) pushAllocation("DEBIT_NOTE", String(line.dn_amount));
      if (Number(line.credit_amount) > 0) pushAllocation("PARTY_CREDIT", String(line.credit_amount));
      if (Number(line.cash_amount) > 0) pushAllocation("CASH", String(line.cash_amount));
      line.allocations = allocations;
    }
  }
}

function makeCancelledRun(): MockRecord {
  const run = makeProposedRun();
  run.id = RUN_CANCELLED_ID;
  run.document_number = "PRUN-20261214-001";
  run.status = "CANCELLED";
  run.status_label = "Cancelled";
  run.run_date = "2026-12-14";
  run.cancelled_at = "2026-12-14T09:00:00Z";
  run.cancelled_by = "MSBUK1";
  run.cancelled_reason = "NO LONGER REQUIRED";
  run.version = 2;
  for (const supplier of run.suppliers as MockRecord[]) {
    supplier.run_id = RUN_CANCELLED_ID;
  }
  for (const row of run.exceptions as MockRecord[]) {
    row.run_id = RUN_CANCELLED_ID;
  }
  return run;
}

function makeConfirmedRun(): MockRecord {
  const run = makeProposedRun();
  run.id = RUN_CONFIRMED_ID;
  run.document_number = "PRUN-20261213-001";
  run.run_date = "2026-12-13";
  for (const supplier of run.suppliers as MockRecord[]) {
    supplier.run_id = RUN_CONFIRMED_ID;
  }
  for (const row of run.exceptions as MockRecord[]) {
    row.run_id = RUN_CONFIRMED_ID;
  }
  applyConfirmed(run);
  return run;
}

function listRow(run: MockRecord): MockRecord {
  const { suppliers: _suppliers, exceptions: _exceptions, ...rest } = run;
  void _suppliers;
  void _exceptions;
  return rest;
}

// ---------------------------------------------------------------------------
// Stateful mock server
// ---------------------------------------------------------------------------

interface State {
  runs: MockRecord[];
  reauthenticated: boolean;
  createBodies: Array<Record<string, unknown>>;
  createKeys: Array<string | undefined>;
  adjustBodies: Array<Record<string, unknown>>;
  supplierAdjustBodies: Array<Record<string, unknown>>;
  confirmAttempts: number;
  cancelBodies: Array<Record<string, unknown>>;
  reverseBodies: Array<Record<string, unknown>>;
}

async function setup(page: Page, permissions: string[] = FULL_PERMISSIONS) {
  const state: State = {
    runs: [makeProposedRun(), makeConfirmedRun(), makeCancelledRun()],
    reauthenticated: false,
    createBodies: [],
    createKeys: [],
    adjustBodies: [],
    supplierAdjustBodies: [],
    confirmAttempts: 0,
    cancelBodies: [],
    reverseBodies: [],
  };
  const user = authUser(permissions);

  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/v1", "") || "/";
    const method = request.method();

    if (path === "/auth/session" || path === "/auth/preferences") {
      return json(route, { status: "authenticated", user: wireUser(user) });
    }
    if (path === "/auth/sign-out") {
      return route.fulfill({ status: 204, body: "" });
    }
    if (path === "/auth/reauthenticate" && method === "POST") {
      state.reauthenticated = true;
      return json(route, { reauthenticated_until: "2026-12-15T11:00:00Z" });
    }
    if (path === "/health") {
      return json(route, { status: "ok" });
    }
    if (path === "/bank-accounts" && method === "GET") {
      return json(route, pageEnvelope(BANK_ACCOUNTS as MockRecord[], url));
    }
    if (path === "/suppliers" && method === "GET") {
      return json(route, pageEnvelope(SUPPLIERS, url));
    }

    if (path === "/payment-runs" && method === "GET") {
      let rows = state.runs;
      const status = url.searchParams.get("status");
      const bank = url.searchParams.get("bank_account_id");
      const supplier = url.searchParams.get("supplier_id");
      if (status) rows = rows.filter((r) => r.status === status);
      if (bank) rows = rows.filter((r) => r.bank_account_id === bank);
      if (supplier) {
        rows = rows.filter((r) =>
          (r.suppliers as MockRecord[]).some((s) => s.supplier_id === supplier),
        );
      }
      return json(route, pageEnvelope(rows.map(listRow), url));
    }

    if (path === "/payment-runs" && method === "POST") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.createBodies.push(body);
      state.createKeys.push(request.headers()["idempotency-key"]);
      const run = makeProposedRun();
      run.id = RUN_NEW_ID;
      run.document_number = "PRUN-20261215-009";
      run.bank_account_id = body.bank_account_id;
      run.run_date = body.run_date;
      run.supplier_filter_id = body.supplier_id ?? null;
      for (const supplier of run.suppliers as MockRecord[]) supplier.run_id = RUN_NEW_ID;
      for (const row of run.exceptions as MockRecord[]) row.run_id = RUN_NEW_ID;
      state.runs = [run, ...state.runs];
      return json(route, run, 201, '"1"');
    }

    const reverseMatch = path.match(
      /^\/payment-runs\/([^/]+)\/lines\/([^/]+)\/allocations\/([^/]+)\/reverse$/,
    );
    if (reverseMatch && method === "POST") {
      const [, runId, lineId, allocationId] = reverseMatch;
      const body = request.postDataJSON() as Record<string, unknown>;
      state.reverseBodies.push(body);
      const run = state.runs.find((r) => r.id === runId);
      if (!run) return json(route, errorBody("Payment run not found.", "not_found"), 404);
      for (const supplier of run.suppliers as MockRecord[]) {
        for (const line of supplier.lines as MockRecord[]) {
          if (line.id === lineId) {
            line.allocations = (line.allocations as MockRecord[]).filter(
              (a) => a.allocation_id !== allocationId,
            );
          }
        }
      }
      return json(route, run, 200, `"${String(Number(run.version ?? 1) + 1)}"`);
    }

    const lineMatch = path.match(/^\/payment-runs\/([^/]+)\/lines\/([^/]+)$/);
    if (lineMatch && method === "PATCH") {
      const [, runId, lineId] = lineMatch;
      const body = request.postDataJSON() as Record<string, unknown>;
      state.adjustBodies.push(body);
      const run = state.runs.find((r) => r.id === runId);
      if (!run) return json(route, errorBody("Payment run not found.", "not_found"), 404);
      let supplierId = "";
      for (const supplier of run.suppliers as MockRecord[]) {
        for (const line of supplier.lines as MockRecord[]) {
          if (line.id === lineId) {
            supplierId = String(supplier.supplier_id);
            if (typeof body.adjusted_amount === "string") {
              line.adjusted_amount = body.adjusted_amount;
            }
            if (typeof body.included === "boolean") {
              line.included = body.included;
              line.exclusion_reason = body.included ? null : String(body.reason);
            }
          }
        }
      }
      if (supplierId) replanSupplier(run, supplierId);
      return json(route, run, 200, `"${String(run.version)}"`);
    }

    const supplierMatch = path.match(/^\/payment-runs\/([^/]+)\/suppliers\/([^/]+)$/);
    if (supplierMatch && method === "PATCH") {
      const [, runId, supplierId] = supplierMatch;
      const body = request.postDataJSON() as Record<string, unknown>;
      state.supplierAdjustBodies.push(body);
      const run = state.runs.find((r) => r.id === runId);
      if (!run) return json(route, errorBody("Payment run not found.", "not_found"), 404);
      const supplier = (run.suppliers as MockRecord[]).find(
        (s) => s.supplier_id === supplierId,
      );
      if (supplier) {
        for (const line of supplier.lines as MockRecord[]) {
          line.included = Boolean(body.included);
          line.exclusion_reason = body.included ? null : String(body.reason);
        }
      }
      replanSupplier(run, supplierId);
      return json(route, run, 200, `"${String(run.version)}"`);
    }

    const confirmMatch = path.match(/^\/payment-runs\/([^/]+)\/confirm$/);
    if (confirmMatch && method === "POST") {
      state.confirmAttempts += 1;
      if (!state.reauthenticated) {
        return json(
          route,
          errorBody("Re-authentication is required.", "reauthentication_required"),
          403,
        );
      }
      const run = state.runs.find((r) => r.id === confirmMatch[1]);
      if (!run) return json(route, errorBody("Payment run not found.", "not_found"), 404);
      applyConfirmed(run);
      return json(route, run, 200, `"${String(run.version)}"`);
    }

    const cancelMatch = path.match(/^\/payment-runs\/([^/]+)\/cancel$/);
    if (cancelMatch && method === "POST") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.cancelBodies.push(body);
      const run = state.runs.find((r) => r.id === cancelMatch[1]);
      if (!run) return json(route, errorBody("Payment run not found.", "not_found"), 404);
      run.status = "CANCELLED";
      run.status_label = "Cancelled";
      run.cancelled_at = "2026-12-15T10:30:00Z";
      run.cancelled_by = "MSBUK1";
      run.cancelled_reason = body.reason;
      run.version = Number(run.version ?? 1) + 1;
      return json(route, run, 200, `"${String(run.version)}"`);
    }

    const fileMatch = path.match(/^\/payment-runs\/([^/]+)\/file$/);
    if (fileMatch && method === "GET") {
      const run = state.runs.find((r) => r.id === fileMatch[1]);
      const filename = String(run?.file_name ?? "PRUN-20261215-001-bacs.txt");
      return route.fulfill({
        status: 200,
        contentType: "text/plain",
        headers: {
          "Content-Disposition": `attachment; filename="${filename}"`,
        },
        body: "BACS MOCK FILE\r\n",
      });
    }

    const remittanceMatch = path.match(
      /^\/payment-runs\/([^/]+)\/remittances\/([^/]+)$/,
    );
    if (remittanceMatch && method === "GET") {
      return route.fulfill({
        status: 200,
        contentType: "application/pdf",
        headers: {
          "Content-Disposition":
            'attachment; filename="remittance-PRUN-20261215-001.pdf"',
        },
        body: "%PDF-1.4 mock remittance",
      });
    }

    const detailMatch = path.match(/^\/payment-runs\/([^/]+)$/);
    if (detailMatch && method === "GET") {
      const run = state.runs.find((r) => r.id === detailMatch[1]);
      if (!run) return json(route, errorBody("Payment run not found.", "not_found"), 404);
      return json(route, run, 200, `"${String(run.version)}"`);
    }

    if (method === "GET") {
      return json(route, pageEnvelope([], url));
    }
    return json(route, errorBody("Not found.", "not_found"), 404);
  });

  return state;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test("list renders runs with bank name and cash total, filters apply", async ({ page }) => {
  await setup(page);
  await page.goto("/purchasing/payment-runs");
  await expect(page.getByRole("heading", { name: "PAYMENT RUNS" })).toBeVisible();
  await expect(page.getByText("PRUN-20261215-001")).toBeVisible();
  await expect(page.getByRole("cell", { name: "Current Account" }).first()).toBeVisible();
  await expect(page.getByText("£190.00").first()).toBeVisible();

  await page.locator("#payment-run-list-status").selectOption("CONFIRMED");
  await page.getByRole("button", { name: "[ APPLY ]" }).click();
  await expect(page.getByText("PRUN-20261215-001")).toHaveCount(0);
  await expect(page.getByText("PRUN-20261213-001")).toBeVisible();

  await page.getByRole("button", { name: "[ RESET ]" }).click();
  await expect(page.getByText("PRUN-20261215-001")).toBeVisible();
});

test("create posts bank, run date and supplier filter with idempotency key", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/purchasing/payment-runs/new");
  await expect(page.getByRole("heading", { name: "NEW PAYMENT RUN" })).toBeVisible();
  await page.locator("#payment-run-bank-account").selectOption(BANK_1_ID);
  await page.locator("#payment-run-date").fill("2026-12-15");
  await page.locator("#payment-run-supplier").selectOption(SUPPLIER_1_ID);
  await page.getByRole("button", { name: "[ PROPOSE RUN ]" }).click();

  await expect(page.getByRole("heading", { name: "PRUN-20261215-009" })).toBeVisible();
  expect(state.createBodies).toHaveLength(1);
  expect(state.createBodies[0]).toEqual({
    bank_account_id: BANK_1_ID,
    run_date: "2026-12-15",
    supplier_id: SUPPLIER_1_ID,
  });
  expect(state.createKeys[0]).toBeTruthy();
});

test("detail groups suppliers and lines with DN/credit/cash splits and totals", async ({ page }) => {
  await setup(page);
  await page.goto(`/purchasing/payment-runs/${RUN_PROPOSED_ID}`);
  await expect(page.getByRole("heading", { name: "PRUN-20261215-001" })).toBeVisible();
  await expect(page.getByTestId("payment-run-total-cash")).toContainText("£190.00");
  await expect(page.getByTestId("payment-run-total-invoices")).toContainText("£255.00");
  await expect(page.getByTestId("payment-run-supplier-totals-0")).toContainText(
    "CASH £150.00",
  );
  await expect(
    page.getByRole("heading", { name: "NW-001 · Northwind Components" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "ACME-002 · Acme Supplies" }),
  ).toBeVisible();
  await expect(page.getByText("PIN-20261206-001")).toBeVisible();
  // First line splits: DN £20.00, credit £10.00, cash £90.00.
  await expect(page.getByText("£90.00")).toBeVisible();
});

for (const density of ["comfy", "compact"]) {
  test(`run line columns never overlap in ${density} density (issue 78)`, async ({
    page,
  }) => {
    await setup(page);
    // Proposed has inputs and actions; confirmed has allocations to reverse.
    for (const id of [RUN_PROPOSED_ID, RUN_CONFIRMED_ID]) {
      await page.goto(`/purchasing/payment-runs/${id}`);
      const tables = page.locator(".payment-run-lines-table");
      await expect(tables).toHaveCount(3);
      await page
        .locator("html")
        .evaluate((root, value) => root.setAttribute("data-density", value), density);
      for (const table of await tables.all()) {
        expect(await overlappingCells(table)).toEqual([]);
      }
    }
  });
}

test("adjusting a line amount needs a reason, then PATCHes the decimal string", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/purchasing/payment-runs/${RUN_PROPOSED_ID}`);
  const adjusted = page.locator("#payment-run-line-0-0-adjusted");
  await adjusted.fill("100");
  await adjusted.blur();

  await expect(page.getByRole("heading", { name: "ADJUST LINE AMOUNT" })).toBeVisible();
  const saveButton = page
    .getByRole("dialog")
    .getByRole("button", { name: "[ SAVE ADJUSTMENT ]" });
  await expect(saveButton).toBeDisabled();

  await page.locator("#payment-run-reason").fill("PAY PART NOW");
  await expect(saveButton).toBeEnabled();
  await saveButton.click();

  await expect(page.getByText("LINE ADJUSTED.").first()).toBeVisible();
  expect(state.adjustBodies).toHaveLength(1);
  expect(state.adjustBodies[0]).toMatchObject({
    adjusted_amount: "100.00",
    reason: "PAY PART NOW",
  });
  // Cash on the adjusted line drops from £90.00 to £70.00.
  await expect(page.getByText("£70.00").first()).toBeVisible();
});

test("excluding a supplier toggles every line with a reason", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/purchasing/payment-runs/${RUN_PROPOSED_ID}`);
  await page.getByTestId("payment-run-supplier-toggle-0").click();
  await expect(page.getByRole("heading", { name: "EXCLUDE SUPPLIER" })).toBeVisible();
  await page.locator("#payment-run-reason").fill("HOLD THIS SUPPLIER");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "[ EXCLUDE SUPPLIER ]" })
    .click();

  await expect(page.getByText("SUPPLIER EXCLUDED.").first()).toBeVisible();
  expect(state.supplierAdjustBodies).toHaveLength(1);
  expect(state.supplierAdjustBodies[0]).toEqual({
    included: false,
    reason: "HOLD THIS SUPPLIER",
  });
  await expect(page.getByTestId("payment-run-supplier-totals-0")).toContainText(
    "CASH £0.00",
  );
});

test("exceptions panel reports missing bank details and unapplied remainders", async ({ page }) => {
  await setup(page);
  await page.goto(`/purchasing/payment-runs/${RUN_PROPOSED_ID}`);
  await expect(page.getByText("MISSING BANK DETAILS").first()).toBeVisible();
  await expect(page.getByText(/missing complete bank details/).first()).toBeVisible();
  await expect(page.getByText("UNAPPLIED CREDIT").first()).toBeVisible();
  await expect(page.getByText("UNAPPLIED DEBIT NOTE").first()).toBeVisible();
  await expect(page.getByText("ZERO-NET SUPPLIER").first()).toBeVisible();
  await expect(page.getByText("INACTIVE SUPPLIER").first()).toBeVisible();
  await expect(page.getByText("£25.00").first()).toBeVisible();
});

test("confirm goes through re-authentication, then downloads the BACS file", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/purchasing/payment-runs/${RUN_PROPOSED_ID}`);

  await page.getByRole("button", { name: "[ CONFIRM RUN ]" }).first().click();
  await expect(page.getByRole("heading", { name: "CONFIRM PAYMENT RUN" })).toBeVisible();
  await expect(page.getByRole("dialog")).toContainText("£190.00");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "[ CONFIRM RUN ]" })
    .click();

  await expect(page.getByRole("heading", { name: "RE-AUTHENTICATE" })).toBeVisible();
  await page.locator("#reauth-password").fill("secret-password");
  await page.getByRole("button", { name: "[ CONFIRM ]" }).click();
  await expect(page.getByText("RE-AUTHENTICATED. CONFIRM THE RUN AGAIN.").first()).toBeVisible();

  await page.getByRole("button", { name: "[ CONFIRM RUN ]" }).first().click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "[ CONFIRM RUN ]" })
    .click();

  await expect(page.getByTestId("payment-run-confirmed-banner")).toContainText(
    "PRUN-20261215-001-bacs.txt",
  );
  expect(state.confirmAttempts).toBe(2);

  const downloadPromise = page.waitForEvent("download");
  await page.getByTestId("payment-run-download-file").click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("PRUN-20261215-001-bacs.txt");
});

test("stand-alone DN allocation on a zero-net supplier can be reversed with a reason", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/purchasing/payment-runs/${RUN_CONFIRMED_ID}`);
  await expect(page.getByTestId("payment-run-confirmed-banner")).toBeVisible();

  // Zero-net supplier (index 2) carries a stand-alone DEBIT_NOTE allocation.
  const reverseButton = page.getByTestId(/payment-run-reverse-/).last();
  await expect(reverseButton).toBeVisible();
  await reverseButton.click();
  await expect(page.getByRole("heading", { name: "REVERSE ALLOCATION" })).toBeVisible();
  await page.locator("#payment-run-reason").fill("DN RAISED IN ERROR");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "[ REVERSE ALLOCATION ]" })
    .click();

  await expect(page.getByText("STAND-ALONE ALLOCATION REVERSED.").first()).toBeVisible();
  expect(state.reverseBodies).toHaveLength(1);
  expect(state.reverseBodies[0]).toEqual({ reason: "DN RAISED IN ERROR" });
});

test("cancelled run detail is read-only", async ({ page }) => {
  await setup(page);
  await page.goto(`/purchasing/payment-runs/${RUN_CANCELLED_ID}`);
  await expect(page.getByTestId("payment-run-cancelled-notice")).toContainText(
    "NO LONGER REQUIRED",
  );
  await expect(page.getByTestId("payment-run-read-only")).toContainText("READ ONLY");
  await expect(page.locator("input[id*='-adjusted']")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "[ CONFIRM RUN ]" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "[ CANCEL RUN ]" })).toHaveCount(0);
});
