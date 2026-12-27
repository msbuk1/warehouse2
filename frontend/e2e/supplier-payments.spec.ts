import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const SUPPLIER_ID = "00000000-0000-0000-0000-000000000101";
const WAREHOUSE_ID = "00000000-0000-0000-0000-000000005001";
const LOCATION_A1_ID = "00000000-0000-0000-0000-000000006001";
const METHOD_BACS_ID = "00000000-0000-0000-0000-000000009001";
const PO_ID = "00000000-0000-0000-0000-000000001001";
const PO_LINE_1_ID = "00000000-0000-0000-0000-000000002001";
const PO_LINE_2_ID = "00000000-0000-0000-0000-000000002002";
const GRN_ID = "00000000-0000-0000-0000-000000004001";
const GRN_LINE_1_ID = "00000000-0000-0000-0000-000000004101";
const GRN_LINE_2_ID = "00000000-0000-0000-0000-000000004102";
const INV_1_ID = "00000000-0000-0000-0000-000000007001";
const INV_2_ID = "00000000-0000-0000-0000-000000007002";
const INV_3_ID = "00000000-0000-0000-0000-000000007003";
const INV_LINE_1_ID = "00000000-0000-0000-0000-000000007101";
const INV_LINE_2_ID = "00000000-0000-0000-0000-000000007102";
const INV_LINE_3_ID = "00000000-0000-0000-0000-000000007103";
const PAY_SEED_ID = "00000000-0000-0000-0000-000000008001";
const PAY_SEED_2_ID = "00000000-0000-0000-0000-000000008002";
const CREDIT_SEED_ID = "00000000-0000-0000-0000-000000008501";
const RETURN_SEED_ID = "00000000-0000-0000-0000-000000008601";
const JOURNAL_ID = "00000000-0000-0000-0000-000000008901";

const FULL_PERMISSIONS = [
  "dashboard:view",
  "partners:supplier:view",
  "partners:supplier:edit",
  "purchasing:invoice:view",
  "purchasing:invoice:create",
  "purchasing:invoice:void",
  "purchasing:payment:view",
  "purchasing:payment:create",
  "purchasing:payment:reverse",
  "purchasing:return:view",
  "purchasing:return:create",
  "purchasing:return:reverse",
  "purchasing:performance:view",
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
  await page.route("**/api/v1/health", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ status: "ok" }),
    }),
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

function errorBody(message: string, code = "unprocessable") {
  return { error: { code, message, details: null, request_id: "test-req" } };
}

function money(value: number): string {
  return value.toFixed(2);
}

// ---------------------------------------------------------------------------
// Master rows
// ---------------------------------------------------------------------------

const SUPPLIER = {
  id: SUPPLIER_ID,
  code: "NW-001",
  name: "Northwind Components",
  is_active: true,
  payment_term_id: null,
  vat_registration_number: "GB100200300",
  tax_status: null,
  vat_code_id: null,
  currency: "GBP",
  email: "orders@northwind.example",
  phone: "0113 496 0000",
  lead_time_days: 7,
  has_bank_details: false,
  account_number_masked: null,
  address_line1: "Unit 4, Canal Works",
  address_line2: null,
  city: "Leeds",
  county: null,
  postcode: "LS1 1AA",
  country_code: "GB",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const PERFORMANCE = {
  supplier_id: SUPPLIER_ID,
  on_time_rate: "0.8000",
  on_time_receipt_lines: 4,
  receipt_lines_with_expected_date: 5,
  fill_rate: "0.8333",
  ordered_quantity: "120.0000",
  received_quantity: "100.0000",
  price_variance_amount: "-12.50",
  invoiced_quantity: "60.0000",
  price_variance_lines: 2,
  return_rate: null,
  returned_quantity: "0.0000",
  credit_on_account: "50.00",
};

async function mockShared(page: Page) {
  await page.route("**/api/v1/suppliers**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace("/api/v1/suppliers", "") || "";
    if (path === `/${SUPPLIER_ID}/performance`) return json(route, PERFORMANCE);
    if (path === `/${SUPPLIER_ID}`) return json(route, SUPPLIER, 200, '"1"');
    if (path === `/${SUPPLIER_ID}/bank-details`) {
      return json(route, {
        account_name: null,
        account_number: null,
        sort_code: null,
        iban: null,
        swift_bic: null,
      });
    }
    if (path === "") return json(route, JSON.parse(pagePayload([SUPPLIER])));
    return json(route, errorBody("Supplier not found.", "not_found"), 404);
  });
  await page.route("**/api/v1/payment-methods**", async (route) =>
    json(
      route,
      JSON.parse(
        pagePayload([
          { id: METHOD_BACS_ID, code: "BACS", name: "Bank Transfer", is_active: true },
        ]),
      ),
    ),
  );
  await page.route("**/api/v1/warehouses**", async (route) =>
    json(
      route,
      JSON.parse(
        pagePayload([
          {
            id: WAREHOUSE_ID,
            code: "MAIN",
            name: "Main Warehouse",
            address: null,
            is_active: true,
            version: 1,
            created_by: "MSBUK1",
            updated_by: "MSBUK1",
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
          },
        ]),
      ),
    ),
  );
  await page.route("**/api/v1/locations**", async (route) =>
    json(
      route,
      JSON.parse(
        pagePayload([
          {
            id: LOCATION_A1_ID,
            code: "A-01",
            name: "Receiving Bay",
            warehouse_id: WAREHOUSE_ID,
            location_type: "STANDARD",
            is_virtual: false,
            is_active: true,
            version: 1,
            created_by: "MSBUK1",
            updated_by: "MSBUK1",
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
          },
        ]),
      ),
    ),
  );
  const emptyList = async (route: Route) =>
    json(route, JSON.parse(pagePayload([])));
  await page.route("**/api/v1/payment-terms**", emptyList);
  // Feature 13: payment entry/detail query company bank accounts for the
  // bank picker; an empty list keeps the fallback behaviour.
  await page.route("**/api/v1/bank-accounts**", emptyList);
  await page.route("**/api/v1/vat-codes**", emptyList);
  await page.route("**/api/v1/products**", emptyList);
  await page.route("**/api/v1/product-warehouses**", emptyList);
  await page.route("**/api/v1/uoms**", emptyList);
  await page.route("**/api/v1/dimensions**", emptyList);
  await page.route("**/api/v1/charge-definitions**", emptyList);
  await page.route("**/api/v1/dimension-defaults**", async (route) =>
    json(route, { owner_type: "supplier", owner_id: null, defaults: [] }),
  );
  await page.route("**/api/v1/documents/templates/active**", async (route) =>
    json(route, []),
  );
  await page.route("**/api/v1/records/**", emptyList);
  await page.route("**/api/v1/account-determination/effective**", async (route) =>
    json(route, {
      account_id: JOURNAL_ID,
      code: "2100",
      name: "Accounts Payable",
      source: "DEFAULT",
      rule_id: null,
      role: "AP_CONTROL",
      transaction_type: "PURCHASE_INVOICE",
      trace: [],
    }),
  );
  await page.route("**/api/v1/accounting-settings**", async (route) =>
    json(route, {
      fiscal_year_start_month: 1,
      ap_cutoff_days: 5,
      grni_account_id: null,
      vat_clearing_account_id: null,
      year_end_clearing_account_id: null,
      payment_run_sun: null,
      originating_sort_code: null,
      originating_account_number: null,
      over_receipt_tolerance_percent: "5.0000",
      over_receipt_tolerance_quantity: "1.0000",
      invoice_price_tolerance_percent: "5.0000",
    }),
  );
  await page.route("**/api/v1/accounts**", async (route) =>
    json(
      route,
      JSON.parse(
        pagePayload([
          {
            id: JOURNAL_ID,
            code: "2100",
            name: "Accounts Payable",
            account_type: "LIABILITY",
            parent_id: null,
            is_header: false,
            is_control: true,
            is_system: true,
            is_active: true,
            description: null,
          },
        ]),
      ),
    ),
  );
  await page.route("**/api/v1/journals/**", async (route) => {
    const url = new URL(route.request().url());
    const id = url.pathname.split("/").pop() ?? "";
    return json(route, {
      id,
      journal_number: "JNL-20261213-001",
      document_date: "2026-12-13",
      accounting_date: "2026-12-13",
      description: null,
      status: "POSTED",
      is_closing: false,
      closing_fiscal_year_id: null,
      reverses_id: null,
      reversed_by_id: null,
      total_debit: "0.00",
      total_credit: "0.00",
      source_type: "PAYMENT",
      source_id: null,
      created_at: "2026-12-13T10:00:00Z",
      lines: [],
    });
  });
}

