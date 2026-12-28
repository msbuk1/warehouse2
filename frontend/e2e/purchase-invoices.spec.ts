import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";
import { overlappingCells } from "./column-overlap";

const SUPPLIER_ID = "00000000-0000-0000-0000-000000000101";
const WAREHOUSE_ID = "00000000-0000-0000-0000-000000005001";
const UOM_EA_ID = "00000000-0000-0000-0000-000000000801";

const LOT_PRODUCT_ID = "00000000-0000-0000-0000-000000000301";
const PLAIN_PRODUCT_ID = "00000000-0000-0000-0000-000000000302";
const SERVICE_PRODUCT_ID = "00000000-0000-0000-0000-000000000303";

const LOCATION_A1_ID = "00000000-0000-0000-0000-000000006001";

const PO_A_ID = "00000000-0000-0000-0000-000000001001";
const PO_B_ID = "00000000-0000-0000-0000-000000001002";
const PO_C_ID = "00000000-0000-0000-0000-000000001003";
const PO_A_LOT_LINE_ID = "00000000-0000-0000-0000-000000002001";
const PO_A_SERVICE_LINE_ID = "00000000-0000-0000-0000-000000002003";
const PO_B_LOT_LINE_ID = "00000000-0000-0000-0000-000000002011";
const PO_C_PLAIN_LINE_ID = "00000000-0000-0000-0000-000000002021";

const GRN_B_ID = "00000000-0000-0000-0000-000000004001";
const GRN_B_LINE_ID = "00000000-0000-0000-0000-000000004101";
const GRN_B_CHARGE_ID = "00000000-0000-0000-0000-000000004201";
const PO_B_ORDER_CHARGE_ID = "00000000-0000-0000-0000-000000004301";
const PO_B_RECEIPT_CHARGE_ID = "00000000-0000-0000-0000-000000004302";

const PIN_SEED_B_ID = "00000000-0000-0000-0000-000000007001";
const PIN_SEED_C_ID = "00000000-0000-0000-0000-000000007002";
const JOURNAL_SEED_ID = "00000000-0000-0000-0000-000000008001";

const EXPENSE_ACCOUNT_ID = "00000000-0000-0000-0000-000000009001";
const CHARGE_ACCOUNT_ID = "00000000-0000-0000-0000-000000009002";

const FULL_PERMISSIONS = [
  "dashboard:view",
  "purchasing:order:view",
  "purchasing:order:create",
  "purchasing:order:edit",
  "purchasing:order:confirm",
  "purchasing:order:cancel",
  "purchasing:order:close",
  "purchasing:receipt:view",
  "purchasing:receipt:create",
  "purchasing:receipt:reverse",
  "purchasing:invoice:view",
  "purchasing:invoice:create",
  "purchasing:invoice:void",
  "accounting:settings:view",
  "accounting:vat:view",
  "accounting:determination:view",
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

function errorBody(
  message: string,
  code = "unprocessable",
  details: Record<string, unknown> | null = null,
) {
  return { error: { code, message, details, request_id: "test-req" } };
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

const WAREHOUSE = {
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
};

function productRow(opts: {
  id: string;
  sku: string;
  description: string;
  typeCode: string;
  typeName: string;
}) {
  return {
    id: opts.id,
    sku: opts.sku,
    description: opts.description,
    category_id: "00000000-0000-0000-0000-000000000601",
    category_code: "GEN",
    category_name: "General",
    type_id: "00000000-0000-0000-0000-000000000701",
    type_code: opts.typeCode,
    type_name: opts.typeName,
    uom_id: UOM_EA_ID,
    retail_price: "12.00",
    wac: "10.0000",
    lead_time_days: 7,
    net_weight_kg: "0.100",
    gross_weight_kg: "0.120",
    unit_volume_m3: "0.001",
    lot_tracked: false,
    lot_policy: null,
    serial_tracked: false,
    sales_uom_id: null,
    sales_uom_conversion: null,
    vat_code_id: null,
    expiry_tracked: false,
    default_supplier_id: SUPPLIER_ID,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

const PRODUCTS = [
  productRow({ id: LOT_PRODUCT_ID, sku: "LOT-001", description: "Sealant Kit", typeCode: "FIN", typeName: "Finished" }),
  productRow({ id: PLAIN_PRODUCT_ID, sku: "PLN-002", description: "Steel Bracket", typeCode: "FIN", typeName: "Finished" }),
  productRow({ id: SERVICE_PRODUCT_ID, sku: "SVC-003", description: "Installation Service", typeCode: "SERVICE", typeName: "Service" }),
];

const ACCOUNTS = [
  {
    id: EXPENSE_ACCOUNT_ID,
    code: "7000",
    name: "Purchase Expense",
    account_type: "EXPENSE",
    parent_id: null,
    is_header: false,
    is_control: false,
    is_system: false,
    is_active: true,
    description: null,
  },
  {
    id: CHARGE_ACCOUNT_ID,
    code: "7100",
    name: "Delivery Expense",
    account_type: "EXPENSE",
    parent_id: null,
    is_header: false,
    is_control: false,
    is_system: false,
    is_active: true,
    description: null,
  },
];

async function mockShared(page: Page) {
  const routes: Array<[string, (route: Route) => Promise<void>]> = [
    ["**/api/v1/suppliers**", async (route) => json(route, JSON.parse(pagePayload([SUPPLIER])))],
    ["**/api/v1/warehouses**", async (route) => json(route, JSON.parse(pagePayload([WAREHOUSE])))],
    ["**/api/v1/locations**", async (route) =>
      json(route, JSON.parse(pagePayload([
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
      ])))],
    ["**/api/v1/products**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/v1/products") {
        return json(route, JSON.parse(pagePayload(PRODUCTS)));
      }
      return json(route, JSON.parse(pagePayload([])));
    }],
    ["**/api/v1/product-warehouses**", async (route) =>
      json(route, JSON.parse(pagePayload([])))],
    ["**/api/v1/uoms**", async (route) =>
      json(route, JSON.parse(pagePayload([
        { id: UOM_EA_ID, code: "EA", description: "Each", precision: 0, base_uom_id: null, conversion_factor: null, is_active: true, version: 1, created_by: "MSBUK1", updated_by: "MSBUK1", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" },
      ])))],
    ["**/api/v1/payment-terms**", async (route) => json(route, JSON.parse(pagePayload([])))],
    ["**/api/v1/vat-codes**", async (route) => json(route, JSON.parse(pagePayload([])))],
    ["**/api/v1/charge-definitions**", async (route) => json(route, JSON.parse(pagePayload([])))],
    ["**/api/v1/dimensions**", async (route) => json(route, JSON.parse(pagePayload([])))],
    ["**/api/v1/dimension-defaults**", async (route) =>
      json(route, { owner_type: "product", owner_id: null, defaults: [] })],
    ["**/api/v1/documents/templates/active**", async (route) => json(route, [])],
    ["**/api/v1/records/**", async (route) => json(route, JSON.parse(pagePayload([])))],
    ["**/api/v1/accounting-settings**", async (route) =>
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
      })],
    ["**/api/v1/accounts**", async (route) =>
      json(route, JSON.parse(pagePayload(ACCOUNTS)))],
    ["**/api/v1/account-determination/effective**", async (route) =>
      json(route, {
        account_id: EXPENSE_ACCOUNT_ID,
        code: "7000",
        name: "Purchase Expense",
        source: "DEFAULT",
        rule_id: null,
        role: "PURCHASE_EXPENSE",
        transaction_type: "PURCHASE_INVOICE",
        trace: [],
      })],
    ["**/api/v1/journals/**", async (route) => {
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
        source_type: "PURCHASE_INVOICE",
        source_id: null,
        created_at: "2026-12-13T10:00:00Z",
        lines: [],
      });
    }],
  ];
  for (const [pattern, handler] of routes) {
    await page.route(pattern, handler);
  }
}

// ---------------------------------------------------------------------------
// Stateful PO + GRN + invoice mock
// ---------------------------------------------------------------------------

type MockRecord = Record<string, unknown>;

const PO_STATUS_LABELS: Record<number, string> = {
  10: "Planned",
  20: "Entered",
  30: "Confirmed",
  40: "Partially Received",
  50: "Received",
  90: "Closed",
  99: "Cancelled",
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function money(value: number): string {
  return round2(value).toFixed(2);
}

function poLine(opts: {
  id: string;
  lineNumber: number;
  productId: string;
  sku: string;
  description: string;
  typeCode: string;
  quantity: number;
  cost: number;
  received?: number;
  closed?: number;
  invoiced?: number;
}): MockRecord {
  const net = round2(opts.quantity * opts.cost);
  return {
    id: opts.id,
    line_number: opts.lineNumber,
    product_id: opts.productId,
    product_sku: opts.sku,
    product_description: opts.description,
    product_type_code: opts.typeCode,
    uom_id: UOM_EA_ID,
    uom_code: "EA",
    gross_weight_kg: "0.120",
    unit_volume_m3: "0.001",
    quantity: opts.quantity.toFixed(4),
    unit_cost: opts.cost.toFixed(4),
    discount_percent: "0.0000",
    expected_date: "2026-12-20",
    vat_code_id: null,
    vat_rate_pct: "20.0000",
    net_amount: money(net),
    vat_amount: money(net * 0.2),
    gross_amount: money(net * 1.2),
    quantity_received: (opts.received ?? 0).toFixed(4),
    quantity_closed: (opts.closed ?? 0).toFixed(4),
    quantity_invoiced: (opts.invoiced ?? 0).toFixed(4),
    closed_by: null,
    closed_at: null,
    close_reason: null,
    dimensions: [],
    source_document_type: null,
    source_document_id: null,
    source_line_id: null,
  };
}

function seedOrder(opts: {
  id: string;
  number: string;
  status: number;
  lines: MockRecord[];
  charges?: MockRecord[];
}): MockRecord {
  const lineNet = opts.lines.reduce((acc, line) => acc + Number(line.net_amount), 0);
  return {
    id: opts.id,
    document_type: "PURCHASE_ORDER",
    document_number: opts.number,
    status: opts.status,
    status_label: PO_STATUS_LABELS[opts.status],
    version: 3,
    currency_code: "GBP",
    supplier_id: SUPPLIER_ID,
    supplier_code: SUPPLIER.code,
    supplier_name: SUPPLIER.name,
    supplier_address_line1: SUPPLIER.address_line1,
    supplier_address_line2: null,
    supplier_city: SUPPLIER.city,
    supplier_county: null,
    supplier_postcode: SUPPLIER.postcode,
    supplier_country_code: "GB",
    warehouse_id: WAREHOUSE_ID,
    warehouse_code: WAREHOUSE.code,
    warehouse_name: WAREHOUSE.name,
    order_date: "2026-12-05",
    payment_term_id: null,
    payment_term_code: null,
    reference: null,
    line_net_total: money(lineNet),
    line_vat_total: money(lineNet * 0.2),
    charge_net_total: "0.00",
    charge_vat_total: "0.00",
    grand_total: money(lineNet * 1.2),
    received_pct: "0.00",
    earliest_expected_date: "2026-12-20",
    confirmed_by: "MSBUK1",
    confirmed_at: "2026-12-06T09:00:00Z",
    cancelled_by: null,
    cancelled_at: null,
    cancel_reason: null,
    closed_by: null,
    closed_at: null,
    created_by: "MSBUK1",
    created_at: "2026-12-05T08:00:00Z",
    updated_at: "2026-12-06T09:00:00Z",
    lines: opts.lines,
    charges: opts.charges ?? [],
  };
}

function poChargeRow(opts: {
  id: string;
  lineNumber: number;
  code: string;
  name: string;
  appliesPer: string;
  amount: string;
}): MockRecord {
  const amount = Number(opts.amount);
  return {
    id: opts.id,
    line_number: opts.lineNumber,
    charge_definition_id: "00000000-0000-0000-0000-000000004401",
    definition_code: opts.code,
    definition_name: opts.name,
    side: "PURCHASE",
    basis: "FLAT",
    applies_per: opts.appliesPer,
    rate: opts.amount,
    basis_quantity: "1.0000",
    amount: opts.amount,
    vat_code_id: null,
    vat_rate_pct: "20.0000",
    account_role: "CHARGE_EXPENSE",
    resolved_account_id: CHARGE_ACCOUNT_ID,
    determination_rule_id: null,
    override_amount: null,
    override_reason: null,
    override_by: null,
    override_at: null,
    is_overridden: false,
    effective_amount: opts.amount,
    vat_amount: money(amount * 0.2),
    gross_amount: money(amount * 1.2),
  };
}

interface InvoiceState {
  orders: MockRecord[];
  receipts: MockRecord[];
  invoices: MockRecord[];
  createBodies: Array<Record<string, unknown>>;
  idempotencyKeys: Array<string | undefined>;
  voidBodies: Array<Record<string, unknown>>;
  invoiceCounter: number;
}

function seedInvoice(opts: {
  id: string;
  number: string;
  po: MockRecord;
  reference: string;
  documentDate: string;
  lines: MockRecord[];
  grandTotal: string;
}): MockRecord {
  return {
    id: opts.id,
    document_type: "PURCHASE_INVOICE",
    document_number: opts.number,
    status: "RECORDED",
    status_label: "Recorded",
    version: 1,
    currency_code: "GBP",
    purchase_order_id: opts.po.id,
    purchase_order_number: opts.po.document_number,
    supplier_id: SUPPLIER_ID,
    warehouse_id: WAREHOUSE_ID,
    invoice_reference: opts.reference,
    document_date: opts.documentDate,
    accounting_date: opts.documentDate,
    is_late: false,
    match_result: "MATCHED",
    line_net_total: money(Number(opts.grandTotal) / 1.2),
    line_vat_total: money(Number(opts.grandTotal) - Number(opts.grandTotal) / 1.2),
    charge_net_total: "0.00",
    charge_vat_total: "0.00",
    grand_total: opts.grandTotal,
    journal_entry_id: JOURNAL_SEED_ID,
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

function invoiceLineOut(opts: {
  id: string;
  lineNumber: number;
  poLine: MockRecord;
  grnLineId: string | null;
  quantity: number;
  unitCost: number;
  expectedUnitCost: number;
  isStock: boolean;
}): MockRecord {
  const net = round2(opts.quantity * opts.unitCost);
  const expectedAmount = round2(opts.quantity * opts.expectedUnitCost);
  const variance = round2(net - expectedAmount);
  const match =
    Math.abs(opts.unitCost - opts.expectedUnitCost) > opts.expectedUnitCost * 0.05
      ? "PRICE_VARIANCE"
      : "MATCHED";
  return {
    id: opts.id,
    line_number: opts.lineNumber,
    purchase_order_line_id: opts.poLine.id,
    goods_receipt_line_id: opts.grnLineId,
    product_id: opts.poLine.product_id,
    product_sku: opts.poLine.product_sku,
    product_description: opts.poLine.product_description,
    product_type_code: opts.poLine.product_type_code,
    is_stock_line: opts.isStock,
    uom_id: UOM_EA_ID,
    uom_code: "EA",
    quantity: opts.quantity.toFixed(4),
    unit_cost: opts.unitCost.toFixed(4),
    expected_unit_cost: opts.expectedUnitCost.toFixed(4),
    price_variance_amount: variance.toFixed(2),
    vat_code_id: null,
    vat_rate_pct: "20.0000",
    net_amount: money(net),
    vat_amount: money(net * 0.2),
    gross_amount: money(net * 1.2),
    match_result: match,
    purchase_expense_account_id: opts.isStock ? null : EXPENSE_ACCOUNT_ID,
  };
}

function newState(): InvoiceState {
  const poBLot = poLine({
    id: PO_B_LOT_LINE_ID, lineNumber: 1, productId: LOT_PRODUCT_ID, sku: "LOT-001",
    description: "Sealant Kit", typeCode: "FIN", quantity: 10, cost: 20, received: 4, invoiced: 1,
  });
  const poB = seedOrder({
    id: PO_B_ID,
    number: "PO-20261204-003",
    status: 40,
    lines: [poBLot],
    charges: [
      poChargeRow({ id: PO_B_ORDER_CHARGE_ID, lineNumber: 1, code: "DEL", name: "Delivery", appliesPer: "ORDER", amount: "25.0000" }),
      poChargeRow({ id: PO_B_RECEIPT_CHARGE_ID, lineNumber: 2, code: "FUEL", name: "Fuel Surcharge", appliesPer: "RECEIPT", amount: "8.0000" }),
    ],
  });
  const poCPlain = poLine({
    id: PO_C_PLAIN_LINE_ID, lineNumber: 1, productId: PLAIN_PRODUCT_ID, sku: "PLN-002",
    description: "Steel Bracket", typeCode: "FIN", quantity: 5, cost: 4, received: 5, invoiced: 1,
  });
  const poC = seedOrder({
    id: PO_C_ID, number: "PO-20261203-001", status: 50, lines: [poCPlain],
  });
  const poA = seedOrder({
    id: PO_A_ID,
    number: "PO-20261205-001",
    status: 30,
    lines: [
      poLine({ id: PO_A_LOT_LINE_ID, lineNumber: 1, productId: LOT_PRODUCT_ID, sku: "LOT-001", description: "Sealant Kit", typeCode: "FIN", quantity: 10, cost: 10 }),
      poLine({ id: PO_A_SERVICE_LINE_ID, lineNumber: 2, productId: SERVICE_PRODUCT_ID, sku: "SVC-003", description: "Installation Service", typeCode: "SERVICE", quantity: 1, cost: 50 }),
    ],
  });

  const grnB: MockRecord = {
    id: GRN_B_ID,
    document_type: "GOODS_RECEIPT",
    document_number: "GRN-20261206-001",
    status: 30,
    status_label: "Posted",
    version: 1,
    currency_code: "GBP",
    purchase_order_id: PO_B_ID,
    purchase_order_number: poB.document_number,
    supplier_id: SUPPLIER_ID,
    warehouse_id: WAREHOUSE_ID,
    receipt_date: "2026-12-06",
    reference: null,
    stock_document_id: "00000000-0000-0000-0000-000000004501",
    journal_entry_id: "00000000-0000-0000-0000-000000004601",
    reversal_stock_document_id: null,
    reversal_journal_entry_id: null,
    reversed_by: null,
    reversed_at: null,
    total_quantity: "4.0000",
    receipt_net_total: "80.00",
    created_by: "MSBUK1",
    created_at: "2026-12-06T10:00:00Z",
    updated_at: "2026-12-06T10:00:00Z",
    lines: [
      {
        id: GRN_B_LINE_ID,
        line_number: 1,
        purchase_order_line_id: PO_B_LOT_LINE_ID,
        product_id: LOT_PRODUCT_ID,
        product_sku: "LOT-001",
        product_description: "Sealant Kit",
        product_type_code: "FIN",
        uom_id: UOM_EA_ID,
        uom_code: "EA",
        quantity: "4.0000",
        unit_cost: "20.0000",
        line_net_amount: "80.00",
        ordered_quantity: "10.0000",
        quantity_received_before: "0.0000",
        quantity_received_after: "4.0000",
        is_stock_line: true,
        location_id: LOCATION_A1_ID,
        lot_id: null,
        lot_number: "LOT-41",
        expiry_date: null,
        serial_number: null,
        stock_document_line_id: "00000000-0000-0000-0000-000000004301",
      },
    ],
    charges: [
      {
        ...poChargeRow({ id: GRN_B_CHARGE_ID, lineNumber: 1, code: "FUEL", name: "Fuel Surcharge", appliesPer: "RECEIPT", amount: "8.0000" }),
        source_charge_id: PO_B_RECEIPT_CHARGE_ID,
        source_purchase_order_charge_id: PO_B_RECEIPT_CHARGE_ID,
        source_fulfilment_type: null,
        source_fulfilment_id: null,
      },
    ],
    discrepancies: [],
  };

  const seedBLine = invoiceLineOut({
    id: "00000000-0000-0000-0000-000000007101",
    lineNumber: 1,
    poLine: poBLot,
    grnLineId: GRN_B_LINE_ID,
    quantity: 1,
    unitCost: 20,
    expectedUnitCost: 20,
    isStock: true,
  });
  const seedCLine = invoiceLineOut({
    id: "00000000-0000-0000-0000-000000007102",
    lineNumber: 1,
    poLine: poCPlain,
    grnLineId: "00000000-0000-0000-0000-000000004102",
    quantity: 1,
    unitCost: 4,
    expectedUnitCost: 4,
    isStock: true,
  });

  return {
    orders: [poA, poB, poC],
    receipts: [grnB],
    invoices: [
      seedInvoice({
        id: PIN_SEED_B_ID, number: "PIN-20261206-001", po: poB,
        reference: "INV-SEED-1", documentDate: "2026-12-06",
        lines: [seedBLine], grandTotal: "24.00",
      }),
      seedInvoice({
        id: PIN_SEED_C_ID, number: "PIN-20261207-001", po: poC,
        reference: "OTHER-99", documentDate: "2026-12-07",
        lines: [seedCLine], grandTotal: "4.80",
      }),
    ],
    createBodies: [],
    idempotencyKeys: [],
    voidBodies: [],
    invoiceCounter: 1,
  };
}

function listRowOf(order: MockRecord): MockRecord {
  const { lines: _lines, charges: _charges, ...rest } = order;
  void _lines;
  void _charges;
  return rest;
}

function pageEnvelope(rows: MockRecord[], page: number, pageSize: number) {
  const total = rows.length;
  return {
    data: rows.slice((page - 1) * pageSize, page * pageSize),
    pagination: { page, page_size: pageSize, total, pages: Math.max(1, Math.ceil(total / pageSize)) },
  };
}

const SUMMARY = {
  open_po_count: 3,
  open_warehouse_count: 1,
  value_on_order: "370.00",
  late_count: 0,
  received_this_month_total: "0.00",
  received_this_month_count: 0,
};

async function mockPurchaseOrders(page: Page, state: InvoiceState) {
  await page.route("**/api/v1/purchase-orders**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/v1/purchase-orders", "") || "";
    if (request.method() === "GET" && path === "") {
      const statusParam = url.searchParams.get("status");
      let rows = state.orders;
      if (statusParam) rows = rows.filter((o) => Number(o.status) === Number(statusParam));
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("page_size") ?? "20");
      return json(route, {
        ...pageEnvelope(rows.map(listRowOf), pageNumber, pageSize),
        summary: SUMMARY,
      });
    }
    const detailMatch = path.match(/^\/([^/]+)$/);
    if (request.method() === "GET" && detailMatch) {
      const order = state.orders.find((row) => row.id === detailMatch[1]);
      if (!order) return json(route, errorBody("Purchase order not found.", "not_found"), 404);
      return json(route, order, 200, `"${String(order.version)}"`);
    }
    return route.fallback();
  });
}