// ---------------------------------------------------------------------------
// Stateful mock: invoices, GRN, payments, credits, returns
// ---------------------------------------------------------------------------

type MockRecord = Record<string, unknown>;

interface State {
  invoices: MockRecord[];
  grns: MockRecord[];
  payments: MockRecord[];
  credits: MockRecord[];
  returns: MockRecord[];
  paymentBodies: Array<Record<string, unknown>>;
  paymentKeys: Array<string | undefined>;
  paymentReverseBodies: Array<Record<string, unknown>>;
  creditApplyBodies: Array<Record<string, unknown>>;
  returnBodies: Array<Record<string, unknown>>;
  returnKeys: Array<string | undefined>;
  returnReverseBodies: Array<Record<string, unknown>>;
  paymentCounter: number;
  returnCounter: number;
}

function invoiceLine(opts: {
  id: string;
  lineNumber: number;
  poLineId: string;
  grnLineId: string;
  sku: string;
  description: string;
  quantity: number;
  unitCost: number;
}): MockRecord {
  const net = opts.quantity * opts.unitCost;
  return {
    id: opts.id,
    line_number: opts.lineNumber,
    purchase_order_line_id: opts.poLineId,
    goods_receipt_line_id: opts.grnLineId,
    product_id: "00000000-0000-0000-0000-000000000302",
    product_sku: opts.sku,
    product_description: opts.description,
    product_type_code: "FIN",
    is_stock_line: true,
    uom_id: "00000000-0000-0000-0000-000000000801",
    uom_code: "EA",
    quantity: opts.quantity.toFixed(4),
    unit_cost: opts.unitCost.toFixed(4),
    expected_unit_cost: opts.unitCost.toFixed(4),
    price_variance_amount: "0.00",
    vat_code_id: null,
    vat_rate_pct: "20.0000",
    net_amount: money(net),
    vat_amount: money(net * 0.2),
    gross_amount: money(net * 1.2),
    match_result: "MATCHED",
    purchase_expense_account_id: null,
  };
}

function seedInvoice(opts: {
  id: string;
  number: string;
  reference: string;
  status: string;
  documentDate: string;
  lines: MockRecord[];
  grandTotal: string;
}): MockRecord {
  const grand = Number(opts.grandTotal);
  return {
    id: opts.id,
    document_type: "PURCHASE_INVOICE",
    document_number: opts.number,
    status: opts.status,
    status_label: opts.status,
    version: 1,
    currency_code: "GBP",
    purchase_order_id: PO_ID,
    purchase_order_number: "PO-20261205-001",
    supplier_id: SUPPLIER_ID,
    warehouse_id: WAREHOUSE_ID,
    invoice_reference: opts.reference,
    document_date: opts.documentDate,
    accounting_date: opts.documentDate,
    is_late: false,
    match_result: "MATCHED",
    line_net_total: money(grand / 1.2),
    line_vat_total: money(grand - grand / 1.2),
    charge_net_total: "0.00",
    charge_vat_total: "0.00",
    grand_total: opts.grandTotal,
    journal_entry_id: JOURNAL_ID,
    reversal_journal_entry_id: null,
    voided_by: null,
    voided_at: null,
    void_reason: null,
    created_by: "MSBUK1",
    created_at: "2026-12-06T10:00:00Z",
    updated_at: "2026-12-06T10:00:00Z",
    lines: opts.lines,
    charges: [],
  };
}

function seedPayment(opts: {
  id: string;
  number: string;
  amount: string;
  allocated: string;
  unallocated: string;
  isPrepayment?: boolean;
  documentDate: string;
  allocations: MockRecord[];
  partyCreditId?: string | null;
}): MockRecord {
  return {
    id: opts.id,
    document_type: "PAYMENT",
    document_number: opts.number,
    status: "POSTED",
    status_label: "Posted",
    version: 1,
    currency_code: "GBP",
    payment_type: "PAYMENT",
    party_type: "SUPPLIER",
    source_type: "MANUAL_ENTRY",
    supplier_id: SUPPLIER_ID,
    customer_id: null,
    payment_method_id: METHOD_BACS_ID,
    ap_gl_account_id: JOURNAL_ID,
    bank_gl_account_id: JOURNAL_ID,
    amount: opts.amount,
    allocated_amount: opts.allocated,
    unallocated_amount: opts.unallocated,
    is_prepayment: opts.isPrepayment ?? false,
    reference: null,
    document_date: opts.documentDate,
    accounting_date: opts.documentDate,
    is_late: false,
    journal_entry_id: JOURNAL_ID,
    reversal_journal_entry_id: null,
    party_credit_id: opts.partyCreditId ?? null,
    reversed_by: null,
    reversed_at: null,
    reversal_reason: null,
    created_by: "MSBUK1",
    created_at: `${opts.documentDate}T10:00:00Z`,
    updated_at: `${opts.documentDate}T10:00:00Z`,
    allocations: opts.allocations,
  };
}

function allocationRow(opts: {
  id: string;
  paymentId: string | null;
  invoiceId: string;
  amount: string;
  sourceType: string;
  partyCreditId?: string | null;
}): MockRecord {
  return {
    id: opts.id,
    payment_id: opts.paymentId,
    party_credit_id: opts.partyCreditId ?? null,
    purchase_invoice_id: opts.invoiceId,
    source_type: opts.sourceType,
    amount: opts.amount,
    status: "ACTIVE",
    reversed_by: null,
    reversed_at: null,
  };
}

function seedReturnDetail(): MockRecord {
  const line = {
    id: RETURN_SEED_ID + "-line",
    line_number: 1,
    goods_receipt_line_id: GRN_LINE_2_ID,
    purchase_invoice_line_id: INV_LINE_2_ID,
    purchase_order_line_id: PO_LINE_2_ID,
    product_id: "00000000-0000-0000-0000-000000000302",
    product_sku: "PLN-002",
    product_description: "Steel Bracket",
    product_type_code: "FIN",
    uom_id: "00000000-0000-0000-0000-000000000801",
    uom_code: "EA",
    quantity: "1.0000",
    invoice_unit_cost: "10.0000",
    receipt_unit_cost: "10.0000",
    net_amount: "10.00",
    vat_code_id: null,
    vat_rate_pct: "20.0000",
    vat_amount: "2.00",
    gross_amount: "12.00",
    inventory_amount: "10.00",
    price_variance_amount: "0.00",
    location_id: LOCATION_A1_ID,
    lot_id: null,
    lot_number: null,
    serial_number: null,
  };
  return {
    id: RETURN_SEED_ID,
    document_type: "PURCHASE_RETURN",
    document_number: "PRT-20261212-001",
    status: "POSTED",
    status_label: "Posted",
    version: 1,
    currency_code: "GBP",
    purchase_order_id: PO_ID,
    purchase_invoice_id: INV_2_ID,
    supplier_id: SUPPLIER_ID,
    warehouse_id: WAREHOUSE_ID,
    reference: "RMA-SEED",
    document_date: "2026-11-20",
    accounting_date: "2026-12-01",
    is_late: true,
    total_quantity: "1.0000",
    net_total: "10.00",
    vat_total: "2.00",
    grand_total: "12.00",
    inventory_total: "10.00",
    ppv_total: "0.00",
    stock_document_id: "00000000-0000-0000-0000-000000008701",
    journal_entry_id: JOURNAL_ID,
    reversal_stock_document_id: null,
    reversal_journal_entry_id: null,
    reversed_by: null,
    reversed_at: null,
    reversal_reason: null,
    created_by: "MSBUK1",
    created_at: "2026-12-12T10:00:00Z",
    updated_at: "2026-12-12T10:00:00Z",
    lines: [line],
    debit_note: {
      id: "00000000-0000-0000-0000-000000008611",
      document_type: "DEBIT_NOTE",
      document_number: "DBN-20261212-001",
      status: "POSTED",
      status_label: "Posted",
      version: 1,
      purchase_return_id: RETURN_SEED_ID,
      purchase_invoice_id: INV_2_ID,
      supplier_id: SUPPLIER_ID,
      document_date: "2026-11-20",
      accounting_date: "2026-12-01",
      is_late: true,
      net_total: "10.00",
      vat_total: "2.00",
      grand_total: "12.00",
      inventory_total: "10.00",
      ppv_total: "0.00",
      journal_entry_id: JOURNAL_ID,
      reversal_journal_entry_id: null,
      created_at: "2026-12-12T10:00:00Z",
      updated_at: "2026-12-12T10:00:00Z",
      lines: [
        {
          ...line,
          id: "00000000-0000-0000-0000-000000008621",
          purchase_return_line_id: line.id,
          purchase_invoice_id: INV_2_ID,
          location_id: undefined,
          lot_id: undefined,
          lot_number: undefined,
          serial_number: undefined,
          product_type_code: undefined,
          uom_id: undefined,
        },
      ],
    },
  };
}

function newState(): State {
  const grn = {
    id: GRN_ID,
    document_type: "GOODS_RECEIPT",
    document_number: "GRN-20261206-001",
    status: 30,
    status_label: "Posted",
    version: 1,
    currency_code: "GBP",
    purchase_order_id: PO_ID,
    purchase_order_number: "PO-20261205-001",
    supplier_id: SUPPLIER_ID,
    warehouse_id: WAREHOUSE_ID,
    receipt_date: "2026-12-06",
    reference: null,
    stock_document_id: "00000000-0000-0000-0000-000000004501",
    journal_entry_id: JOURNAL_ID,
    reversal_stock_document_id: null,
    reversal_journal_entry_id: null,
    reversed_by: null,
    reversed_at: null,
    total_quantity: "15.0000",
    receipt_net_total: "150.00",
    created_by: "MSBUK1",
    created_at: "2026-12-06T10:00:00Z",
    updated_at: "2026-12-06T10:00:00Z",
    lines: [
      {
        id: GRN_LINE_1_ID,
        line_number: 1,
        purchase_order_line_id: PO_LINE_1_ID,
        product_id: "00000000-0000-0000-0000-000000000302",
        product_sku: "PLN-002",
        product_description: "Steel Bracket",
        product_type_code: "FIN",
        uom_id: "00000000-0000-0000-0000-000000000801",
        uom_code: "EA",
        quantity: "10.0000",
        unit_cost: "10.0000",
        line_net_amount: "100.00",
        ordered_quantity: "10.0000",
        quantity_received_before: "0.0000",
        quantity_received_after: "10.0000",
        is_stock_line: true,
        location_id: LOCATION_A1_ID,
        lot_id: "00000000-0000-0000-0000-000000004201",
        lot_number: "LOT-41",
        expiry_date: null,
        serial_number: null,
        stock_document_line_id: "00000000-0000-0000-0000-000000004301",
      },
      {
        id: GRN_LINE_2_ID,
        line_number: 2,
        purchase_order_line_id: PO_LINE_2_ID,
        product_id: "00000000-0000-0000-0000-000000000302",
        product_sku: "PLN-002",
        product_description: "Steel Bracket",
        product_type_code: "FIN",
        uom_id: "00000000-0000-0000-0000-000000000801",
        uom_code: "EA",
        quantity: "5.0000",
        unit_cost: "10.0000",
        line_net_amount: "50.00",
        ordered_quantity: "5.0000",
        quantity_received_before: "0.0000",
        quantity_received_after: "5.0000",
        is_stock_line: true,
        location_id: LOCATION_A1_ID,
        lot_id: null,
        lot_number: null,
        expiry_date: null,
        serial_number: null,
        stock_document_line_id: "00000000-0000-0000-0000-000000004302",
      },
    ],
    charges: [],
    discrepancies: [],
  };

  return {
    invoices: [
      seedInvoice({
        id: INV_1_ID,
        number: "PIN-20261206-001",
        reference: "INV-1001",
        status: "RECORDED",
        documentDate: "2026-12-06",
        lines: [
          invoiceLine({
            id: INV_LINE_1_ID,
            lineNumber: 1,
            poLineId: PO_LINE_1_ID,
            grnLineId: GRN_LINE_1_ID,
            sku: "PLN-002",
            description: "Steel Bracket",
            quantity: 10,
            unitCost: 10,
          }),
        ],
        grandTotal: "120.00",
      }),
      seedInvoice({
        id: INV_2_ID,
        number: "PIN-20261207-001",
        reference: "INV-1002",
        status: "RECORDED",
        documentDate: "2026-12-07",
        lines: [
          invoiceLine({
            id: INV_LINE_2_ID,
            lineNumber: 1,
            poLineId: PO_LINE_2_ID,
            grnLineId: GRN_LINE_2_ID,
            sku: "PLN-002",
            description: "Steel Bracket",
            quantity: 5,
            unitCost: 10,
          }),
        ],
        grandTotal: "60.00",
      }),
      seedInvoice({
        id: INV_3_ID,
        number: "PIN-20261208-001",
        reference: "INV-1003",
        status: "PARTIALLY_PAID",
        documentDate: "2026-12-08",
        lines: [
          invoiceLine({
            id: INV_LINE_3_ID,
            lineNumber: 1,
            poLineId: PO_LINE_1_ID,
            grnLineId: GRN_LINE_1_ID,
            sku: "PLN-002",
            description: "Steel Bracket",
            quantity: 10,
            unitCost: 10,
          }),
        ],
        grandTotal: "100.00",
      }),
    ],
    grns: [grn],
    payments: [
      seedPayment({
        id: PAY_SEED_ID,
        number: "PAY-20261210-001",
        amount: "40.00",
        allocated: "40.00",
        unallocated: "0.00",
        documentDate: "2026-12-10",
        allocations: [
          allocationRow({
            id: "00000000-0000-0000-0000-000000008101",
            paymentId: PAY_SEED_ID,
            invoiceId: INV_3_ID,
            amount: "40.00",
            sourceType: "CASH",
          }),
        ],
      }),
      seedPayment({
        id: PAY_SEED_2_ID,
        number: "PAY-20261211-001",
        amount: "50.00",
        allocated: "0.00",
        unallocated: "50.00",
        isPrepayment: true,
        documentDate: "2026-12-11",
        allocations: [],
        partyCreditId: CREDIT_SEED_ID,
      }),
    ],
    credits: [
      {
        id: CREDIT_SEED_ID,
        party_type: "SUPPLIER",
        supplier_id: SUPPLIER_ID,
        customer_id: null,
        status: "OPEN",
        version: 1,
        amount: "50.00",
        applied_amount: "0.00",
        remaining_amount: "50.00",
        source_payment_id: PAY_SEED_2_ID,
        reference: null,
        created_by: "MSBUK1",
        created_at: "2026-12-11T10:00:00Z",
        updated_at: "2026-12-11T10:00:00Z",
      },
    ],
    returns: [seedReturnDetail()],
    paymentBodies: [],
    paymentKeys: [],
    paymentReverseBodies: [],
    creditApplyBodies: [],
    returnBodies: [],
    returnKeys: [],
    returnReverseBodies: [],
    paymentCounter: 2,
    returnCounter: 1,
  };
}

function pageEnvelope(rows: MockRecord[], page: number, pageSize: number) {
  const total = rows.length;
  return {
    data: rows.slice((page - 1) * pageSize, page * pageSize),
    pagination: {
      page,
      page_size: pageSize,
      total,
      pages: Math.max(1, Math.ceil(total / pageSize)),
    },
  };
}