async function mockGoodsReceipts(page: Page, state: InvoiceState) {
  await page.route("**/api/v1/goods-receipts**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/v1/goods-receipts", "") || "";
    if (request.method() === "GET" && path === "") {
      const poParam = url.searchParams.get("purchase_order_id");
      let rows = state.receipts;
      if (poParam) rows = rows.filter((r) => r.purchase_order_id === poParam);
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("page_size") ?? "20");
      const listRows = rows.map((r) => {
        const { lines: _l, charges: _c, discrepancies: _d, ...rest } = r;
        void _l; void _c; void _d;
        return rest;
      });
      return json(route, pageEnvelope(listRows, pageNumber, pageSize));
    }
    const detailMatch = path.match(/^\/([^/]+)$/);
    if (request.method() === "GET" && detailMatch) {
      const receipt = state.receipts.find((row) => row.id === detailMatch[1]);
      if (!receipt) return json(route, errorBody("Goods receipt not found.", "not_found"), 404);
      return json(route, receipt, 200, `"${String(receipt.version)}"`);
    }
    return route.fallback();
  });
}

function invoiceListRow(invoice: MockRecord): MockRecord {
  const { lines: _l, charges: _c, ...rest } = invoice;
  void _l; void _c;
  return rest;
}

async function mockPurchaseInvoices(page: Page, state: InvoiceState) {
  await page.route("**/api/v1/purchase-invoices**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/v1/purchase-invoices", "") || "";
    const method = request.method();

    if (method === "POST" && path === "") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.createBodies.push(body);
      state.idempotencyKeys.push(request.headers()["idempotency-key"]);
      const reference = String(body.invoice_reference ?? "");
      const duplicate = state.invoices.some(
        (row) => row.status !== "VOID" && row.invoice_reference === reference,
      );
      if (duplicate || reference === "DUP-001") {
        return json(
          route,
          errorBody(
            `Invoice reference '${reference}' has already been recorded for this supplier.`,
            "conflict",
            { field: "invoice_reference", reason: "duplicate_supplier_reference" },
          ),
          409,
        );
      }
      const order = state.orders.find((row) => row.id === body.purchase_order_id);
      if (!order) return json(route, errorBody("Purchase order not found.", "not_found"), 404);

      const documentDate = String(body.document_date ?? "2026-12-13");
      const isLate = documentDate < "2026-12-01";
      const accountingDate = isLate ? "2026-12-01" : documentDate;

      const poLines = order.lines as MockRecord[];
      const allGrnLines = state.receipts.flatMap((r) => r.lines as MockRecord[]);
      const linesIn = body.lines as Array<Record<string, unknown>>;
      const outLines: MockRecord[] = [];
      let lineNet = 0;
      let lineVat = 0;
      let overall = "MATCHED";
      linesIn.forEach((lineIn, index) => {
        const poLine = poLines.find((row) => row.id === lineIn.purchase_order_line_id) as MockRecord;
        const isStock =
          poLine.product_type_code !== "SERVICE" && poLine.product_type_code !== "CHARGE";
        const grnLine = lineIn.goods_receipt_line_id
          ? allGrnLines.find((row) => row.id === lineIn.goods_receipt_line_id)
          : undefined;
        const expected = grnLine
          ? Number(grnLine.unit_cost)
          : Number(poLine.unit_cost) * (1 - Number(poLine.discount_percent) / 100);
        const out = invoiceLineOut({
          id: `00000000-0000-0000-0000-0000000072${String(index + 1).padStart(2, "0")}`,
          lineNumber: index + 1,
          poLine,
          grnLineId: (lineIn.goods_receipt_line_id as string | undefined) ?? null,
          quantity: Number(lineIn.quantity),
          unitCost: Number(lineIn.unit_cost),
          expectedUnitCost: expected,
          isStock,
        });
        if (out.match_result === "PRICE_VARIANCE") overall = "PRICE_VARIANCE";
        outLines.push(out);
        lineNet += Number(out.net_amount);
        lineVat += Number(out.vat_amount);
        poLine.quantity_invoiced = (
          Number(poLine.quantity_invoiced) + Number(lineIn.quantity)
        ).toFixed(4);
      });

      // Open charges: ORDER po charges + receipt charges, minus copied ones.
      const copiedPo = new Set<string>();
      const copiedReceipt = new Set<string>();
      for (const inv of state.invoices) {
        if (inv.purchase_order_id !== order.id || inv.status === "VOID") continue;
        for (const ch of inv.charges as MockRecord[]) {
          const src = (ch.source_purchase_order_charge_id ?? ch.source_charge_id) as string | null;
          if (src) copiedPo.add(src);
          if (ch.source_receipt_charge_id) copiedReceipt.add(String(ch.source_receipt_charge_id));
        }
      }
      const overrides = (body.charge_overrides ?? []) as Array<Record<string, unknown>>;
      type Candidate = { source: MockRecord; receiptChargeId: string | null };
      const candidates: Candidate[] = [];
      for (const ch of order.charges as MockRecord[]) {
        if (ch.applies_per === "ORDER" && !copiedPo.has(String(ch.id))) {
          candidates.push({ source: ch, receiptChargeId: null });
        }
      }
      for (const receipt of state.receipts) {
        if (receipt.purchase_order_id !== order.id || receipt.status !== 30) continue;
        for (const ch of receipt.charges as MockRecord[]) {
          if (!copiedReceipt.has(String(ch.id))) {
            candidates.push({ source: ch, receiptChargeId: String(ch.id) });
          }
        }
      }
      const outCharges: MockRecord[] = [];
      let chargeNet = 0;
      let chargeVat = 0;
      candidates.forEach((candidate, index) => {
        const override = candidate.receiptChargeId
          ? overrides.find((o) => o.source_receipt_charge_id === candidate.receiptChargeId)
          : overrides.find((o) => o.source_charge_id === candidate.source.id);
        const amount = Number(candidate.source.effective_amount ?? candidate.source.amount);
        const effective = override ? Number(override.override_amount) : amount;
        const vat = round2(effective * 0.2);
        const srcPoId = candidate.receiptChargeId
          ? (candidate.source.source_purchase_order_charge_id ??
            candidate.source.source_charge_id)
          : candidate.source.id;
        outCharges.push({
          id: `00000000-0000-0000-0000-0000000073${String(index + 1).padStart(2, "0")}`,
          line_number: index + 1,
          charge_definition_id: candidate.source.charge_definition_id,
          definition_code: candidate.source.definition_code,
          definition_name: candidate.source.definition_name,
          side: candidate.source.side,
          basis: candidate.source.basis,
          applies_per: candidate.source.applies_per,
          rate: candidate.source.rate,
          basis_quantity: candidate.source.basis_quantity,
          amount: money(amount),
          vat_code_id: candidate.source.vat_code_id ?? null,
          vat_rate_pct: candidate.source.vat_rate_pct ?? "20.0000",
          account_role: candidate.source.account_role,
          resolved_account_id: CHARGE_ACCOUNT_ID,
          determination_rule_id: null,
          source_charge_id: srcPoId,
          source_purchase_order_charge_id: srcPoId,
          source_receipt_charge_id: candidate.receiptChargeId,
          source_fulfilment_type: null,
          source_fulfilment_id: null,
          is_overridden: Boolean(override),
          effective_amount: money(effective),
          vat_amount: money(vat),
          gross_amount: money(effective + vat),
          ...(override
            ? { override_amount: money(effective), override_reason: String(override.override_reason ?? "") }
            : {}),
        });
        chargeNet += effective;
        chargeVat += vat;
      });

      state.invoiceCounter += 1;
      const invoice: MockRecord = {
        id: `00000000-0000-0000-0000-0000000070${String(state.invoiceCounter).padStart(2, "0")}`,
        document_type: "PURCHASE_INVOICE",
        document_number: `PIN-20261213-${String(state.invoiceCounter).padStart(3, "0")}`,
        status: "RECORDED",
        status_label: "Recorded",
        version: 1,
        currency_code: "GBP",
        purchase_order_id: order.id,
        purchase_order_number: order.document_number,
        supplier_id: SUPPLIER_ID,
        warehouse_id: WAREHOUSE_ID,
        invoice_reference: reference,
        document_date: documentDate,
        accounting_date: accountingDate,
        is_late: isLate,
        match_result: overall,
        line_net_total: money(lineNet),
        line_vat_total: money(lineVat),
        charge_net_total: money(chargeNet),
        charge_vat_total: money(chargeVat),
        grand_total: money(lineNet + lineVat + chargeNet + chargeVat),
        journal_entry_id: "00000000-0000-0000-0000-000000008002",
        reversal_journal_entry_id: null,
        voided_by: null,
        voided_at: null,
        void_reason: null,
        created_by: "MSBUK1",
        created_at: "2026-12-13T10:00:00Z",
        updated_at: "2026-12-13T10:00:00Z",
        lines: outLines,
        charges: outCharges,
      };
      state.invoices = [invoice, ...state.invoices];
      return json(route, invoice, 201, '"1"');
    }

    if (method === "GET" && path === "") {
      let rows = state.invoices;
      const poParam = url.searchParams.get("purchase_order_id");
      const statusParam = url.searchParams.get("status");
      const matchParam = url.searchParams.get("match_result");
      const lateParam = url.searchParams.get("is_late");
      const searchParam = url.searchParams.get("search")?.toLowerCase();
      const fromParam = url.searchParams.get("date_from");
      const toParam = url.searchParams.get("date_to");
      if (poParam) rows = rows.filter((r) => r.purchase_order_id === poParam);
      if (statusParam) rows = rows.filter((r) => r.status === statusParam);
      if (matchParam) rows = rows.filter((r) => r.match_result === matchParam);
      if (lateParam !== null) rows = rows.filter((r) => String(r.is_late) === lateParam);
      if (searchParam) {
        rows = rows.filter(
          (r) =>
            String(r.document_number).toLowerCase().includes(searchParam) ||
            String(r.invoice_reference).toLowerCase().includes(searchParam),
        );
      }
      if (fromParam) rows = rows.filter((r) => String(r.document_date) >= fromParam);
      if (toParam) rows = rows.filter((r) => String(r.document_date) <= toParam);
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("page_size") ?? "20");
      return json(route, pageEnvelope(rows.map(invoiceListRow), pageNumber, pageSize));
    }

    const matchMatch = path.match(/^\/([^/]+)\/match$/);
    if (method === "GET" && matchMatch) {
      const invoice = state.invoices.find((row) => row.id === matchMatch[1]);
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

    const voidMatch = path.match(/^\/([^/]+)\/void$/);
    if (method === "POST" && voidMatch) {
      const invoice = state.invoices.find((row) => row.id === voidMatch[1]);
      if (!invoice) return json(route, errorBody("Purchase invoice not found.", "not_found"), 404);
      let body: Record<string, unknown> = {};
      try {
        body = request.postDataJSON() as Record<string, unknown>;
      } catch {
        body = {};
      }
      state.voidBodies.push(body);
      invoice.status = "VOID";
      invoice.status_label = "Void";
      invoice.voided_by = "MSBUK1";
      invoice.voided_at = "2026-12-13T11:00:00Z";
      invoice.void_reason = (body.reason as string | undefined) ?? null;
      invoice.reversal_journal_entry_id = "00000000-0000-0000-0000-000000008003";
      invoice.version = Number(invoice.version ?? 1) + 1;
      const order = state.orders.find((row) => row.id === invoice.purchase_order_id);
      if (order) {
        for (const line of invoice.lines as MockRecord[]) {
          const poLine = (order.lines as MockRecord[]).find(
            (row) => row.id === line.purchase_order_line_id,
          );
          if (poLine) {
            poLine.quantity_invoiced = (
              Number(poLine.quantity_invoiced) - Number(line.quantity)
            ).toFixed(4);
          }
        }
      }
      return json(route, invoice, 200, `"${String(invoice.version)}"`);
    }

    const detailMatch = path.match(/^\/([^/]+)$/);
    if (method === "GET" && detailMatch) {
      const invoice = state.invoices.find((row) => row.id === detailMatch[1]);
      if (!invoice) return json(route, errorBody("Purchase invoice not found.", "not_found"), 404);
      return json(route, invoice, 200, `"${String(invoice.version)}"`);
    }

    return route.fallback();
  });
}