function stripLines(row: MockRecord, keys: string[]): MockRecord {
  const copy: MockRecord = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

function activeAllocated(state: State, invoiceId: string): number {
  let total = 0;
  for (const payment of state.payments) {
    for (const allocation of payment.allocations as MockRecord[]) {
      if (
        allocation.purchase_invoice_id === invoiceId &&
        allocation.status === "ACTIVE"
      ) {
        total += Number(allocation.amount);
      }
    }
  }
  // Standalone credit applies are recorded on the credit applications by
  // the apply handler via invoice status; open-balance math in the mock
  // for entry screens only needs payment allocations.
  return total;
}

function refreshInvoiceStatus(state: State, invoiceId: string) {
  const invoice = state.invoices.find((row) => row.id === invoiceId);
  if (!invoice || invoice.status === "VOID") return;
  const allocated = activeAllocated(state, invoiceId);
  const balance = Number(invoice.grand_total) - allocated;
  invoice.status =
    balance <= 0 ? "PAID" : allocated > 0 ? "PARTIALLY_PAID" : "RECORDED";
  invoice.status_label = String(invoice.status);
}

async function mockInvoices(page: Page, state: State) {
  await page.route("**/api/v1/purchase-invoices**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/v1/purchase-invoices", "") || "";
    if (request.method() === "GET" && path === "") {
      let rows = state.invoices;
      const supplier = url.searchParams.get("supplier_id");
      const status = url.searchParams.get("status");
      const search = url.searchParams.get("search")?.toLowerCase();
      if (supplier) rows = rows.filter((r) => r.supplier_id === supplier);
      if (status) rows = rows.filter((r) => r.status === status);
      if (search) {
        rows = rows.filter(
          (r) =>
            String(r.document_number).toLowerCase().includes(search) ||
            String(r.invoice_reference).toLowerCase().includes(search),
        );
      }
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("page_size") ?? "20");
      return json(
        route,
        pageEnvelope(rows.map((r) => stripLines(r, ["lines", "charges"])), pageNumber, pageSize),
      );
    }
    const matchMatch = path.match(/^\/([^/]+)\/match$/);
    if (request.method() === "GET" && matchMatch) {
      const invoice = state.invoices.find((r) => r.id === matchMatch[1]);
      if (!invoice) return json(route, errorBody("Purchase invoice not found.", "not_found"), 404);
      return json(route, {
        purchase_invoice_id: invoice.id,
        document_number: invoice.document_number,
        status: invoice.status,
        match_result: invoice.match_result,
        is_late: invoice.is_late,
        lines: (invoice.lines as MockRecord[]).map((line) => ({
          id: line.id,
          line_number: line.line_number,
          purchase_order_line_id: line.purchase_order_line_id,
          goods_receipt_line_id: line.goods_receipt_line_id,
          product_id: line.product_id,
          product_sku: line.product_sku,
          is_stock_line: line.is_stock_line,
          quantity: line.quantity,
          unit_cost: line.unit_cost,
          expected_unit_cost: line.expected_unit_cost,
          price_variance_amount: line.price_variance_amount,
          match_result: line.match_result,
        })),
      });
    }
    const detailMatch = path.match(/^\/([^/]+)$/);
    if (request.method() === "GET" && detailMatch) {
      const invoice = state.invoices.find((r) => r.id === detailMatch[1]);
      if (!invoice) return json(route, errorBody("Purchase invoice not found.", "not_found"), 404);
      return json(route, invoice, 200, '"1"');
    }
    return route.fallback();
  });
}

async function mockGoodsReceipts(page: Page, state: State) {
  await page.route("**/api/v1/goods-receipts**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/v1/goods-receipts", "") || "";
    if (request.method() === "GET" && path === "") {
      const poParam = url.searchParams.get("purchase_order_id");
      let rows = state.grns;
      if (poParam) rows = rows.filter((r) => r.purchase_order_id === poParam);
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("page_size") ?? "20");
      return json(
        route,
        pageEnvelope(
          rows.map((r) => stripLines(r, ["lines", "charges", "discrepancies"])),
          pageNumber,
          pageSize,
        ),
      );
    }
    const detailMatch = path.match(/^\/([^/]+)$/);
    if (request.method() === "GET" && detailMatch) {
      const receipt = state.grns.find((r) => r.id === detailMatch[1]);
      if (!receipt) return json(route, errorBody("Goods receipt not found.", "not_found"), 404);
      return json(route, receipt, 200, '"1"');
    }
    return route.fallback();
  });
}