async function setup(page: Page, permissions: string[] = FULL_PERMISSIONS) {
  const state = newState();
  await mockSession(page, permissions);
  await mockShared(page);
  await mockPurchaseOrders(page, state);
  await mockGoodsReceipts(page, state);
  await mockPurchaseInvoices(page, state);
  return state;
}

test("entry from a received PO posts with its GRN line, idempotency key and updates PO invoiced progress", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/purchasing/purchase-orders/${PO_B_ID}`);
  await expect(page.getByRole("heading", { name: "PO-20261204-003" })).toBeVisible();
  await page.getByRole("link", { name: "Record invoice" }).click();
  await expect(page.getByRole("heading", { name: "New purchase invoice" })).toBeVisible();
  await expect(page.locator("#invoice-po")).toHaveValue(PO_B_ID);
  await expect(page.getByTestId("invoice-tolerance-hint")).toContainText("5%");

  // GRN line defaulted from the posted receipt, cost prefilled from it.
  await expect(page.locator("#invoice-line-0-grn-line")).toHaveValue(GRN_B_LINE_ID);
  await expect(page.locator("#invoice-line-0-unit-cost")).toHaveValue("20.0000");

  await page.locator("#invoice-reference").fill("INV-B-100");
  await page.locator("#invoice-line-0-quantity").fill("2");
  await page.getByRole("button", { name: "Record invoice" }).click();

  await expect(page.getByRole("heading", { name: /PIN-20261213-/i })).toBeVisible();
  await expect(page.getByTestId("invoice-match-overall")).toContainText("Matched");
  // Charges copied: DEL 25 + FUEL 8 net, VAT 20% -> 48 + 39.60 = 87.60.
  await expect(page.getByTestId("invoice-grand-total")).toContainText("£87.60");
  await expect(page.getByText("From purchase order")).toBeVisible();
  await expect(page.getByText("From goods receipt")).toBeVisible();

  const body = state.createBodies[0];
  expect(body).toMatchObject({
    purchase_order_id: PO_B_ID,
    invoice_reference: "INV-B-100",
  });
  const lines = body?.lines as Array<Record<string, unknown>>;
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({
    purchase_order_line_id: PO_B_LOT_LINE_ID,
    goods_receipt_line_id: GRN_B_LINE_ID,
    quantity: "2",
    unit_cost: "20.0000",
  });
  expect(state.idempotencyKeys[0]).toBeTruthy();

  await page.goto(`/purchasing/purchase-orders/${PO_B_ID}`);
  await expect(page.getByTestId("po-invoiced-progress")).toContainText("invoiced 3");
  const lotRow = page.locator("tbody tr").filter({ hasText: "LOT-001" });
  await expect(lotRow).toContainText("3");
});

test("duplicate supplier reference 409 shows the plain error and stays on the form", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/purchasing/purchase-invoices/new?purchaseOrderId=${PO_B_ID}`);
  await expect(page.getByRole("heading", { name: "New purchase invoice" })).toBeVisible();
  await page.locator("#invoice-reference").fill("DUP-001");
  await page.locator("#invoice-line-0-quantity").fill("1");
  await page.getByRole("button", { name: "Record invoice" }).click();
  await expect(page.getByTestId("invoice-form-error")).toContainText(
    "has already been recorded for this supplier",
  );
  await expect(page.getByTestId("invoice-reference-error")).toBeVisible();
  expect(state.createBodies).toHaveLength(1);
});