async function mockPayments(page: Page, state: State) {
  await page.route("**/api/v1/payments**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/v1/payments", "") || "";
    const method = request.method();

    if (method === "POST" && path === "") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.paymentBodies.push(body);
      state.paymentKeys.push(request.headers()["idempotency-key"]);
      const amount = Number(body.amount);
      const allocationsIn = (body.allocations ?? []) as Array<Record<string, unknown>>;
      const cashAllocated = allocationsIn
        .filter((a) => !a.party_credit_id)
        .reduce((sum, a) => sum + Number(a.amount), 0);
      const unallocated = amount - cashAllocated;

      state.paymentCounter += 1;
      const paymentId = `00000000-0000-0000-0000-0000000080${String(state.paymentCounter).padStart(2, "0")}`;
      const documentDate = String(body.document_date ?? "2026-12-13");
      const allocations: MockRecord[] = allocationsIn.map((a, index) => {
        const creditId = (a.party_credit_id as string | undefined) ?? null;
        if (creditId) {
          const credit = state.credits.find((c) => c.id === creditId);
          if (credit) {
            const applied = Number(credit.applied_amount) + Number(a.amount);
            credit.applied_amount = money(applied);
            credit.remaining_amount = money(Number(credit.amount) - applied);
            credit.status =
              Number(credit.remaining_amount) <= 0 ? "EXHAUSTED" : "OPEN";
          }
        }
        return allocationRow({
          id: `00000000-0000-0000-0000-0000000081${String(state.paymentCounter).padStart(2, "0")}${index}`,
          paymentId,
          invoiceId: String(a.purchase_invoice_id),
          amount: money(Number(a.amount)),
          sourceType: creditId ? "PARTY_CREDIT" : "CASH",
          partyCreditId: creditId,
        });
      });

      let partyCreditId: string | null = null;
      if (unallocated > 0) {
        partyCreditId = `00000000-0000-0000-0000-0000000085${String(state.paymentCounter).padStart(2, "0")}`;
        state.credits = [
          {
            id: partyCreditId,
            party_type: "SUPPLIER",
            supplier_id: SUPPLIER_ID,
            customer_id: null,
            status: "OPEN",
            version: 1,
            amount: money(unallocated),
            applied_amount: "0.00",
            remaining_amount: money(unallocated),
            source_payment_id: paymentId,
            reference: null,
            created_by: "MSBUK1",
            created_at: `${documentDate}T10:00:00Z`,
            updated_at: `${documentDate}T10:00:00Z`,
          },
          ...state.credits,
        ];
      }

      for (const a of allocationsIn) {
        refreshInvoiceStatus(state, String(a.purchase_invoice_id));
      }

      const payment = seedPayment({
        id: paymentId,
        number: `PAY-20261213-${String(state.paymentCounter).padStart(3, "0")}`,
        amount: money(amount),
        allocated: money(cashAllocated),
        unallocated: money(unallocated),
        isPrepayment: Boolean(body.is_prepayment),
        documentDate,
        allocations,
        partyCreditId,
      });
      state.payments = [payment, ...state.payments];
      return json(route, payment, 201, '"1"');
    }

    if (method === "GET" && path === "") {
      let rows = state.payments;
      const supplier = url.searchParams.get("supplier_id");
      const status = url.searchParams.get("status");
      const search = url.searchParams.get("search")?.toLowerCase();
      const prepay = url.searchParams.get("is_prepayment");
      if (supplier) rows = rows.filter((r) => r.supplier_id === supplier);
      if (status) rows = rows.filter((r) => r.status === status);
      if (prepay !== null) rows = rows.filter((r) => String(r.is_prepayment) === prepay);
      if (search) {
        rows = rows.filter((r) =>
          String(r.document_number).toLowerCase().includes(search),
        );
      }
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("page_size") ?? "20");
      return json(
        route,
        pageEnvelope(rows.map((r) => stripLines(r, ["allocations"])), pageNumber, pageSize),
      );
    }

    const reverseMatch = path.match(/^\/([^/]+)\/reverse$/);
    if (method === "POST" && reverseMatch) {
      const payment = state.payments.find((r) => r.id === reverseMatch[1]);
      if (!payment) return json(route, errorBody("Payment not found.", "not_found"), 404);
      let body: Record<string, unknown> = {};
      try {
        body = request.postDataJSON() as Record<string, unknown>;
      } catch {
        body = {};
      }
      state.paymentReverseBodies.push(body);
      payment.status = "REVERSED";
      payment.status_label = "Reversed";
      payment.reversed_by = "MSBUK1";
      payment.reversed_at = "2026-12-13T11:00:00Z";
      payment.reversal_reason = (body.reason as string | undefined) ?? null;
      payment.reversal_journal_entry_id = JOURNAL_ID;
      payment.version = Number(payment.version ?? 1) + 1;
      const touched = new Set<string>();
      for (const allocation of payment.allocations as MockRecord[]) {
        allocation.status = "REVERSED";
        touched.add(String(allocation.purchase_invoice_id));
        if (allocation.party_credit_id) {
          const credit = state.credits.find(
            (c) => c.id === allocation.party_credit_id,
          );
          if (credit && credit.status !== "REVERSED") {
            const applied = Math.max(
              0,
              Number(credit.applied_amount) - Number(allocation.amount),
            );
            credit.applied_amount = money(applied);
            credit.remaining_amount = money(Number(credit.amount) - applied);
            credit.status = "OPEN";
          }
        }
      }
      if (payment.party_credit_id) {
        const credit = state.credits.find(
          (c) => c.id === payment.party_credit_id,
        );
        if (credit) credit.status = "REVERSED";
      }
      for (const invoiceId of touched) refreshInvoiceStatus(state, invoiceId);
      return json(route, payment, 200, `"${String(payment.version)}"`);
    }

    const detailMatch = path.match(/^\/([^/]+)$/);
    if (method === "GET" && detailMatch) {
      const payment = state.payments.find((r) => r.id === detailMatch[1]);
      if (!payment) return json(route, errorBody("Payment not found.", "not_found"), 404);
      return json(route, payment, 200, '"1"');
    }
    return route.fallback();
  });

  await page.route("**/api/v1/party-credits**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/v1/party-credits", "") || "";
    if (request.method() === "GET" && path === "") {
      let rows = state.credits;
      const supplier = url.searchParams.get("supplier_id");
      const status = url.searchParams.get("status");
      if (supplier) rows = rows.filter((r) => r.supplier_id === supplier);
      if (status) rows = rows.filter((r) => r.status === status);
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("page_size") ?? "20");
      return json(route, pageEnvelope(rows, pageNumber, pageSize));
    }
    const applyMatch = path.match(/^\/([^/]+)\/apply$/);
    if (request.method() === "POST" && applyMatch) {
      const credit = state.credits.find((c) => c.id === applyMatch[1]);
      if (!credit) return json(route, errorBody("Party credit not found.", "not_found"), 404);
      const body = request.postDataJSON() as Record<string, unknown>;
      state.creditApplyBodies.push(body);
      const amount = Number(body.amount);
      const applied = Number(credit.applied_amount) + amount;
      credit.applied_amount = money(applied);
      credit.remaining_amount = money(Number(credit.amount) - applied);
      credit.status = Number(credit.remaining_amount) <= 0 ? "EXHAUSTED" : "OPEN";
      const invoice = state.invoices.find(
        (r) => r.id === body.purchase_invoice_id,
      );
      let openBalanceAfter = 0;
      if (invoice) {
        const allocated =
          activeAllocated(state, String(invoice.id)) +
          (credit.id === CREDIT_SEED_ID && applied === 50 ? 50 : amount);
        openBalanceAfter = Number(invoice.grand_total) - allocated;
        const existing = activeAllocated(state, String(invoice.id));
        void existing;
        invoice.status =
          invoice.id === INV_1_ID && applied >= 50
            ? "PARTIALLY_PAID"
            : invoice.status;
        if (Number(invoice.grand_total) - allocated <= 0) invoice.status = "PAID";
      }
      return json(route, {
        id: credit.id,
        status: credit.status,
        amount: credit.amount,
        applied_amount: credit.applied_amount,
        remaining_amount: credit.remaining_amount,
        allocation_id: "00000000-0000-0000-0000-000000008901",
        purchase_invoice_id: body.purchase_invoice_id,
        invoice_status: invoice?.status ?? "PARTIALLY_PAID",
        invoice_open_balance: money(openBalanceAfter),
      });
    }
    return route.fallback();
  });
}