test("price variance beyond tolerance posts, flags the hint and shows in the match panel", async ({ page }) => {
  await setup(page);
  await page.goto(`/purchasing/purchase-invoices/new?purchaseOrderId=${PO_B_ID}`);
  await page.locator("#invoice-reference").fill("INV-B-200");
  await page.locator("#invoice-line-0-quantity").fill("1");
  await page.locator("#invoice-line-0-unit-cost").fill("22");
  await expect(page.getByTestId("invoice-price-variance-hint-0")).toContainText(
    "Price variance beyond",
  );
  await page.getByRole("button", { name: "Record invoice" }).click();
  await expect(page.getByRole("heading", { name: /PIN-20261213-/i })).toBeVisible();
  await expect(page.getByTestId("invoice-variance-notice")).toBeVisible();
  await expect(page.getByTestId("invoice-match-overall")).toContainText("Price variance");
  await expect(page.getByText("£2.00").first()).toBeVisible();
});

test("quantity above the remaining received quantity is blocked client-side", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/purchasing/purchase-invoices/new?purchaseOrderId=${PO_B_ID}`);
  await page.locator("#invoice-reference").fill("INV-B-300");
  // Received 4, already invoiced 1 -> remaining 3.
  await page.locator("#invoice-line-0-quantity").fill("4");
  await expect(page.locator("#invoice-line-0-quantity")).toBeVisible();
  await expect(page.getByText(/Above remaining 3/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Record invoice" })).toBeDisabled();
  expect(state.createBodies).toHaveLength(0);
});

test("invoice line and charge columns never overlap, with an error showing (issue 111)", async ({ page }) => {
  await setup(page);
  await page.goto(`/purchasing/purchase-invoices/new?purchaseOrderId=${PO_B_ID}`);
  await expect(page.locator(".doc-table")).toHaveCount(2);
  // Above the remaining quantity, so the longest error shows.
  await page.locator("#invoice-line-0-quantity").fill("4");
  await expect(page.locator(".doc-table .field-error").first()).toBeVisible();
  for (const density of ["comfy", "compact"]) {
    await page
      .locator("html")
      .evaluate((root, value) => root.setAttribute("data-density", value), density);
    for (const table of await page.locator(".doc-table").all()) {
      expect(await overlappingCells(table)).toEqual([]);
    }
  }
});

test("leading-dot unit cost posts as a normalized decimal on an EA line", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/purchasing/purchase-invoices/new?purchaseOrderId=${PO_B_ID}`);
  await expect(page.getByRole("heading", { name: "New purchase invoice" })).toBeVisible();
  // Table fix: GRN header must not overlap INVOICE QTY and keeps its floor width.
  const grnHeader = page.locator(".invoice-lines-table thead th").nth(7);
  const qtyHeader = page.locator(".invoice-lines-table thead th").nth(8);
  const grnBox = await grnHeader.boundingBox();
  const qtyBox = await qtyHeader.boundingBox();
  expect(grnBox).not.toBeNull();
  expect(qtyBox).not.toBeNull();
  expect((grnBox?.width ?? 0)).toBeGreaterThanOrEqual(180);
  expect((grnBox?.x ?? 0) + (grnBox?.width ?? 0)).toBeLessThanOrEqual((qtyBox?.x ?? 0) + 1);
  await page.locator("#invoice-reference").fill("INV-B-DECIMAL");

  // Quantity uses a trailing-dot integer (EA allows 0dp; the fractional
  // `.5` case is covered by the precision test below). Unit cost is a
  // money value, so a leading-dot cost stays valid on an EA line.
  const quantity = page.locator("#invoice-line-0-quantity");
  await quantity.fill("1.");
  await quantity.blur();
  await expect(quantity).toHaveValue("1");
  await expect(quantity).not.toHaveAttribute("aria-invalid", "true");

  const unitCost = page.locator("#invoice-line-0-unit-cost");
  await unitCost.fill(".8");
  await unitCost.blur();
  await expect(unitCost).toHaveValue("0.8");
  await expect(unitCost).not.toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText(/Qty must be > 0/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Record invoice" })).toBeEnabled();

  await page.getByRole("button", { name: "Record invoice" }).click();
  await expect(page.getByRole("heading", { name: /PIN-20261213-/i })).toBeVisible();

  const body = state.createBodies[0];
  const lines = body?.lines as Array<Record<string, unknown>>;
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({
    purchase_order_line_id: PO_B_LOT_LINE_ID,
    quantity: "1",
    unit_cost: "0.8",
  });
});