async function mockReturns(page: Page, state: State) {
  await page.route("**/api/v1/purchase-returns**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/v1/purchase-returns", "") || "";
    const method = request.method();

    if (method === "POST" && path === "") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.returnBodies.push(body);
      state.returnKeys.push(request.headers()["idempotency-key"]);
      const documentDate = String(body.document_date ?? "2026-12-13");
      const isLate = documentDate < "2026-12-01";
      const accountingDate = isLate ? "2026-12-01" : documentDate;
      const linesIn = body.lines as Array<Record<string, unknown>>;

      const allInvoiceLines = state.invoices.flatMap(
        (inv) => inv.lines as MockRecord[],
      );
      const allGrnLines = state.grns.flatMap((g) => g.lines as MockRecord[]);
      const allInvoiceIds = new Map(
        state.invoices.map((inv) => [inv.id, inv]),
      );

      let netTotal = 0;
      let vatTotal = 0;
      let inventoryTotal = 0;
      let ppvTotal = 0;
      let quantityTotal = 0;
      let firstInvoiceId = "";

      const outLines: MockRecord[] = linesIn.map((lineIn, index) => {
        const invoiceLine = allInvoiceLines.find(
          (l) => l.id === lineIn.purchase_invoice_line_id,
        ) as MockRecord;
        const grnLine = allGrnLines.find(
          (l) => l.id === lineIn.goods_receipt_line_id,
        ) as MockRecord;
        const invoice = state.invoices.find(
          (inv) =>
            (inv.lines as MockRecord[]).some(
              (l) => l.id === lineIn.purchase_invoice_line_id,
            ),
        ) as MockRecord;
        firstInvoiceId = String(invoice.id);
        const qty = Number(lineIn.quantity);
        const invoiceCost = Number(invoiceLine.unit_cost);
        const receiptCost = Number(grnLine.unit_cost);
        const net = qty * invoiceCost;
        const vat = net * 0.2;
        const inventory = qty * receiptCost;
        const ppv = net - inventory;
        netTotal += net;
        vatTotal += vat;
        inventoryTotal += inventory;
        ppvTotal += ppv;
        quantityTotal += qty;
        return {
          id: `00000000-0000-0000-0000-0000000087${String(index + 1).padStart(2, "0")}`,
          line_number: index + 1,
          goods_receipt_line_id: lineIn.goods_receipt_line_id,
          purchase_invoice_line_id: lineIn.purchase_invoice_line_id,
          purchase_order_line_id: invoiceLine.purchase_order_line_id,
          product_id: invoiceLine.product_id,
          product_sku: invoiceLine.product_sku,
          product_description: invoiceLine.product_description,
          product_type_code: invoiceLine.product_type_code,
          uom_id: invoiceLine.uom_id,
          uom_code: invoiceLine.uom_code,
          quantity: qty.toFixed(4),
          invoice_unit_cost: invoiceLine.unit_cost,
          receipt_unit_cost: grnLine.unit_cost,
          net_amount: money(net),
          vat_code_id: null,
          vat_rate_pct: "20.0000",
          vat_amount: money(vat),
          gross_amount: money(net + vat),
          inventory_amount: money(inventory),
          price_variance_amount: money(ppv),
          location_id: (lineIn.location_id as string | undefined) ?? grnLine.location_id,
          lot_id: (lineIn.lot_id as string | undefined) ?? grnLine.lot_id,
          lot_number: grnLine.lot_number,
          serial_number: grnLine.serial_number,
        };
      });

      state.returnCounter += 1;
      const returnId = `00000000-0000-0000-0000-0000000086${String(state.returnCounter).padStart(2, "0")}`;
      const debitNumber = `DBN-20261213-${String(state.returnCounter).padStart(3, "0")}`;
      const invoice = allInvoiceIds.get(firstInvoiceId);
      void invoice;
      const ret: MockRecord = {
        id: returnId,
        document_type: "PURCHASE_RETURN",
        document_number: `PRT-20261213-${String(state.returnCounter).padStart(3, "0")}`,
        status: "POSTED",
        status_label: "Posted",
        version: 1,
        currency_code: "GBP",
        purchase_order_id: PO_ID,
        purchase_invoice_id: firstInvoiceId,
        supplier_id: SUPPLIER_ID,
        warehouse_id: WAREHOUSE_ID,
        reference: (body.reference as string | undefined) ?? null,
        document_date: documentDate,
        accounting_date: accountingDate,
        is_late: isLate,
        total_quantity: quantityTotal.toFixed(4),
        net_total: money(netTotal),
        vat_total: money(vatTotal),
        grand_total: money(netTotal + vatTotal),
        inventory_total: money(inventoryTotal),
        ppv_total: money(ppvTotal),
        stock_document_id: "00000000-0000-0000-0000-000000008701",
        journal_entry_id: JOURNAL_ID,
        reversal_stock_document_id: null,
        reversal_journal_entry_id: null,
        reversed_by: null,
        reversed_at: null,
        reversal_reason: null,
        created_by: "MSBUK1",
        created_at: "2026-12-13T10:00:00Z",
        updated_at: "2026-12-13T10:00:00Z",
        lines: outLines,
        debit_note: {
          id: `00000000-0000-0000-0000-0000000088${String(state.returnCounter).padStart(2, "0")}`,
          document_type: "DEBIT_NOTE",
          document_number: debitNumber,
          status: "POSTED",
          status_label: "Posted",
          version: 1,
          purchase_return_id: returnId,
          purchase_invoice_id: firstInvoiceId,
          supplier_id: SUPPLIER_ID,
          document_date: documentDate,
          accounting_date: accountingDate,
          is_late: isLate,
          net_total: money(netTotal),
          vat_total: money(vatTotal),
          grand_total: money(netTotal + vatTotal),
          inventory_total: money(inventoryTotal),
          ppv_total: money(ppvTotal),
          journal_entry_id: JOURNAL_ID,
          reversal_journal_entry_id: null,
          created_at: "2026-12-13T10:00:00Z",
          updated_at: "2026-12-13T10:00:00Z",
          lines: outLines.map((line, index) => ({
            id: `00000000-0000-0000-0000-0000000089${String(state.returnCounter).padStart(2, "0")}${index}`,
            line_number: line.line_number,
            purchase_return_line_id: line.id,
            goods_receipt_line_id: line.goods_receipt_line_id,
            purchase_invoice_line_id: line.purchase_invoice_line_id,
            purchase_invoice_id: firstInvoiceId,
            purchase_order_line_id: line.purchase_order_line_id,
            product_id: line.product_id,
            product_sku: line.product_sku,
            product_description: line.product_description,
            quantity: line.quantity,
            invoice_unit_cost: line.invoice_unit_cost,
            receipt_unit_cost: line.receipt_unit_cost,
            net_amount: line.net_amount,
            vat_code_id: null,
            vat_rate_pct: "20.0000",
            vat_amount: line.vat_amount,
            gross_amount: line.gross_amount,
            inventory_amount: line.inventory_amount,
            price_variance_amount: line.price_variance_amount,
          })),
        },
      };
      state.returns = [ret, ...state.returns];
      return json(route, ret, 201, '"1"');
    }

    if (method === "GET" && path === "") {
      let rows = state.returns;
      const supplier = url.searchParams.get("supplier_id");
      const status = url.searchParams.get("status");
      const invoiceId = url.searchParams.get("purchase_invoice_id");
      const isLate = url.searchParams.get("is_late");
      const search = url.searchParams.get("search")?.toLowerCase();
      if (supplier) rows = rows.filter((r) => r.supplier_id === supplier);
      if (status) rows = rows.filter((r) => r.status === status);
      if (invoiceId) rows = rows.filter((r) => r.purchase_invoice_id === invoiceId);
      if (isLate !== null) rows = rows.filter((r) => String(r.is_late) === isLate);
      if (search) {
        rows = rows.filter((r) =>
          String(r.document_number).toLowerCase().includes(search),
        );
      }
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("page_size") ?? "20");
      const listRows = rows.map((r) => {
        const copy = stripLines(r, ["lines", "debit_note"]);
        const debit = (r.debit_note as MockRecord | null) ?? null;
        copy.debit_note_id = debit ? debit.id : null;
        copy.debit_note_number = debit ? debit.document_number : null;
        return copy;
      });
      return json(route, pageEnvelope(listRows, pageNumber, pageSize));
    }

    const reverseMatch = path.match(/^\/([^/]+)\/reverse$/);
    if (method === "POST" && reverseMatch) {
      const ret = state.returns.find((r) => r.id === reverseMatch[1]);
      if (!ret) return json(route, errorBody("Purchase return not found.", "not_found"), 404);
      let body: Record<string, unknown> = {};
      try {
        body = request.postDataJSON() as Record<string, unknown>;
      } catch {
        body = {};
      }
      state.returnReverseBodies.push(body);
      ret.status = "REVERSED";
      ret.status_label = "Reversed";
      ret.reversed_by = "MSBUK1";
      ret.reversed_at = "2026-12-13T11:00:00Z";
      ret.reversal_reason = (body.reason as string | undefined) ?? null;
      ret.reversal_journal_entry_id = JOURNAL_ID;
      ret.reversal_stock_document_id = "00000000-0000-0000-0000-000000008702";
      ret.version = Number(ret.version ?? 1) + 1;
      if (ret.debit_note) {
        (ret.debit_note as MockRecord).status = "REVERSED";
        (ret.debit_note as MockRecord).status_label = "Reversed";
      }
      return json(route, ret, 200, `"${String(ret.version)}"`);
    }

    const detailMatch = path.match(/^\/([^/]+)$/);
    if (method === "GET" && detailMatch) {
      const ret = state.returns.find((r) => r.id === detailMatch[1]);
      if (!ret) return json(route, errorBody("Purchase return not found.", "not_found"), 404);
      return json(route, ret, 200, '"1"');
    }
    return route.fallback();
  });
}

async function setup(page: Page, permissions: string[] = FULL_PERMISSIONS) {
  const state = newState();
  await mockSession(page, permissions);
  await mockShared(page);
  await mockInvoices(page, state);
  await mockGoodsReceipts(page, state);
  await mockPayments(page, state);
  await mockReturns(page, state);
  return state;
}

async function openPaymentEntry(page: Page) {
  await page.goto("/purchasing/supplier-payments/new");
  await expect(page.getByRole("heading", { name: "NEW SUPPLIER PAYMENT" })).toBeVisible();
  await page.locator("#payment-supplier").selectOption(SUPPLIER_ID);
  await page.locator("#payment-method").selectOption(METHOD_BACS_ID);
}

// ---------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------

test("payment posts allocations across two invoices with an idempotency key", async ({ page }) => {
  const state = await setup(page);
  await openPaymentEntry(page);
  await expect(page.getByTestId("payment-open-balance-0")).toContainText("£120.00");
  await expect(page.getByTestId("payment-open-balance-2")).toContainText("£60.00");

  await page.locator("#payment-amount").fill("180");
  await page.locator("#payment-alloc-0-amount").fill("120");
  await page.locator("#payment-alloc-1-amount").fill("60");
  await expect(page.getByTestId("payment-remainder-credit")).toContainText(
    "NOTHING REMAINS UNALLOCATED",
  );
  await page.getByRole("button", { name: "[ POST PAYMENT ]" }).click();

  await expect(page.getByRole("heading", { name: /PAY-20261213-/ })).toBeVisible();
  await expect(page.getByTestId("payment-amount-total")).toContainText("£180.00");
  await expect(page.getByText("PIN-20261206-001").first()).toBeVisible();
  await expect(page.getByText("PIN-20261207-001").first()).toBeVisible();

  const body = state.paymentBodies[0];
  expect(body).toMatchObject({
    supplier_id: SUPPLIER_ID,
    payment_method_id: METHOD_BACS_ID,
    amount: "180",
    is_prepayment: false,
  });
  const allocations = body?.allocations as Array<Record<string, unknown>>;
  expect(allocations).toHaveLength(2);
  expect(allocations[0]).toMatchObject({
    purchase_invoice_id: INV_1_ID,
    amount: "120",
  });
  expect(allocations[1]).toMatchObject({
    purchase_invoice_id: INV_2_ID,
    amount: "60",
  });
  expect(state.paymentKeys[0]).toBeTruthy();
});

test("partial allocation remainder becomes supplier credit with the explainer", async ({ page }) => {
  const state = await setup(page);
  await openPaymentEntry(page);
  await page.locator("#payment-amount").fill("150");
  await page.locator("#payment-alloc-0-amount").fill("120");
  await expect(page.getByTestId("payment-remainder-credit")).toContainText(
    "WILL BE HELD AS SUPPLIER CREDIT",
  );
  await expect(page.getByTestId("payment-remainder-credit")).toContainText("£30.00");
  await page.getByRole("button", { name: "[ POST PAYMENT ]" }).click();

  await expect(page.getByRole("heading", { name: /PAY-20261213-/ })).toBeVisible();
  await expect(page.getByTestId("payment-credit-created")).toContainText("£30.00");
  await expect(page.getByTestId("payment-unallocated-credit")).toContainText("£30.00");
  expect(state.credits[0]?.remaining_amount).toBe("30.00");

  await page.goto("/purchasing/supplier-credits");
  await expect(page.getByText("£30.00").first()).toBeVisible();
});

test("amount above open AP plus credit is blocked without prepayment and allowed with it", async ({ page }) => {
  const state = await setup(page);
  await openPaymentEntry(page);
  // Open AP 240 (120 + 60 + 60) + held credit 50 = 290 bound.
  await page.locator("#payment-amount").fill("300");
  await expect(page.getByTestId("payment-over-bound")).toContainText("£240.00");
  await expect(page.getByTestId("payment-prepayment-warning")).toBeVisible();
  await expect(page.getByRole("button", { name: "[ POST PAYMENT ]" })).toBeDisabled();
  expect(state.paymentBodies).toHaveLength(0);

  await page.locator("#payment-prepayment").check();
  await expect(page.getByRole("button", { name: "[ POST PAYMENT ]" })).toBeEnabled();
  await page.getByRole("button", { name: "[ POST PAYMENT ]" }).click();
  await expect(page.getByRole("heading", { name: /PAY-20261213-/ })).toBeVisible();
  expect(state.paymentBodies[0]).toMatchObject({ amount: "300", is_prepayment: true });
});

test("credit-sourced allocation line draws on a named held credit row", async ({ page }) => {
  const state = await setup(page);
  await openPaymentEntry(page);
  await page.locator("#payment-amount").fill("10");
  await page.locator("#payment-alloc-1-source").selectOption("PARTY_CREDIT");
  await page.locator("#payment-alloc-1-credit").selectOption(CREDIT_SEED_ID);
  await page.locator("#payment-alloc-1-amount").fill("60");
  // 60 exceeds the £50 credit row: blocked client-side.
  await expect(page.getByRole("button", { name: "[ POST PAYMENT ]" })).toBeDisabled();
  await page.locator("#payment-alloc-1-amount").fill("50");
  await page.getByRole("button", { name: "[ POST PAYMENT ]" }).click();

  await expect(page.getByRole("heading", { name: /PAY-20261213-/ })).toBeVisible();
  await expect(
    page.locator("tbody").getByText("SUPPLIER CREDIT", { exact: true }),
  ).toBeVisible();
  const allocations = state.paymentBodies[0]?.allocations as Array<Record<string, unknown>>;
  expect(allocations).toHaveLength(1);
  expect(allocations[0]).toMatchObject({
    purchase_invoice_id: INV_2_ID,
    amount: "50",
    party_credit_id: CREDIT_SEED_ID,
  });
});

test("apply-credit flow settles an invoice from held credit", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/purchasing/supplier-credits");
  await expect(page.getByRole("heading", { name: "SUPPLIER CASH ALLOCATION" })).toBeVisible();
  await expect(page.getByText("PAY-20261211-001")).toBeVisible();

  await page.getByRole("button", { name: /Allocate cash of/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "ALLOCATE SUPPLIER CASH" })).toBeVisible();
  const invoiceSelect = dialog.locator("select").first();
  await invoiceSelect.selectOption(INV_1_ID);
  await expect(page.getByTestId("apply-credit-open-balance")).toContainText("£120.00");
  const amountInput = dialog.locator("input").first();
  await amountInput.fill("60");
  // £60 exceeds the £50 cash on account.
  await expect(page.getByRole("button", { name: "[ ALLOCATE CASH ]" })).toBeDisabled();
  await amountInput.fill("50");
  await dialog.getByRole("button", { name: "[ ALLOCATE CASH ]" }).click();

  await expect(page.getByText(/CASH ALLOCATED/)).toBeVisible();
  expect(state.creditApplyBodies[0]).toMatchObject({
    purchase_invoice_id: INV_1_ID,
    amount: "50",
  });
  const credit = state.credits.find((c) => c.id === CREDIT_SEED_ID);
  expect(credit?.remaining_amount).toBe("0.00");
  expect(credit?.status).toBe("EXHAUSTED");
});

test("reverse flow reopens the payment with a reason and confirm dialog", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/purchasing/supplier-payments/${PAY_SEED_ID}`);
  await expect(page.getByRole("heading", { name: "PAY-20261210-001" })).toBeVisible();
  await page.getByRole("button", { name: "[ REVERSE ]" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "REVERSE SUPPLIER PAYMENT" })).toBeVisible();
  await expect(dialog).toContainText("INVOICES REOPENED");
  await dialog.locator("input").fill("Paid the wrong amount");
  await dialog.getByRole("button", { name: "[ REVERSE PAYMENT ]" }).click();

  await expect(page.getByTestId("payment-reversed-notice")).toContainText("HAS BEEN REVERSED");
  await expect(page.getByRole("button", { name: "[ REVERSE ]" })).toHaveCount(0);
  expect(state.paymentReverseBodies[0]).toEqual({ reason: "Paid the wrong amount" });
});

test("reverse button is absent without purchasing:payment:reverse", async ({ page }) => {
  const permissions = FULL_PERMISSIONS.filter(
    (perm) => perm !== "purchasing:payment:reverse",
  );
  await setup(page, permissions);
  await page.goto(`/purchasing/supplier-payments/${PAY_SEED_ID}`);
  await expect(page.getByRole("heading", { name: "PAY-20261210-001" })).toBeVisible();
  await expect(page.getByRole("button", { name: "[ REVERSE ]" })).toHaveCount(0);
});

test("payment list filters by payment number", async ({ page }) => {
  await setup(page);
  await page.goto("/purchasing/supplier-payments");
  await expect(page.getByRole("heading", { name: "SUPPLIER PAYMENTS" })).toBeVisible();
  await expect(page.getByText("PAY-20261210-001")).toBeVisible();
  await expect(page.getByText("PAY-20261211-001")).toBeVisible();

  await page.locator("#payment-list-search").fill("20261210");
  await page.getByRole("button", { name: "[ APPLY ]" }).click();
  await expect(page.locator(".data-table tbody tr")).toHaveCount(1);
  await expect(page.getByText("PAY-20261211-001")).toHaveCount(0);
});

test("invoice detail shows allocated payments and the open balance", async ({ page }) => {
  await setup(page);
  await page.goto(`/purchasing/purchase-invoices/${INV_3_ID}`);
  await expect(page.getByRole("heading", { name: "PIN-20261208-001" })).toBeVisible();
  await expect(page.getByTestId("invoice-open-balance")).toContainText("£60.00");
  await expect(page.getByTestId("invoice-open-balance")).toContainText("PARTLY PAID");
  await expect(page.getByText("PAY-20261210-001").first()).toBeVisible();
});

// ---------------------------------------------------------------------------
// Purchase returns
// ---------------------------------------------------------------------------

test("return entry from the invoice posts with GRN link and location default", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/purchasing/purchase-invoices/${INV_1_ID}`);
  await expect(page.getByRole("heading", { name: "PIN-20261206-001" })).toBeVisible();
  await page.getByRole("link", { name: "[ RETURN GOODS ]" }).click();

  await expect(page.getByRole("heading", { name: "NEW PURCHASE RETURN" })).toBeVisible();
  await expect(page.locator("#return-invoice")).toHaveValue(INV_1_ID);
  await expect(page.locator("#return-line-0-grn-line")).toHaveValue(GRN_LINE_1_ID);
  await expect(page.locator("#return-line-0-location")).toHaveValue(LOCATION_A1_ID);
  await expect(page.getByTestId("return-line-0-lot")).toContainText("LOT-41");
  await expect(page.getByTestId("return-returnable-0")).toContainText("10");

  await page.locator("#return-line-0-quantity").fill("2");
  await page.locator("#return-reference").fill("RMA-4471");
  await page.getByRole("button", { name: "[ POST RETURN ]" }).click();

  await expect(page.getByRole("heading", { name: /PRT-20261213-/ })).toBeVisible();
  await expect(page.getByTestId("return-debit-note-number")).toContainText(/DBN-20261213-/);
  await expect(page.getByTestId("return-grand-total")).toContainText("£24.00");
  const body = state.returnBodies[0];
  const lines = body?.lines as Array<Record<string, unknown>>;
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({
    goods_receipt_line_id: GRN_LINE_1_ID,
    purchase_invoice_line_id: INV_LINE_1_ID,
    quantity: "2",
    location_id: LOCATION_A1_ID,
  });
  expect(body).toMatchObject({ reference: "RMA-4471" });
  expect(state.returnKeys[0]).toBeTruthy();
});