test("EA precision blocks a fractional invoice quantity inline but allows a trailing-zero quantity", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/purchasing/purchase-invoices/new?purchaseOrderId=${PO_B_ID}`);
  await expect(page.getByRole("heading", { name: "New purchase invoice" })).toBeVisible();
  await page.locator("#invoice-reference").fill("INV-B-PRECISION");

  const quantity = page.locator("#invoice-line-0-quantity");
  await quantity.fill(".5");
  await quantity.blur();
  await expect(quantity).toHaveValue("0.5");
  await expect(page.getByTestId("invoice-quantity-precision-error-0")).toContainText(
    "Quantity for EA allows 0 decimal places",
  );
  await expect(quantity).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("button", { name: "Record invoice" })).toBeDisabled();
  expect(state.createBodies).toHaveLength(0);

  // Trailing zeros beyond the precision are value-equal and pass, like
  // the backend quantize check: 21.0 is not a precision violation...
  await quantity.fill("21.0");
  await expect(page.getByTestId("invoice-quantity-precision-error-0")).toHaveCount(0);

  // ...and a within-cap trailing-zero quantity posts.
  await quantity.fill("2.0");
  await expect(page.getByTestId("invoice-quantity-precision-error-0")).toHaveCount(0);
  await expect(quantity).not.toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("button", { name: "Record invoice" })).toBeEnabled();
  await page.getByRole("button", { name: "Record invoice" }).click();
  await expect(page.getByRole("heading", { name: /PIN-20261213-/i })).toBeVisible();
  const body = state.createBodies[0];
  const lines = body?.lines as Array<Record<string, unknown>>;
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({
    purchase_order_line_id: PO_B_LOT_LINE_ID,
    quantity: "2.0",
  });
});

test("non-stock-only invoice from a Confirmed PO succeeds and shows the expense account", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/purchasing/purchase-invoices/new?purchaseOrderId=${PO_A_ID}`);
  await expect(page.getByRole("heading", { name: "New purchase invoice" })).toBeVisible();
  // Stock line blocked at 30 with an explanation.
  await expect(page.locator("#invoice-line-0-quantity")).toBeDisabled();
  await expect(page.getByText(/Stock lines can only be invoiced once receipt/).first()).toBeVisible();
  // Service line (index 1): no GRN picker, expense account preview shown.
  await expect(page.locator("#invoice-line-1-grn-line")).toHaveCount(0);
  await expect(page.getByTestId("invoice-expense-account-1")).toContainText("7000");
  await expect(page.getByTestId("invoice-expense-account-1")).toContainText("Purchase Expense");

  await page.locator("#invoice-reference").fill("SVC-INV-1");
  await page.locator("#invoice-line-1-quantity").fill("1");
  await page.getByRole("button", { name: "Record invoice" }).click();

  await expect(page.getByRole("heading", { name: /PIN-20261213-/i })).toBeVisible();
  await expect(page.getByText("7000 · Purchase Expense").first()).toBeVisible();
  const body = state.createBodies[0];
  const lines = body?.lines as Array<Record<string, unknown>>;
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({
    purchase_order_line_id: PO_A_SERVICE_LINE_ID,
    quantity: "1",
  });
  expect(lines[0]).not.toHaveProperty("goods_receipt_line_id");
});