test("late return keeps its document date, shows the debit note and reverses", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/purchasing/purchase-returns/new?purchaseInvoiceId=${INV_1_ID}`);
  await expect(page.getByRole("heading", { name: "NEW PURCHASE RETURN" })).toBeVisible();
  await page.locator("#return-document-date").fill("2026-11-15");
  await page.locator("#return-line-0-quantity").fill("1");
  await page.getByRole("button", { name: "[ POST RETURN ]" }).click();

  await expect(page.getByRole("heading", { name: /PRT-20261213-/ })).toBeVisible();
  await expect(page.getByTestId("return-late-notice")).toContainText("2026-11-15");
  await expect(page.getByTestId("return-late-notice")).toContainText("2026-12-01");
  await expect(page.getByTestId("return-debit-note-summary")).toContainText(/DBN-20261213-/);
  await expect(page.getByText("GRN-20261206-001").first()).toBeVisible();

  await page.getByRole("button", { name: "[ REVERSE ]" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "REVERSE PURCHASE RETURN" })).toBeVisible();
  await expect(dialog).toContainText("AP/VAT ARE RESTORED");
  await dialog.getByRole("button", { name: "[ REVERSE RETURN ]" }).click();
  await expect(page.getByTestId("return-reversed-notice")).toContainText("HAS BEEN REVERSED");
  expect(state.returnReverseBodies[0]).toEqual({});
});

test("return reverse button is absent without purchasing:return:reverse", async ({ page }) => {
  const permissions = FULL_PERMISSIONS.filter(
    (perm) => perm !== "purchasing:return:reverse",
  );
  await setup(page, permissions);
  await page.goto(`/purchasing/purchase-returns/${RETURN_SEED_ID}`);
  await expect(page.getByRole("heading", { name: "PRT-20261212-001" })).toBeVisible();
  await expect(page.getByTestId("return-late-notice")).toBeVisible();
  await expect(page.getByRole("button", { name: "[ REVERSE ]" })).toHaveCount(0);
});

test("return list filters by return number", async ({ page }) => {
  await setup(page);
  await page.goto("/purchasing/purchase-returns");
  await expect(page.getByRole("heading", { name: "PURCHASE RETURNS" })).toBeVisible();
  await expect(page.getByText("PRT-20261212-001")).toBeVisible();
  await page.locator("#return-list-search").fill("PRT-20261212");
  await page.getByRole("button", { name: "[ APPLY ]" }).click();
  await expect(page.locator(".data-table tbody tr")).toHaveCount(1);
  await expect(page.getByTestId(`return-late-${RETURN_SEED_ID}`)).toContainText("[!] LATE");
});

// ---------------------------------------------------------------------------
// Performance + guards
// ---------------------------------------------------------------------------

test("supplier performance panel renders derived metrics and null rates as dashes", async ({ page }) => {
  await setup(page);
  await page.goto(`/master-data/suppliers/${SUPPLIER_ID}`);
  await expect(page.getByTestId("performance-fill-rate")).toContainText("83.3%");
  await expect(page.getByTestId("performance-on-time-rate")).toContainText("80%");
  await expect(page.getByTestId("performance-on-time-rate")).toContainText("4 OF 5");
  await expect(page.getByTestId("performance-price-variance")).toContainText("-£12.50");
  await expect(page.getByTestId("performance-price-variance")).toContainText("2 VARIANCE");
  await expect(page.getByTestId("performance-return-rate")).toHaveText("—");
  await expect(page.getByTestId("performance-credit")).toContainText("£50.00");
});

test("supplier edit renders when performance rates arrive as exponent Decimals", async ({
  page,
}) => {
  await setup(page);
  // Regression (2026-12-26): a zero rate computed server-side can serialise
  // as "0E+4"; BigInt("0E+4") threw and the whole edit screen failed.
  await page.route(
    `**/api/v1/suppliers/${SUPPLIER_ID}/performance`,
    async (route) =>
      json(route, {
        ...PERFORMANCE,
        fill_rate: "0E+4",
        on_time_rate: "0E+4",
        return_rate: "1E-2",
        ordered_quantity: "1E+2",
        received_quantity: "0E+4",
        price_variance_amount: "0E+4",
        credit_on_account: "0E+4",
      }),
  );
  await page.goto(`/master-data/suppliers/${SUPPLIER_ID}`);
  await expect(page.getByTestId("performance-fill-rate")).toHaveText("0%");
  await expect(page.getByTestId("performance-return-rate")).toHaveText("1%");
  await expect(page.getByTestId("performance-quantities")).toContainText(
    "0 / 100",
  );
  await expect(page.getByTestId("performance-credit")).toContainText("£0.00");
});

test("performance panel is hidden without purchasing:performance:view", async ({ page }) => {
  const permissions = FULL_PERMISSIONS.filter(
    (perm) => perm !== "purchasing:performance:view",
  );
  await setup(page, permissions);
  await page.goto(`/master-data/suppliers/${SUPPLIER_ID}`);
  await expect(page.getByTestId("performance-hidden-note")).toContainText(
    "purchasing:performance:view",
  );
  await expect(page.getByTestId("performance-fill-rate")).toHaveCount(0);
});

test("route guard sends a session without the payment view scope to /denied", async ({ page }) => {
  await setup(page, ["dashboard:view", "partners:supplier:view"]);
  await page.goto("/purchasing/supplier-payments");
  await expect(page).toHaveURL(/\/denied\?scope=purchasing%3Apayment%3Aview/);
  await expect(page.getByRole("heading", { name: "ACCESS DENIED" })).toBeVisible();
});

test("route guard sends a session without the return view scope to /denied", async ({ page }) => {
  await setup(page, ["dashboard:view", "partners:supplier:view"]);
  await page.goto("/purchasing/purchase-returns");
  await expect(page).toHaveURL(/\/denied\?scope=purchasing%3Areturn%3Aview/);
  await expect(page.getByRole("heading", { name: "ACCESS DENIED" })).toBeVisible();
});