test("a document date before the AP cutoff posts late with the document date preserved", async ({ page }) => {
  await setup(page);
  await page.goto(`/purchasing/purchase-invoices/new?purchaseOrderId=${PO_A_ID}`);
  await page.locator("#invoice-reference").fill("LATE-1");
  await page.locator("#invoice-document-date").fill("2026-11-15");
  await page.locator("#invoice-line-1-quantity").fill("1");
  await page.getByRole("button", { name: "Record invoice" }).click();
  await expect(page.getByRole("heading", { name: /PIN-20261213-/i })).toBeVisible();
  await expect(page.getByTestId("invoice-late-notice")).toContainText("2026-11-15");
  await expect(page.getByTestId("invoice-late-notice")).toContainText("2026-12-01");
  await expect(page.getByText("Late", { exact: true }).first()).toBeVisible();
});

test("void flow marks the invoice voided, keeps the originals and records the reason", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/purchasing/purchase-invoices/${PIN_SEED_B_ID}`);
  await expect(page.getByRole("heading", { name: "PIN-20261206-001" })).toBeVisible();
  await page.getByRole("button", { name: "Void" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Void purchase invoice" })).toBeVisible();
  await dialog.locator("input").fill("Wrong supplier reference");
  await dialog.getByRole("button", { name: "Void invoice" }).click();

  await expect(page.getByTestId("invoice-void-notice")).toContainText("has been voided");
  await expect(page.locator(".status-pill", { hasText: "Void" }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Void", exact: true })).toHaveCount(0);
  // Original numbers remain visible.
  await expect(page.getByText("INV-SEED-1").first()).toBeVisible();
  await expect(page.getByTestId("invoice-grand-total")).toContainText("£24.00");
  expect(state.voidBodies[0]).toEqual({ reason: "Wrong supplier reference" });
});

test("void button is absent without purchasing:invoice:void", async ({ page }) => {
  const permissions = FULL_PERMISSIONS.filter((perm) => perm !== "purchasing:invoice:void");
  await setup(page, permissions);
  await page.goto(`/purchasing/purchase-invoices/${PIN_SEED_B_ID}`);
  await expect(page.getByRole("heading", { name: "PIN-20261206-001" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Void" })).toHaveCount(0);
});

test("charge override without a reason is blocked, with a reason it posts", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/purchasing/purchase-invoices/new?purchaseOrderId=${PO_B_ID}`);
  await expect(page.getByText("From purchase order · Order charge")).toBeVisible();
  await page.locator("#invoice-reference").fill("INV-B-400");
  await page.locator("#invoice-line-0-quantity").fill("1");
  await page.locator("#invoice-charge-0-override-amount").fill("30");
  await expect(page.getByText(/An override requires a reason/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Record invoice" })).toBeDisabled();

  await page.locator("#invoice-charge-0-override-reason").fill("Supplier actual delivery charge");
  await expect(page.getByRole("button", { name: "Record invoice" })).toBeEnabled();
  await page.getByRole("button", { name: "Record invoice" }).click();
  await expect(page.getByRole("heading", { name: /PIN-20261213-/i })).toBeVisible();
  await expect(page.getByText("Overridden").first()).toBeVisible();

  const body = state.createBodies[0];
  const overrides = body?.charge_overrides as Array<Record<string, unknown>>;
  expect(overrides).toHaveLength(1);
  expect(overrides[0]).toMatchObject({
    source_charge_id: PO_B_ORDER_CHARGE_ID,
    override_amount: "30",
    override_reason: "Supplier actual delivery charge",
  });
});

test("invoice list filters by supplier reference", async ({ page }) => {
  await setup(page);
  await page.goto("/purchasing/purchase-invoices");
  await expect(page.getByRole("heading", { name: "Purchase invoices" })).toBeVisible();
  await expect(page.getByText("PIN-20261206-001")).toBeVisible();
  await expect(page.getByText("INV-SEED-1")).toBeVisible();
  await expect(page.getByText("OTHER-99")).toBeVisible();

  await page.locator("#invoice-list-search").fill("INV-SEED-1");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.locator(".data-table tbody tr")).toHaveCount(1);
  await expect(page.getByText("OTHER-99")).toHaveCount(0);
});

test("route guard sends a session without the invoice view scope to /denied", async ({ page }) => {
  await setup(page, ["dashboard:view", "purchasing:order:view"]);
  await page.goto("/purchasing/purchase-invoices");
  await expect(page).toHaveURL(/\/denied\?scope=purchasing%3Ainvoice%3Aview/);
  await expect(page.getByRole("heading", { name: "Access denied" })).toBeVisible();
});
