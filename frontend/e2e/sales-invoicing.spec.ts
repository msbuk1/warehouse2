import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";
import { overlappingCells } from "./column-overlap";

const CUSTOMER_ID = "00000000-0000-0000-0000-000000000101";
const TERM_30_ID = "00000000-0000-0000-0000-000000000201";
const P_STOCK_ID = "00000000-0000-0000-0000-000000000301";
const P_SERVICE_ID = "00000000-0000-0000-0000-000000000302";
const VAT_ID = "00000000-0000-0000-0000-000000000501";
const VAT_RATE_ID = "00000000-0000-0000-0000-000000000502";
const WAREHOUSE_MAIN_ID = "00000000-0000-0000-0000-000000005001";
const UOM_EA_ID = "00000000-0000-0000-0000-000000000801";
const LOCATION_A1_ID = "00000000-0000-0000-0000-000000006001";
const LOCATION_A2_ID = "00000000-0000-0000-0000-000000006002";
const METHOD_BACS_ID = "00000000-0000-0000-0000-000000009001";
const AR_ACCOUNT_ID = "00000000-0000-0000-0000-000000011001";
const JOURNAL_ID = "00000000-0000-0000-0000-000000012001";
const JOURNAL_NUMBER = "JNL-20261214-001";

const SO_SHIP_ID = "00000000-0000-0000-0000-000000001001";
const SO_ACK_ID = "00000000-0000-0000-0000-000000001002";
const SO_RET_ID = "00000000-0000-0000-0000-000000001003";
const SO_LINE_STOCK_ID = "00000000-0000-0000-0000-000000002001";
const SO_LINE_SERVICE_ID = "00000000-0000-0000-0000-000000002002";
const SO_LINE_RET_ID = "00000000-0000-0000-0000-000000002003";

const SHP_ID = "00000000-0000-0000-0000-000000004001";
const SHP_LINE_ID = "00000000-0000-0000-0000-000000004101";
const ALLOC_ID = "00000000-0000-0000-0000-000000003001";

const INV1_ID = "00000000-0000-0000-0000-000000007001";
const INV2_ID = "00000000-0000-0000-0000-000000007002";
const INV3_ID = "00000000-0000-0000-0000-000000007003";
const INV1_LINE_ID = "00000000-0000-0000-0000-000000007101";
const INV2_LINE_ID = "00000000-0000-0000-0000-000000007102";
const INV3_LINE_ID = "00000000-0000-0000-0000-000000007103";
const INV_RET_ID = "00000000-0000-0000-0000-000000007004";
const INV_RET_LINE_ID = "00000000-0000-0000-0000-000000007104";

const PAY_SEED_ID = "00000000-0000-0000-0000-000000008001";
const CREDIT_SEED_ID = "00000000-0000-0000-0000-000000008501";
const RETURN_SEED_ID = "00000000-0000-0000-0000-000000008601";
const RETURN_SEED_LINE_ID = "00000000-0000-0000-0000-000000008701";

const FULL_PERMISSIONS = [
  "dashboard:view",
  "partners:customer:view",
  "sales:order:view",
  "sales:order:create",
  "sales:order:edit",
  "sales:order:acknowledge",
  "sales:order:cancel",
  "sales:order:close",
  "sales:credit:override",
  "partners:customer:hold",
  "charges:override",
  "accounting:vat:view",
  "sales:allocation:view",
  "sales:allocation:allocate",
  "sales:allocation:release",
  "sales:shipment:create",
  "sales:shipment:view",
  "warehouse:pick:view",
  "warehouse:pick:execute",
  "warehouse:ship:dispatch",
  "sales:invoice:view",
  "sales:invoice:issue",
  "sales:invoice:void",
  "sales:invoice:writeoff",
  "sales:creditnote:issue",
  "sales:return:view",
  "sales:return:process",
  "finance:receipt:view",
  "finance:receipt:post",
  "finance:receipt:reverse",
];

const VIEW_ONLY_PERMISSIONS = [
  "dashboard:view",
  "sales:order:view",
  "sales:allocation:view",
  "sales:shipment:view",
  "sales:invoice:view",
  "sales:return:view",
  "finance:receipt:view",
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

function pagePayload<T>(data: T[]) {
  return {
    data,
    pagination: { page: 1, page_size: 100, total: data.length, pages: 1 },
  };
}

function errorBody(message: string, code = "unprocessable", details: unknown = null) {
  return { error: { code, message, details, request_id: "test-req" } };
}

const money = (value: number): string => value.toFixed(2);
const num = (value: unknown): number => Number(value ?? 0);

const CUSTOMER: MockRecord = {
  id: CUSTOMER_ID,
  code: "ACM-001",
  name: "Acme Manufacturing",
  is_active: true,
  payment_term_id: TERM_30_ID,
  credit_limit: "10000.00",
  credit_hold: false,
  credit_warn_only: false,
  currency: "GBP",
  vat_registration_number: null,
  tax_status: null,
  vat_code_id: VAT_ID,
  customer_group_id: null,
  ar_control_account_id: AR_ACCOUNT_ID,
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
  version: 2,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const WAREHOUSES: MockRecord[] = [
  {
    id: WAREHOUSE_MAIN_ID,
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
];

const LOCATIONS: MockRecord[] = [
  {
    id: LOCATION_A1_ID,
    code: "A-01-01",
    name: "Pick Face",
    warehouse_id: WAREHOUSE_MAIN_ID,
    location_type: "PICKING",
    is_virtual: false,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: LOCATION_A2_ID,
    code: "A-01-02",
    name: "Returns Bay",
    warehouse_id: WAREHOUSE_MAIN_ID,
    location_type: "STANDARD",
    is_virtual: false,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

function productRow(id: string, sku: string, description: string, typeCode: string) {
  return {
    id,
    sku,
    description,
    category_id: "00000000-0000-0000-0000-000000000601",
    category_code: "GEN",
    category_name: "General",
    type_id: "00000000-0000-0000-0000-000000000701",
    type_code: typeCode,
    type_name: typeCode === "SERVICE" ? "Service" : "Stock",
    uom_id: UOM_EA_ID,
    retail_price: typeCode === "SERVICE" ? "50.0000" : "10.0000",
    wac: "5.0000",
    lead_time_days: 3,
    net_weight_kg: "0.100",
    gross_weight_kg: "0.120",
    unit_volume_m3: "0.001",
    lot_tracked: typeCode !== "SERVICE",
    lot_policy: "FEFO",
    serial_tracked: false,
    sales_uom_id: null,
    sales_uom_conversion: null,
    vat_code_id: VAT_ID,
    expiry_tracked: false,
    default_supplier_id: null,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-02T09:00:00Z",
    updated_at: "2026-01-02T09:00:00Z",
  };
}

const PRODUCTS: MockRecord[] = [
  productRow(P_STOCK_ID, "STK-001", "Stock Widget", "STOCK"),
  productRow(P_SERVICE_ID, "SVC-001", "Installation Service", "SERVICE"),
];

const VAT_CODE: MockRecord = {
  id: VAT_ID,
  code: "STD",
  name: "Standard",
  category: "standard",
  output_account_id: null,
  input_account_id: null,
  is_active: true,
  applies_to: "SALES",
  rates: [
    { id: VAT_RATE_ID, rate_pct: "20.0000", valid_from: null, valid_to: null },
  ],
};

const AR_ACCOUNT: MockRecord = {
  id: AR_ACCOUNT_ID,
  code: "1200",
  name: "Accounts Receivable",
  account_type: "ASSET",
  is_active: true,
  is_postable: true,
  parent_id: null,
  version: 1,
  created_by: "MSBUK1",
  updated_by: "MSBUK1",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const JOURNAL: MockRecord = {
  id: JOURNAL_ID,
  journal_number: JOURNAL_NUMBER,
  journal_date: "2026-12-14",
  reference: "SALES INVOICE",
  description: "Sales invoice posting",
  reversal_of_journal_id: null,
  reversed_by_journal_id: null,
  lines: [],
  created_by: "MSBUK1",
  created_at: "2026-12-14T09:00:00Z",
};

function soLineRow(
  id: string,
  lineNumber: number,
  productId: string,
  sku: string,
  description: string,
  typeCode: string,
  quantity: string,
  invoiced: string,
  price: string,
): MockRecord {
  return {
    id,
    line_number: lineNumber,
    product_id: productId,
    product_sku: sku,
    product_description: description,
    product_type_code: typeCode,
    uom_id: UOM_EA_ID,
    uom_code: "EA",
    stock_uom_id: UOM_EA_ID,
    stock_uom_code: "EA",
    sales_uom_conversion: "1.0000",
    gross_weight_kg: "0.120",
    unit_volume_m3: "0.001",
    warehouse_id: WAREHOUSE_MAIN_ID,
    warehouse_code: "MAIN",
    quantity,
    unit_price: price,
    discount_percent: "0.0000",
    price_source: "RETAIL_PRICE",
    is_price_override: false,
    vat_code_id: VAT_ID,
    vat_rate_pct: "20.0000",
    net_amount: money(num(quantity) * num(price)),
    vat_amount: money(num(quantity) * num(price) * 0.2),
    gross_amount: money(num(quantity) * num(price) * 1.2),
    fulfilment_status: typeCode === "SERVICE" ? "service-completed" : "shipped",
    quantity_allocated: quantity,
    quantity_fulfilled: quantity,
    quantity_invoiced: invoiced,
    quantity_closed: "0.0000",
    closed_by: null,
    closed_at: null,
    close_reason: null,
    dimensions: [],
    source_document_type: null,
    source_document_id: null,
    source_line_id: null,
  };
}

function soOrderRow(
  id: string,
  number: string,
  status: number,
  statusLabel: string,
  lines: MockRecord[],
  charges: MockRecord[] = [],
): MockRecord {
  return {
    id,
    document_type: "SALES_ORDER",
    document_number: number,
    status,
    status_label: statusLabel,
    version: 4,
    currency_code: "GBP",
    customer_id: CUSTOMER_ID,
    customer_code: CUSTOMER.code,
    customer_name: CUSTOMER.name,
    customer_address_line1: CUSTOMER.address_line1,
    customer_address_line2: CUSTOMER.address_line2,
    customer_city: CUSTOMER.city,
    customer_county: CUSTOMER.county,
    customer_postcode: CUSTOMER.postcode,
    customer_country_code: CUSTOMER.country_code,
    delivery_address_line1: CUSTOMER.address_line1,
    delivery_address_line2: CUSTOMER.address_line2,
    delivery_city: CUSTOMER.city,
    delivery_county: CUSTOMER.county,
    delivery_postcode: CUSTOMER.postcode,
    delivery_country_code: CUSTOMER.country_code,
    warehouse_id: WAREHOUSE_MAIN_ID,
    warehouse_code: "MAIN",
    warehouse_name: "Main Warehouse",
    order_date: "2026-12-05",
    required_date: "2026-12-20",
    due_date: "2027-01-04",
    payment_term_id: TERM_30_ID,
    payment_term_code: "NET30",
    price_list_id: null,
    reference: null,
    line_net_total: "100.00",
    line_vat_total: "20.00",
    charge_net_total: "0.00",
    charge_vat_total: "0.00",
    grand_total: "120.00",
    acknowledged_by: "MSBUK1",
    acknowledged_at: "2026-12-06T09:00:00Z",
    credit_exposure_at_acknowledgement: "120.00",
    credit_override_reason: null,
    credit_override_by: null,
    credit_override_at: null,
    approval_id: null,
    cancelled_by: null,
    cancelled_at: null,
    cancel_reason: null,
    closed_by: null,
    closed_at: null,
    created_by: "MSBUK1",
    created_at: "2026-12-05T08:00:00Z",
    updated_at: "2026-12-06T09:00:00Z",
    lines,
    charges,
  };
}

function shipmentChargeRow(overrides: MockRecord = {}): MockRecord {
  return {
    id: "00000000-0000-0000-0000-000000004301",
    line_number: 1,
    charge_definition_id: "00000000-0000-0000-0000-000000000403",
    definition_code: "FR-OUT",
    definition_name: "Outbound freight",
    side: "SALES",
    basis: "FLAT",
    applies_per: "FULFILMENT",
    rate: "12.5000",
    basis_quantity: "1.0000",
    amount: "12.50",
    vat_code_id: VAT_ID,
    vat_rate_pct: "20.0000",
    account_role: "CHARGE_INCOME",
    source_charge_id: "charge-1",
    source_fulfilment_type: "SHIPMENT",
    source_fulfilment_id: "SHP-20261210-001",
    ...overrides,
  };
}

function shipmentRow(): MockRecord {
  return {
    id: SHP_ID,
    document_type: "SHIPMENT",
    document_number: "SHP-20261210-001",
    status: "DISPATCHED",
    version: 3,
    sales_order_id: SO_SHIP_ID,
    customer_id: CUSTOMER_ID,
    customer_name: CUSTOMER.name,
    warehouse_id: WAREHOUSE_MAIN_ID,
    warehouse_code: "MAIN",
    carrier: "DPD",
    tracking_number: "TRK-999",
    dispatch_date: "2026-12-10",
    delivery_address_line1: CUSTOMER.address_line1,
    delivery_address_line2: CUSTOMER.address_line2,
    delivery_city: CUSTOMER.city,
    delivery_county: CUSTOMER.county,
    delivery_postcode: CUSTOMER.postcode,
    delivery_country_code: CUSTOMER.country_code,
    stock_document_id: "00000000-0000-0000-0000-000000007002",
    journal_entry_id: JOURNAL_ID,
    is_invoiceable: true,
    dispatched_at: "2026-12-10T09:00:00Z",
    dispatched_by: "MSBUK1",
    created_by: "MSBUK1",
    created_at: "2026-12-10T09:00:00Z",
    updated_at: "2026-12-10T09:00:00Z",
    lines: [
      {
        id: SHP_LINE_ID,
        line_number: 1,
        sales_order_id: SO_SHIP_ID,
        sales_order_line_id: SO_LINE_STOCK_ID,
        sales_order_allocation_id: ALLOC_ID,
        product_id: P_STOCK_ID,
        product_sku: "STK-001",
        product_type_code: "STOCK",
        quantity_allocated: "10.0000",
        quantity_picked: "10.0000",
        quantity_shipped: "10.0000",
        short_pick_reason: null,
        scanned_barcode: null,
        stock_document_line_id: null,
      },
    ],
    packages: [],
    charges: [shipmentChargeRow()],
  };
}

function invoiceLineRow(
  id: string,
  lineNumber: number,
  soLineId: string,
  shipmentLineId: string | null,
  productId: string,
  sku: string,
  description: string,
  typeCode: string,
  isStock: boolean,
  quantity: string,
  unitPrice: string,
  originalLineId: string | null = null,
): MockRecord {
  const net = num(quantity) * num(unitPrice);
  const vat = net * 0.2;
  return {
    id,
    line_number: lineNumber,
    sales_order_line_id: soLineId,
    original_invoice_line_id: originalLineId,
    shipment_line_id: shipmentLineId,
    product_id: productId,
    product_sku: sku,
    product_description: description,
    product_type_code: typeCode,
    is_stock_line: isStock,
    uom_id: UOM_EA_ID,
    uom_code: "EA",
    stock_uom_id: UOM_EA_ID,
    stock_uom_code: "EA",
    sales_uom_conversion: "1.0000",
    quantity,
    quantity_stock_uom: quantity,
    unit_price: unitPrice,
    discount_percent: "0.0000",
    vat_code_id: VAT_ID,
    vat_rate_pct: "20.0000",
    net_amount: money(net),
    vat_amount: money(vat),
    gross_amount: money(net + vat),
    revenue_account_id: null,
  };
}

function invoiceDetailRow(
  id: string,
  number: string,
  invoiceType: string,
  status: string,
  salesOrderId: string,
  lines: MockRecord[],
  opts: {
    grandTotal?: string;
    openBalance?: string;
    dueDate?: string;
    shipmentIds?: string[];
    originalInvoiceId?: string | null;
    appliedAmount?: string;
    unappliedAmount?: string;
    charges?: MockRecord[];
    documentDate?: string;
    receiptAllocations?: MockRecord[];
  } = {},
): MockRecord {
  const lineNet = lines.reduce((t, l) => t + num(l.net_amount), 0);
  const lineVat = lines.reduce((t, l) => t + num(l.vat_amount), 0);
  const chargeNet = (opts.charges ?? []).reduce(
    (t, c) => t + num(c.effective_amount ?? c.amount),
    0,
  );
  const chargeVat = (opts.charges ?? []).reduce((t, c) => t + num(c.vat_amount), 0);
  const grand =
    opts.grandTotal ?? money(lineNet + lineVat + chargeNet + chargeVat);
  return {
    id,
    document_type: invoiceType === "CREDIT_NOTE" ? "SALES_CREDIT_NOTE" : "SALES_INVOICE",
    document_number: number,
    invoice_type: invoiceType,
    status,
    status_label: status,
    version: 2,
    currency_code: "GBP",
    sales_order_id: salesOrderId,
    customer_id: CUSTOMER_ID,
    warehouse_id: WAREHOUSE_MAIN_ID,
    customer_code: CUSTOMER.code,
    customer_name: CUSTOMER.name,
    shipment_id: opts.shipmentIds?.[0] ?? null,
    shipment_ids: opts.shipmentIds ?? [],
    original_invoice_id: opts.originalInvoiceId ?? null,
    ar_control_account_id: AR_ACCOUNT_ID,
    document_date: opts.documentDate ?? "2026-12-12",
    accounting_date: opts.documentDate ?? "2026-12-12",
    due_date: opts.dueDate ?? "2027-01-11",
    line_net_total: money(lineNet),
    line_vat_total: money(lineVat),
    charge_net_total: money(chargeNet),
    charge_vat_total: money(chargeVat),
    grand_total: grand,
    open_balance: opts.openBalance ?? grand,
    applied_amount: opts.appliedAmount ?? "0.00",
    unapplied_amount: opts.unappliedAmount ?? "0.00",
    party_credit_id: null,
    journal_entry_id: JOURNAL_ID,
    reversal_journal_entry_id: null,
    voided_by: null,
    voided_at: null,
    void_reason: null,
    created_by: "MSBUK1",
    created_at: "2026-12-12T09:00:00Z",
    updated_at: "2026-12-12T09:00:00Z",
    lines,
    charges: opts.charges ?? [],
    receipt_allocations: opts.receiptAllocations ?? [],
  };
}

interface State {
  orders: MockRecord[];
  shipments: MockRecord[];
  invoices: MockRecord[];
  payments: MockRecord[];
  credits: MockRecord[];
  returns: MockRecord[];
  writeOffs: MockRecord[];
  invoiceBodies: MockRecord[];
  invoiceKeys: Array<string | undefined>;
  creditNoteBodies: MockRecord[];
  paymentBodies: MockRecord[];
  writeOffBodies: MockRecord[];
  returnBodies: MockRecord[];
  receiptBodies: MockRecord[];
  creditBodies: MockRecord[];
  oldestFirstBodies: MockRecord[];
  oldestFirstKeys: Array<string | undefined>;
  voidIds: string[];
  reverseIds: string[];
  writeOffReverseIds: string[];
  counters: { invoice: number; creditNote: number; payment: number; credit: number; writeOff: number; return: number };
}

function newState(): State {
  const orders = [
    soOrderRow(SO_SHIP_ID, "SO-20261205-001", 60, "Shipped", [
      soLineRow(SO_LINE_STOCK_ID, 1, P_STOCK_ID, "STK-001", "Stock Widget", "STOCK", "10.0000", "0.0000", "10.0000"),
    ]),
    soOrderRow(SO_ACK_ID, "SO-20261205-002", 30, "Acknowledged", [
      soLineRow(SO_LINE_SERVICE_ID, 1, P_SERVICE_ID, "SVC-001", "Installation Service", "SERVICE", "2.0000", "0.0000", "50.0000"),
    ]),
    soOrderRow(SO_RET_ID, "SO-20261205-003", 70, "Invoiced", [
      soLineRow(SO_LINE_RET_ID, 1, P_STOCK_ID, "STK-001", "Stock Widget", "STOCK", "10.0000", "4.0000", "10.0000"),
    ]),
  ];
  const invoices: MockRecord[] = [
    invoiceDetailRow(
      INV1_ID,
      "SIN-20261212-001",
      "INVOICE",
      "ISSUED",
      SO_SHIP_ID,
      [invoiceLineRow(INV1_LINE_ID, 1, SO_LINE_STOCK_ID, SHP_LINE_ID, P_STOCK_ID, "STK-001", "Stock Widget", "STOCK", true, "10.0000", "10.0000")],
      { grandTotal: "120.00", openBalance: "120.00", dueDate: "2026-12-01", shipmentIds: [SHP_ID] },
    ),
    invoiceDetailRow(
      INV2_ID,
      "SIN-20261212-002",
      "INVOICE",
      "PARTIALLY_PAID",
      SO_SHIP_ID,
      [invoiceLineRow(INV2_LINE_ID, 1, SO_LINE_STOCK_ID, SHP_LINE_ID, P_STOCK_ID, "STK-001", "Stock Widget", "STOCK", true, "10.0000", "10.0000")],
      {
        grandTotal: "120.00",
        openBalance: "60.00",
        dueDate: "2027-01-15",
        shipmentIds: [SHP_ID],
        receiptAllocations: [
          {
            id: "00000000-0000-0000-0000-000000008101",
            source_payment_id: PAY_SEED_ID,
            source_document_number: "RCP-20261213-001",
            party_credit_id: null,
            source_type: "CASH",
            amount: "60.00",
            status: "ACTIVE",
            receipt_amount: "60.00",
            receipt_unallocated_amount: "0.00",
          },
        ],
      },
    ),
    invoiceDetailRow(
      INV3_ID,
      "SIN-20261212-003",
      "INVOICE",
      "ISSUED",
      SO_SHIP_ID,
      [invoiceLineRow(INV3_LINE_ID, 1, SO_LINE_STOCK_ID, SHP_LINE_ID, P_STOCK_ID, "STK-001", "Stock Widget", "STOCK", true, "7.5000", "10.0000")],
      { grandTotal: "90.00", openBalance: "90.00", dueDate: "2027-01-11", shipmentIds: [SHP_ID] },
    ),
    invoiceDetailRow(
      INV_RET_ID,
      "SIN-20261212-004",
      "INVOICE",
      "ISSUED",
      SO_RET_ID,
      [invoiceLineRow(INV_RET_LINE_ID, 1, SO_LINE_RET_ID, SHP_LINE_ID, P_STOCK_ID, "STK-001", "Stock Widget", "STOCK", true, "4.0000", "10.0000")],
      { grandTotal: "48.00", openBalance: "48.00", dueDate: "2027-01-11", shipmentIds: [SHP_ID] },
    ),
  ];
  const payments: MockRecord[] = [
    {
      id: PAY_SEED_ID,
      document_type: "PAYMENT",
      document_number: "RCP-20261213-001",
      status: "POSTED",
      status_label: "Posted",
      version: 1,
      currency_code: "GBP",
      payment_type: "RECEIPT",
      party_type: "CUSTOMER",
      source_type: "MANUAL",
      supplier_id: null,
      customer_id: CUSTOMER_ID,
      payment_method_id: METHOD_BACS_ID,
      ap_gl_account_id: null,
      ar_gl_account_id: AR_ACCOUNT_ID,
      bank_gl_account_id: null,
      amount: "60.00",
      allocated_amount: "60.00",
      unallocated_amount: "0.00",
      is_prepayment: false,
      reference: "SEED",
      document_date: "2026-12-13",
      accounting_date: "2026-12-13",
      is_late: false,
      journal_entry_id: JOURNAL_ID,
      reversal_journal_entry_id: null,
      party_credit_id: null,
      reversed_by: null,
      reversed_at: null,
      reversal_reason: null,
      created_by: "MSBUK1",
      created_at: "2026-12-13T09:00:00Z",
      updated_at: "2026-12-13T09:00:00Z",
      allocations: [
        {
          id: "00000000-0000-0000-0000-000000008101",
          payment_id: PAY_SEED_ID,
          party_credit_id: null,
          purchase_invoice_id: null,
          sales_invoice_id: INV2_ID,
          source_type: "CASH",
          amount: "60.00",
          status: "ACTIVE",
          reversed_by: null,
          reversed_at: null,
        },
      ],
    },
  ];
  const credits: MockRecord[] = [
    {
      id: CREDIT_SEED_ID,
      party_type: "CUSTOMER",
      supplier_id: null,
      customer_id: CUSTOMER_ID,
      status: "OPEN",
      version: 1,
      amount: "30.00",
      applied_amount: "0.00",
      remaining_amount: "30.00",
      source_payment_id: null,
      reference: "CREDIT NOTE EXCESS",
      created_by: "MSBUK1",
      created_at: "2026-12-13T09:00:00Z",
      updated_at: "2026-12-13T09:00:00Z",
    },
  ];
  const returns: MockRecord[] = [
    {
      id: RETURN_SEED_ID,
      document_type: "SALES_RETURN",
      document_number: "RMA-20261213-001",
      status: "OPEN",
      status_label: "Open",
      version: 1,
      sales_order_id: SO_RET_ID,
      sales_invoice_id: INV_RET_ID,
      customer_id: CUSTOMER_ID,
      warehouse_id: WAREHOUSE_MAIN_ID,
      rma_reference: "REF-1",
      reason_code: "DAMAGED",
      reason_text: null,
      requires_stock_receipt: true,
      is_complete: false,
      stock_document_id: null,
      stock_journal_entry_id: null,
      credit_note_id: null,
      received_by: null,
      received_at: null,
      credited_by: null,
      credited_at: null,
      created_by: "MSBUK1",
      created_at: "2026-12-13T09:00:00Z",
      updated_at: "2026-12-13T09:00:00Z",
      lines: [
        {
          id: RETURN_SEED_LINE_ID,
          line_number: 1,
          sales_order_line_id: SO_LINE_RET_ID,
          sales_invoice_line_id: INV_RET_LINE_ID,
          shipment_line_id: SHP_LINE_ID,
          product_id: P_STOCK_ID,
          product_sku: "STK-001",
          product_type_code: "STOCK",
          is_stocked: true,
          disposition: "RESTOCK",
          quantity: "2.0000",
          quantity_stock_uom: "2.0000",
          warehouse_id: WAREHOUSE_MAIN_ID,
          location_id: null,
          lot_id: null,
          lot_number: "LOT-1001",
          serial_number: null,
          untraceable_reason: null,
          unit_cost: null,
          stock_document_line_id: null,
          credited_quantity: "0.0000",
        },
      ],
    },
  ];
  return {
    orders,
    shipments: [shipmentRow()],
    invoices,
    payments,
    credits,
    returns,
    writeOffs: [],
    invoiceBodies: [],
    invoiceKeys: [],
    creditNoteBodies: [],
    paymentBodies: [],
    writeOffBodies: [],
    returnBodies: [],
    receiptBodies: [],
    creditBodies: [],
    oldestFirstBodies: [],
    oldestFirstKeys: [],
    voidIds: [],
    reverseIds: [],
    writeOffReverseIds: [],
    counters: { invoice: 900, creditNote: 800, payment: 900, credit: 900, writeOff: 900, return: 900 },
  };
}

function recomputeInvoice(state: State, invoice: MockRecord): void {
  const id = String(invoice.id);
  const grand = num(invoice.grand_total);
  let paid = 0;
  for (const payment of state.payments) {
    if (payment.status !== "POSTED") continue;
    for (const a of (payment.allocations as MockRecord[]) ?? []) {
      if (a.sales_invoice_id === id && a.status === "ACTIVE") paid += num(a.amount);
    }
  }
  let credited = 0;
  for (const inv of state.invoices) {
    if (inv.original_invoice_id === id && inv.invoice_type === "CREDIT_NOTE" && inv.status !== "VOID") {
      credited += num(inv.applied_amount);
    }
  }
  let written = 0;
  for (const wo of state.writeOffs) {
    if (wo.sales_invoice_id === id && wo.status === "ACTIVE") written += num(wo.amount);
  }
  const open = Math.max(grand - paid - credited - written, 0);
  invoice.open_balance = money(open);
  if (invoice.invoice_type === "INVOICE" && invoice.status !== "VOID") {
    if (written > 0 && open <= 0) invoice.status = "WRITTEN_OFF";
    else if (open <= 0) invoice.status = "PAID";
    else if (paid + credited + written > 0) invoice.status = "PARTIALLY_PAID";
    else invoice.status = "ISSUED";
  }
}

function invoiceListRow(detail: MockRecord): MockRecord {
  const { lines: _l, charges: _c, shipment_ids: _s, ...rest } = detail;
  void _l;
  void _c;
  void _s;
  return rest;
}

function shipmentListRow(row: MockRecord): MockRecord {
  const { lines: _l, packages: _p, charges: _c, ...rest } = row;
  void _l;
  void _p;
  void _c;
  return rest;
}

function orderListRow(row: MockRecord): MockRecord {
  const { lines: _l, charges: _c, ...rest } = row;
  void _l;
  void _c;
  return rest;
}

async function setup(page: Page, permissions: string[] = FULL_PERMISSIONS) {
  const state = newState();
  await page.route("**/api/v1/**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const fulfill = (body: unknown, status = 200, etag?: string) =>
      route.fulfill({
        status,
        contentType: "application/json",
        headers: etag ? { ETag: etag } : undefined,
        body: typeof body === "string" ? body : JSON.stringify(body),
      });
    const bodyJson = (): MockRecord => {
      try {
        return (request.postDataJSON() ?? {}) as MockRecord;
      } catch {
        return {};
      }
    };

    // Auth / health
    if (path === "/api/v1/auth/session") {
      return fulfill(
        JSON.stringify({
          status: "authenticated",
          user: wireUser(authUser(permissions)),
        }),
      );
    }
    if (path === "/api/v1/auth/preferences") {
      return fulfill(
        JSON.stringify({
          status: "authenticated",
          user: wireUser(authUser(permissions)),
        }),
      );
    }
    if (path === "/api/v1/auth/sign-out") return fulfill("", 204);
    if (path === "/api/v1/health") return fulfill({ status: "ok" });

    // Master data
    if (path === "/api/v1/customers" && method === "GET") return fulfill(pagePayload([CUSTOMER]));
    const customerDetail = path.match(/^\/api\/v1\/customers\/([^/]+)$/);
    if (customerDetail && method === "GET") return fulfill(CUSTOMER, 200, '"2"');
    if (path === "/api/v1/payment-methods" && method === "GET") {
      return fulfill(
        pagePayload([
          { id: METHOD_BACS_ID, code: "BACS", name: "Bank Transfer", is_active: true },
        ]),
      );
    }
    if (path === "/api/v1/payment-terms" && method === "GET") {
      return fulfill(
        pagePayload([
          {
            id: TERM_30_ID,
            code: "NET30",
            name: "Net 30",
            days: 30,
            valid_from: null,
            valid_to: null,
            is_active: true,
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
          },
        ]),
      );
    }
    if (path === "/api/v1/warehouses" && method === "GET") return fulfill(pagePayload(WAREHOUSES));
    if (path === "/api/v1/locations" && method === "GET") {
      const wh = url.searchParams.get("warehouse_id");
      const rows = wh ? LOCATIONS.filter((r) => r.warehouse_id === wh) : LOCATIONS;
      return fulfill(pagePayload(rows));
    }
    if (path === "/api/v1/products" && method === "GET") return fulfill(pagePayload(PRODUCTS));
    if (path === "/api/v1/uoms" && method === "GET") {
      return fulfill(
        pagePayload([
          {
            id: UOM_EA_ID,
            code: "EA",
            description: "Each",
            precision: 4,
            base_uom_id: null,
            conversion_factor: null,
            is_active: true,
            version: 1,
            created_by: "MSBUK1",
            updated_by: "MSBUK1",
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
          },
        ]),
      );
    }
    if (path === "/api/v1/vat-codes" && method === "GET") return fulfill(pagePayload([VAT_CODE]));
    if (path === "/api/v1/accounts" && method === "GET") return fulfill(pagePayload([AR_ACCOUNT]));
    if (path === "/api/v1/price-lists" && method === "GET") return fulfill(pagePayload([]));
    if (path === "/api/v1/dimensions" && method === "GET") return fulfill(pagePayload([]));
    if (path === "/api/v1/charge-definitions" && method === "GET") return fulfill(pagePayload([]));
    if (path === "/api/v1/accounting-settings" && method === "GET") {
      return fulfill({
        fiscal_year_start_month: 4,
        ap_cutoff_days: 5,
        grni_account_id: null,
        vat_clearing_account_id: null,
        year_end_clearing_account_id: null,
        payment_run_sun: null,
        originating_sort_code: null,
        originating_account_number: null,
        over_receipt_tolerance_percent: "0",
        over_receipt_tolerance_quantity: "0",
        invoice_price_tolerance_percent: "0",
        sales_leadtime_days: 5,
      });
    }
    if (path === "/api/v1/pricing/preview" && method === "POST") {
      return fulfill({
        unit_price: "10.0000",
        discount_pct: "0.0000",
        line_total: "100.00",
        source: "RETAIL_PRICE",
        matched_min_qty: null,
        price_list_id: null,
        price_list_name: null,
      });
    }
    const journalMatch = path.match(/^\/api\/v1\/journals\/([^/]+)$/);
    if (journalMatch && method === "GET") {
      return fulfill({ ...JOURNAL, id: journalMatch[1] });
    }
    if (path.startsWith("/api/v1/records/")) return fulfill(pagePayload([]));
    if (path === "/api/v1/stock/balances") return fulfill(pagePayload([]));

    // Sales orders + allocations
    if (path === "/api/v1/sales-orders" && method === "GET") {
      return fulfill({
        data: state.orders.map(orderListRow),
        pagination: { page: 1, page_size: 100, total: state.orders.length, pages: 1 },
        summary: {
          open_so_count: state.orders.length,
          open_customer_count: 1,
          value_on_order: "120.00",
          overdue_count: 0,
        },
      });
    }
    const soAllocations = path.match(/^\/api\/v1\/sales-orders\/([^/]+)\/allocations$/);
    if (soAllocations && method === "GET") return fulfill(pagePayload([]));
    const soDetail = path.match(/^\/api\/v1\/sales-orders\/([^/]+)$/);
    if (soDetail && method === "GET") {
      const order = state.orders.find((r) => r.id === soDetail[1]);
      if (!order) return fulfill(errorBody("Sales order not found.", "not_found"), 404);
      return fulfill(order, 200, `"${String(order.version)}"`);
    }

    // Shipments
    if (path === "/api/v1/shipments" && method === "GET") {
      const soParam = url.searchParams.get("sales_order_id");
      let rows = state.shipments;
      if (soParam) rows = rows.filter((r) => r.sales_order_id === soParam);
      return fulfill(pagePayload(rows.map(shipmentListRow)));
    }
    const shipmentDetail = path.match(/^\/api\/v1\/shipments\/([^/]+)$/);
    if (shipmentDetail && method === "GET") {
      const row = state.shipments.find((r) => r.id === shipmentDetail[1]);
      if (!row) return fulfill(errorBody("Shipment not found.", "not_found"), 404);
      return fulfill(row, 200, `"${String(row.version)}"`);
    }

    // ---- Sales invoices ----
    if (path === "/api/v1/sales-invoices/aging" && method === "GET") {
      return fulfill({
        groups: [
          {
            ar_control_account_id: AR_ACCOUNT_ID,
            ar_control_account_code: "1200",
            total_open: "180.00",
            customers: [
              {
                customer_id: CUSTOMER_ID,
                customer_code: "ACM-001",
                customer_name: "Acme Manufacturing",
                total_open: "180.00",
                invoices: [
                  {
                    invoice_id: INV1_ID,
                    document_number: "SIN-20261212-001",
                    status: "ISSUED",
                    due_date: "2026-12-01",
                    open_balance: "120.00",
                    is_overdue: true,
                  },
                  {
                    invoice_id: INV2_ID,
                    document_number: "SIN-20261212-002",
                    status: "PARTIALLY_PAID",
                    due_date: "2027-01-15",
                    open_balance: "60.00",
                    is_overdue: false,
                  },
                ],
              },
            ],
          },
        ],
        grand_total_open: "180.00",
      });
    }
    if (path === "/api/v1/sales-invoices" && method === "GET") {
      const soParam = url.searchParams.get("sales_order_id");
      const customerParam = url.searchParams.get("customer_id");
      const typeParam = url.searchParams.get("invoice_type");
      const statusParam = url.searchParams.get("status");
      const searchParam = (url.searchParams.get("search") ?? "").toLowerCase();
      let rows = state.invoices;
      if (soParam) rows = rows.filter((r) => r.sales_order_id === soParam);
      if (customerParam) rows = rows.filter((r) => r.customer_id === customerParam);
      if (typeParam) rows = rows.filter((r) => r.invoice_type === typeParam);
      if (statusParam) rows = rows.filter((r) => r.status === statusParam);
      if (searchParam) {
        rows = rows.filter((r) =>
          String(r.document_number).toLowerCase().includes(searchParam),
        );
      }
      return fulfill(pagePayload(rows.map(invoiceListRow)));
    }
    if (path === "/api/v1/sales-invoices" && method === "POST") {
      const body = bodyJson();
      state.invoiceBodies.push(body);
      state.invoiceKeys.push(request.headers()["idempotency-key"]);
      const order = state.orders.find((r) => r.id === body.sales_order_id) as MockRecord;
      const soLines = (order?.lines as MockRecord[]) ?? [];
      const lines: MockRecord[] = [];
      const shipmentIds = new Set<string>();
      let shipmentCharge: MockRecord | null = null;
      for (const raw of (body.lines as MockRecord[]) ?? []) {
        const soLine = soLines.find((l) => l.id === raw.sales_order_line_id) ?? {};
        const idx = lines.length + 1;
        const shipmentLineId = (raw.shipment_line_id as string | null) ?? null;
        if (shipmentLineId) shipmentIds.add(SHP_ID);
        lines.push(
          invoiceLineRow(
            `inv-line-${Date.now()}-${idx}`,
            idx,
            String(raw.sales_order_line_id),
            shipmentLineId,
            String(soLine.product_id ?? P_STOCK_ID),
            String(soLine.product_sku ?? "STK-001"),
            String(soLine.product_description ?? "Stock Widget"),
            String(soLine.product_type_code ?? "STOCK"),
            String(soLine.product_type_code ?? "STOCK") !== "SERVICE",
            String(raw.quantity),
            String(soLine.unit_price ?? "10.0000"),
          ),
        );
        if (shipmentLineId) {
          shipmentCharge = {
            ...shipmentChargeRow(),
            id: `inv-charge-${idx}`,
            effective_amount: "12.50",
            vat_amount: "2.50",
            gross_amount: "15.00",
            source_sales_order_charge_id: null,
          };
        }
      }
      state.counters.invoice += 1;
      const charges = shipmentCharge ? [shipmentCharge] : [];
      const created = invoiceDetailRow(
        `00000000-0000-0000-0000-0000000079${String(state.counters.invoice).slice(-2)}`,
        `SIN-20261214-${String(state.counters.invoice).padStart(3, "0")}`,
        "INVOICE",
        "ISSUED",
        String(body.sales_order_id),
        lines,
        {
          documentDate: String(body.document_date ?? "2026-12-14"),
          dueDate: "2027-01-13",
          shipmentIds: [...shipmentIds],
          charges,
        },
      );
      created.id = `created-invoice-${state.counters.invoice}`;
      state.invoices.push(created);
      // Roll the SO line invoiced qty up like the server write path.
      if (order) {
        for (const raw of (body.lines as MockRecord[]) ?? []) {
          const soLine = (order.lines as MockRecord[]).find(
            (l) => l.id === raw.sales_order_line_id,
          );
          if (soLine) {
            soLine.quantity_invoiced = money(
              num(soLine.quantity_invoiced) + num(raw.quantity),
            );
          }
        }
      }
      return fulfill(created, 201, '"1"');
    }
    const writeOffsPath = path.match(/^\/api\/v1\/sales-invoices\/([^/]+)\/write-offs$/);
    if (writeOffsPath && method === "GET") {
      return fulfill(
        state.writeOffs.filter((r) => r.sales_invoice_id === writeOffsPath[1]),
      );
    }
    if (writeOffsPath && method === "POST") {
      const body = bodyJson();
      state.writeOffBodies.push(body);
      const invoice = state.invoices.find((r) => r.id === writeOffsPath[1]);
      if (!invoice) return fulfill(errorBody("Sales invoice not found.", "not_found"), 404);
      state.counters.writeOff += 1;
      const allocation: MockRecord = {
        id: `writeoff-${state.counters.writeOff}`,
        journal_entry_id: JOURNAL_ID,
        reversal_journal_entry_id: null,
        sales_invoice_id: writeOffsPath[1],
        amount: String(body.amount),
        reason_code: String(body.reason_code),
        reason_text: String(body.reason_text),
        status: "ACTIVE",
        write_off_account_id: null,
        ar_control_account_id: AR_ACCOUNT_ID,
        reversed_by: null,
        reversed_at: null,
        reversal_reason: null,
        created_by: "MSBUK1",
        created_at: "2026-12-14T09:00:00Z",
        updated_at: "2026-12-14T09:00:00Z",
      };
      state.writeOffs.push(allocation);
      recomputeInvoice(state, invoice);
      return fulfill(allocation, 201, '"1"');
    }
    const voidPath = path.match(/^\/api\/v1\/sales-invoices\/([^/]+)\/void$/);
    if (voidPath && method === "POST") {
      const invoice = state.invoices.find((r) => r.id === voidPath[1]);
      if (!invoice) return fulfill(errorBody("Sales invoice not found.", "not_found"), 404);
      const hasLiveAllocation = state.payments.some(
        (p) =>
          p.status === "POSTED" &&
          ((p.allocations as MockRecord[]) ?? []).some(
            (a) => a.sales_invoice_id === voidPath[1] && a.status === "ACTIVE",
          ),
      );
      if (hasLiveAllocation) {
        return fulfill(
          errorBody(
            "This sales invoice has live receipt allocations and cannot be voided. Reverse the receipt first.",
            "conflict",
          ),
          409,
        );
      }
      invoice.status = "VOID";
      invoice.voided_by = "MSBUK1";
      invoice.voided_at = "2026-12-14T09:00:00Z";
      invoice.reversal_journal_entry_id = JOURNAL_ID;
      invoice.version = num(invoice.version) + 1;
      state.voidIds.push(voidPath[1]);
      return fulfill(invoice, 200, `"${String(invoice.version)}"`);
    }
    const invoiceDetail = path.match(/^\/api\/v1\/sales-invoices\/([^/]+)$/);
    if (invoiceDetail && method === "GET") {
      const row = state.invoices.find((r) => r.id === invoiceDetail[1]);
      if (!row) return fulfill(errorBody("Sales invoice not found.", "not_found"), 404);
      return fulfill(row, 200, `"${String(row.version)}"`);
    }

    // Credit notes
    if (path === "/api/v1/sales-credit-notes" && method === "POST") {
      const body = bodyJson();
      state.creditNoteBodies.push(body);
      const original = state.invoices.find((r) => r.id === body.original_invoice_id) as MockRecord;
      const originalLines = (original?.lines as MockRecord[]) ?? [];
      const lines: MockRecord[] = [];
      for (const raw of (body.lines as MockRecord[]) ?? []) {
        const orig = originalLines.find((l) => l.id === raw.sales_invoice_line_id) ?? {};
        lines.push(
          invoiceLineRow(
            `credit-line-${lines.length + 1}`,
            lines.length + 1,
            String(orig.sales_order_line_id ?? ""),
            (orig.shipment_line_id as string | null) ?? null,
            String(orig.product_id ?? P_STOCK_ID),
            String(orig.product_sku ?? "STK-001"),
            String(orig.product_description ?? "Stock Widget"),
            String(orig.product_type_code ?? "STOCK"),
            Boolean(orig.is_stock_line),
            String(raw.quantity),
            String(orig.unit_price ?? "10.0000"),
            String(raw.sales_invoice_line_id),
          ),
        );
      }
      const lineGross = lines.reduce((t, l) => t + num(l.gross_amount), 0);
      const originalOpen = num(original?.open_balance ?? 0);
      const applied = Math.min(lineGross, originalOpen);
      const unapplied = Math.max(lineGross - applied, 0);
      state.counters.creditNote += 1;
      const created = invoiceDetailRow(
        `created-credit-${state.counters.creditNote}`,
        `SCN-20261214-${String(state.counters.creditNote).padStart(3, "0")}`,
        "CREDIT_NOTE",
        "ISSUED",
        String(original?.sales_order_id ?? ""),
        lines,
        {
          documentDate: String(body.document_date ?? "2026-12-14"),
          dueDate: String(body.document_date ?? "2026-12-14"),
          grandTotal: money(lineGross),
          openBalance: "0.00",
          appliedAmount: money(applied),
          unappliedAmount: money(unapplied),
          originalInvoiceId: String(body.original_invoice_id),
          shipmentIds: (original?.shipment_ids as string[]) ?? [],
        },
      );
      state.invoices.push(created);
      if (original) recomputeInvoice(state, original);
      return fulfill(created, 201, '"1"');
    }

    // Write-off reversal
    const woReverse = path.match(/^\/api\/v1\/write-offs\/([^/]+)\/reverse$/);
    if (woReverse && method === "POST") {
      const allocation = state.writeOffs.find((r) => r.id === woReverse[1]);
      if (!allocation) return fulfill(errorBody("Write-off allocation not found.", "not_found"), 404);
      allocation.status = "REVERSED";
      allocation.reversal_journal_entry_id = JOURNAL_ID;
      allocation.reversed_by = "MSBUK1";
      allocation.reversed_at = "2026-12-14T09:00:00Z";
      state.writeOffReverseIds.push(woReverse[1]);
      const invoice = state.invoices.find((r) => r.id === allocation.sales_invoice_id);
      if (invoice) recomputeInvoice(state, invoice);
      return fulfill(allocation, 200, '"1"');
    }

    // ---- Payments / receipts ----
    if (path === "/api/v1/payments" && method === "GET") {
      const customerParam = url.searchParams.get("customer_id");
      const typeParam = url.searchParams.get("payment_type");
      const statusParam = url.searchParams.get("status");
      let rows = state.payments;
      if (customerParam) rows = rows.filter((r) => r.customer_id === customerParam);
      if (typeParam) rows = rows.filter((r) => r.payment_type === typeParam);
      if (statusParam) rows = rows.filter((r) => r.status === statusParam);
      return fulfill(
        pagePayload(
          rows.map((r) => {
            const { allocations: _a, ...rest } = r;
            void _a;
            return rest;
          }),
        ),
      );
    }
    if (path === "/api/v1/payments" && method === "POST") {
      const body = bodyJson();
      state.paymentBodies.push(body);
      state.counters.payment += 1;
      const paymentId = `created-receipt-${state.counters.payment}`;
      const allocations: MockRecord[] = [];
      let cashAllocated = 0;
      for (const [index, raw] of ((body.allocations as MockRecord[]) ?? []).entries()) {
        const fromCredit = Boolean(raw.party_credit_id);
        if (!fromCredit) cashAllocated += num(raw.amount);
        allocations.push({
          id: `receipt-alloc-${state.counters.payment}-${index}`,
          payment_id: paymentId,
          party_credit_id: raw.party_credit_id ?? null,
          purchase_invoice_id: null,
          sales_invoice_id: raw.sales_invoice_id ?? null,
          source_type: fromCredit ? "PARTY_CREDIT" : "CASH",
          amount: String(raw.amount),
          status: "ACTIVE",
          reversed_by: null,
          reversed_at: null,
        });
        if (fromCredit) {
          const credit = state.credits.find((c) => c.id === raw.party_credit_id);
          if (credit) {
            credit.applied_amount = money(num(credit.applied_amount) + num(raw.amount));
            credit.remaining_amount = money(num(credit.remaining_amount) - num(raw.amount));
            if (num(credit.remaining_amount) <= 0) credit.status = "EXHAUSTED";
          }
        }
      }
      const amount = num(body.amount);
      const unallocated = Math.max(amount - cashAllocated, 0);
      let partyCreditId: string | null = null;
      if (unallocated > 0) {
        state.counters.credit += 1;
        partyCreditId = `created-credit-${state.counters.credit}`;
        state.credits.push({
          id: partyCreditId,
          party_type: "CUSTOMER",
          supplier_id: null,
          customer_id: body.customer_id ?? CUSTOMER_ID,
          status: "OPEN",
          version: 1,
          amount: money(unallocated),
          applied_amount: "0.00",
          remaining_amount: money(unallocated),
          source_payment_id: paymentId,
          reference: null,
          created_by: "MSBUK1",
          created_at: "2026-12-14T09:00:00Z",
          updated_at: "2026-12-14T09:00:00Z",
        });
      }
      const payment: MockRecord = {
        id: paymentId,
        document_type: "PAYMENT",
        document_number: `RCP-20261214-${String(state.counters.payment).padStart(3, "0")}`,
        status: "POSTED",
        status_label: "Posted",
        version: 1,
        currency_code: "GBP",
        payment_type: String(body.payment_type ?? "RECEIPT"),
        party_type: "CUSTOMER",
        source_type: "MANUAL",
        supplier_id: null,
        customer_id: body.customer_id ?? CUSTOMER_ID,
        payment_method_id: String(body.payment_method_id),
        ap_gl_account_id: null,
        ar_gl_account_id: AR_ACCOUNT_ID,
        bank_gl_account_id: null,
        amount: money(amount),
        allocated_amount: money(cashAllocated),
        unallocated_amount: money(unallocated),
        is_prepayment: Boolean(body.is_prepayment),
        reference: body.reference ?? null,
        document_date: String(body.document_date ?? "2026-12-14"),
        accounting_date: String(body.document_date ?? "2026-12-14"),
        is_late: false,
        journal_entry_id: JOURNAL_ID,
        reversal_journal_entry_id: null,
        party_credit_id: partyCreditId,
        reversed_by: null,
        reversed_at: null,
        reversal_reason: null,
        created_by: "MSBUK1",
        created_at: "2026-12-14T09:00:00Z",
        updated_at: "2026-12-14T09:00:00Z",
        allocations,
      };
      state.payments.push(payment);
      for (const a of allocations) {
        const invoice = state.invoices.find((r) => r.id === a.sales_invoice_id);
        if (invoice) recomputeInvoice(state, invoice);
      }
      return fulfill(payment, 201, '"1"');
    }
    const paymentReverse = path.match(/^\/api\/v1\/payments\/([^/]+)\/reverse$/);
    if (paymentReverse && method === "POST") {
      const payment = state.payments.find((r) => r.id === paymentReverse[1]);
      if (!payment) return fulfill(errorBody("Payment not found.", "not_found"), 404);
      payment.status = "REVERSED";
      payment.reversed_by = "MSBUK1";
      payment.reversed_at = "2026-12-14T09:00:00Z";
      payment.reversal_journal_entry_id = JOURNAL_ID;
      for (const a of (payment.allocations as MockRecord[]) ?? []) a.status = "REVERSED";
      state.reverseIds.push(paymentReverse[1]);
      for (const a of (payment.allocations as MockRecord[]) ?? []) {
        const invoice = state.invoices.find((r) => r.id === a.sales_invoice_id);
        if (invoice) recomputeInvoice(state, invoice);
      }
      return fulfill(payment, 200, `"${String(payment.version)}"`);
    }
    const paymentDetailPath = path.match(/^\/api\/v1\/payments\/([^/]+)$/);
    if (paymentDetailPath && method === "GET") {
      const row = state.payments.find((r) => r.id === paymentDetailPath[1]);
      if (!row) return fulfill(errorBody("Payment not found.", "not_found"), 404);
      return fulfill(row, 200, `"${String(row.version)}"`);
    }

    // Party credits
    if (path === "/api/v1/party-credits" && method === "GET") {
      const customerParam = url.searchParams.get("customer_id");
      const statusParam = url.searchParams.get("status");
      const partyParam = url.searchParams.get("party_type");
      let rows = state.credits;
      if (customerParam) rows = rows.filter((r) => r.customer_id === customerParam);
      if (statusParam) rows = rows.filter((r) => r.status === statusParam);
      if (partyParam) rows = rows.filter((r) => r.party_type === partyParam);
      return fulfill(pagePayload(rows));
    }
    const creditApply = path.match(/^\/api\/v1\/party-credits\/([^/]+)\/apply$/);
    if (creditApply && method === "POST") {
      const body = bodyJson();
      state.creditBodies.push(body);
      const credit = state.credits.find((r) => r.id === creditApply[1]);
      if (!credit) return fulfill(errorBody("Party credit not found.", "not_found"), 404);
      const invoice = state.invoices.find((r) => r.id === body.sales_invoice_id) as MockRecord;
      credit.applied_amount = money(num(credit.applied_amount) + num(body.amount));
      credit.remaining_amount = money(num(credit.remaining_amount) - num(body.amount));
      if (num(credit.remaining_amount) <= 0) credit.status = "EXHAUSTED";
      else credit.status = "OPEN";
      // Record the application as a payment-less allocation effect by
      // adjusting via a synthetic posted payment is overkill; reduce
      // the invoice directly and remember via open balance recompute
      // inputs: simplest is to deduct here.
      if (invoice) {
        invoice.open_balance = money(Math.max(num(invoice.open_balance) - num(body.amount), 0));
        invoice.status =
          num(invoice.open_balance) <= 0
            ? "PAID"
            : "PARTIALLY_PAID";
      }
      return fulfill({
        id: credit.id,
        status: credit.status,
        amount: credit.amount,
        applied_amount: credit.applied_amount,
        remaining_amount: credit.remaining_amount,
        allocation_id: "applied-alloc-1",
        purchase_invoice_id: null,
        sales_invoice_id: body.sales_invoice_id ?? null,
        invoice_status: invoice?.status ?? "PARTIALLY_PAID",
        invoice_open_balance: invoice?.open_balance ?? "0.00",
      });
    }
    const creditApplyOldest = path.match(
      /^\/api\/v1\/party-credits\/([^/]+)\/apply-oldest-first$/,
    );
    if (creditApplyOldest && method === "POST") {
      const body = bodyJson();
      state.oldestFirstBodies.push(body);
      state.oldestFirstKeys.push(request.headers()["idempotency-key"]);
      const credit = state.credits.find(
        (r) => r.id === creditApplyOldest[1],
      ) as MockRecord | undefined;
      if (!credit) {
        return fulfill(errorBody("Party credit not found.", "not_found"), 404);
      }
      const requested = num(body.amount);
      const openInvoices = state.invoices
        .filter(
          (row) =>
            row.invoice_type === "INVOICE" &&
            row.customer_id === credit.customer_id &&
            (row.status === "ISSUED" || row.status === "PARTIALLY_PAID") &&
            num(row.open_balance) > 0,
        )
        .sort((a, b) => {
          const dateCompare = String(a.document_date).localeCompare(
            String(b.document_date),
          );
          if (dateCompare !== 0) return dateCompare;
          return String(a.document_number).localeCompare(
            String(b.document_number),
          );
        });
      let remainingToApply = requested;
      const applications: MockRecord[] = [];
      for (const invoice of openInvoices) {
        if (remainingToApply <= 0) break;
        const open = num(invoice.open_balance);
        const applied = Math.min(open, remainingToApply);
        if (applied <= 0) continue;
        remainingToApply =
          Math.round((remainingToApply - applied) * 100) / 100;
        invoice.open_balance = money(Math.max(open - applied, 0));
        invoice.status =
          num(invoice.open_balance) <= 0 ? "PAID" : "PARTIALLY_PAID";
        applications.push({
          allocation_id: `oldest-alloc-${applications.length + 1}`,
          sales_invoice_id: invoice.id,
          document_number: invoice.document_number,
          invoice_status: invoice.status,
          invoice_open_balance: invoice.open_balance,
          amount: money(applied),
        });
      }
      const appliedTotal = applications.reduce(
        (total, application) => total + num(application.amount),
        0,
      );
      credit.applied_amount = money(
        num(credit.applied_amount) + appliedTotal,
      );
      credit.remaining_amount = money(
        num(credit.remaining_amount) - appliedTotal,
      );
      credit.status =
        num(credit.remaining_amount) <= 0 ? "APPLIED" : "OPEN";
      return fulfill({
        id: credit.id,
        status: credit.status,
        amount: credit.amount,
        applied_amount: credit.applied_amount,
        remaining_amount: credit.remaining_amount,
        amount_requested: money(requested),
        amount_applied: money(appliedTotal),
        applications,
      });
    }

    // ---- Sales returns ----
    if (path === "/api/v1/sales-returns" && method === "GET") {
      const soParam = url.searchParams.get("sales_order_id");
      const statusParam = url.searchParams.get("status");
      const searchParam = (url.searchParams.get("search") ?? "").toLowerCase();
      let rows = state.returns;
      if (soParam) rows = rows.filter((r) => r.sales_order_id === soParam);
      if (statusParam) rows = rows.filter((r) => r.status === statusParam);
      if (searchParam) {
        rows = rows.filter((r) =>
          `${r.document_number} ${r.rma_reference}`.toLowerCase().includes(searchParam),
        );
      }
      return fulfill(
        pagePayload(
          rows.map((r) => {
            const { lines: _l, ...rest } = r;
            void _l;
            return rest;
          }),
        ),
      );
    }
    if (path === "/api/v1/sales-returns" && method === "POST") {
      const body = bodyJson();
      state.returnBodies.push(body);
      const order = state.orders.find((r) => r.id === body.sales_order_id) as MockRecord;
      const soLines = (order?.lines as MockRecord[]) ?? [];
      const lines: MockRecord[] = [];
      let requiresStock = false;
      for (const raw of (body.lines as MockRecord[]) ?? []) {
        const soLine = soLines.find((l) => l.id === raw.sales_order_line_id) ?? {};
        const stocked = Boolean(raw.is_stocked);
        const disposition = (raw.disposition as string | null) ?? null;
        if (stocked && (disposition === "RESTOCK" || disposition === "QUARANTINE")) {
          requiresStock = true;
        }
        lines.push({
          id: `created-return-line-${lines.length + 1}`,
          line_number: lines.length + 1,
          sales_order_line_id: String(raw.sales_order_line_id),
          sales_invoice_line_id: raw.sales_invoice_line_id ?? null,
          shipment_line_id: raw.shipment_line_id ?? null,
          product_id: String(soLine.product_id ?? P_STOCK_ID),
          product_sku: String(soLine.product_sku ?? "STK-001"),
          product_type_code: String(soLine.product_type_code ?? "STOCK"),
          is_stocked: stocked,
          disposition,
          quantity: String(raw.quantity),
          quantity_stock_uom: String(raw.quantity),
          warehouse_id: WAREHOUSE_MAIN_ID,
          location_id: raw.location_id ?? null,
          lot_id: raw.lot_id ?? null,
          lot_number: raw.lot_number ?? null,
          serial_number: raw.serial_number ?? null,
          untraceable_reason: raw.untraceable_reason ?? null,
          unit_cost: null,
          stock_document_line_id: null,
          credited_quantity: "0.0000",
        });
      }
      state.counters.return += 1;
      const created: MockRecord = {
        id: `created-return-${state.counters.return}`,
        document_type: "SALES_RETURN",
        document_number: `RMA-20261214-${String(state.counters.return).padStart(3, "0")}`,
        status: "OPEN",
        status_label: "Open",
        version: 1,
        sales_order_id: String(body.sales_order_id),
        sales_invoice_id: body.sales_invoice_id ?? null,
        customer_id: CUSTOMER_ID,
        warehouse_id: WAREHOUSE_MAIN_ID,
        rma_reference: String(body.rma_reference),
        reason_code: String(body.reason_code),
        reason_text: body.reason_text ?? null,
        requires_stock_receipt: requiresStock,
        is_complete: false,
        stock_document_id: null,
        stock_journal_entry_id: null,
        credit_note_id: null,
        received_by: null,
        received_at: null,
        credited_by: null,
        credited_at: null,
        created_by: "MSBUK1",
        created_at: "2026-12-14T09:00:00Z",
        updated_at: "2026-12-14T09:00:00Z",
        lines,
      };
      state.returns.push(created);
      return fulfill(created, 201, '"1"');
    }
    const returnReceipt = path.match(/^\/api\/v1\/sales-returns\/([^/]+)\/record-receipt$/);
    if (returnReceipt && method === "POST") {
      const body = bodyJson();
      state.receiptBodies.push(body);
      const row = state.returns.find((r) => r.id === returnReceipt[1]);
      if (!row) return fulfill(errorBody("Sales return not found.", "not_found"), 404);
      row.stock_document_id = "stock-doc-return-1";
      row.stock_journal_entry_id = JOURNAL_ID;
      row.received_by = "MSBUK1";
      row.received_at = "2026-12-14T09:00:00Z";
      row.version = num(row.version) + 1;
      for (const raw of (body.lines as MockRecord[]) ?? []) {
        const line = ((row.lines as MockRecord[]) ?? []).find(
          (l) => l.id === raw.sales_return_line_id,
        );
        if (line) {
          line.location_id = raw.location_id ?? null;
          if (raw.lot_number) line.lot_number = raw.lot_number;
          if (raw.serial_number) line.serial_number = raw.serial_number;
        }
      }
      row.status = row.credit_note_id ? "COMPLETE" : "RECEIVED";
      row.is_complete = Boolean(row.credit_note_id);
      return fulfill(row, 200, `"${String(row.version)}"`);
    }
    const returnCredit = path.match(/^\/api\/v1\/sales-returns\/([^/]+)\/issue-credit$/);
    if (returnCredit && method === "POST") {
      const row = state.returns.find((r) => r.id === returnCredit[1]);
      if (!row) return fulfill(errorBody("Sales return not found.", "not_found"), 404);
      state.counters.creditNote += 1;
      const creditNoteId = `return-credit-${state.counters.creditNote}`;
      const originalId = String(row.sales_invoice_id ?? INV_RET_ID);
      const original = state.invoices.find((r) => r.id === originalId) as MockRecord;
      const creditLines = (((row.lines as MockRecord[]) ?? [])).map((line, idx) =>
        invoiceLineRow(
          `return-credit-line-${idx + 1}`,
          idx + 1,
          String(line.sales_order_line_id),
          (line.shipment_line_id as string | null) ?? null,
          String(line.product_id),
          String(line.product_sku),
          String(line.product_sku),
          String(line.product_type_code),
          Boolean(line.is_stocked),
          String(line.quantity),
          "10.0000",
          String(line.sales_invoice_line_id ?? INV_RET_LINE_ID),
        ),
      );
      const lineGross = creditLines.reduce((t, l) => t + num(l.gross_amount), 0);
      const applied = Math.min(lineGross, num(original?.open_balance ?? lineGross));
      const created = invoiceDetailRow(
        creditNoteId,
        `SCN-20261214-${String(state.counters.creditNote).padStart(3, "0")}`,
        "CREDIT_NOTE",
        "ISSUED",
        String(row.sales_order_id),
        creditLines,
        {
          grandTotal: money(lineGross),
          openBalance: "0.00",
          appliedAmount: money(applied),
          unappliedAmount: money(lineGross - applied),
          originalInvoiceId: originalId,
        },
      );
      state.invoices.push(created);
      if (original) recomputeInvoice(state, original);
      row.credit_note_id = creditNoteId;
      row.credited_by = "MSBUK1";
      row.credited_at = "2026-12-14T09:00:00Z";
      row.version = num(row.version) + 1;
      for (const line of (row.lines as MockRecord[]) ?? []) {
        line.credited_quantity = line.quantity;
      }
      const stockDone = !row.requires_stock_receipt || Boolean(row.stock_document_id);
      row.is_complete = stockDone;
      row.status = stockDone ? "COMPLETE" : "CREDITED";
      return fulfill(row, 200, `"${String(row.version)}"`);
    }
    const returnDetail = path.match(/^\/api\/v1\/sales-returns\/([^/]+)$/);
    if (returnDetail && method === "GET") {
      const row = state.returns.find((r) => r.id === returnDetail[1]);
      if (!row) return fulfill(errorBody("Sales return not found.", "not_found"), 404);
      return fulfill(row, 200, `"${String(row.version)}"`);
    }

    // Defaults for any remaining list/read the shell makes.
    if (method === "GET") return fulfill(pagePayload([]));
    return fulfill({});
  });
  return state;
}

function seedOpenInvoices(
  state: State,
  invoices: Array<{
    id: string;
    number: string;
    documentDate: string;
    dueDate: string;
    openBalance: string;
    grandTotal?: string;
  }>,
): void {
  state.invoices = invoices.map((invoice) =>
    invoiceDetailRow(
      invoice.id,
      invoice.number,
      "INVOICE",
      "ISSUED",
      SO_SHIP_ID,
      [],
      {
        grandTotal: invoice.grandTotal ?? invoice.openBalance,
        openBalance: invoice.openBalance,
        dueDate: invoice.dueDate,
        documentDate: invoice.documentDate,
      },
    ),
  );
}

function seedReceiptWithCredit(
  state: State,
  creditId: string,
  paymentId: string,
  amount: string,
): void {
  state.credits.push({
    id: creditId,
    party_type: "CUSTOMER",
    supplier_id: null,
    customer_id: CUSTOMER_ID,
    status: "OPEN",
    version: 1,
    amount,
    applied_amount: "0.00",
    remaining_amount: amount,
    source_payment_id: paymentId,
    reference: "RECEIPT REMAINDER",
    created_by: "MSBUK1",
    created_at: "2026-12-16T09:00:00Z",
    updated_at: "2026-12-16T09:00:00Z",
  });
  state.payments.push({
    id: paymentId,
    document_type: "PAYMENT",
    document_number: "RCT-20261216-001",
    status: "POSTED",
    status_label: "Posted",
    version: 1,
    currency_code: "GBP",
    payment_type: "RECEIPT",
    party_type: "CUSTOMER",
    source_type: "MANUAL",
    supplier_id: null,
    customer_id: CUSTOMER_ID,
    payment_method_id: METHOD_BACS_ID,
    ap_gl_account_id: null,
    ar_gl_account_id: AR_ACCOUNT_ID,
    bank_gl_account_id: null,
    amount,
    allocated_amount: "0.00",
    unallocated_amount: amount,
    is_prepayment: false,
    reference: null,
    document_date: "2026-12-16",
    accounting_date: "2026-12-16",
    is_late: false,
    journal_entry_id: JOURNAL_ID,
    reversal_journal_entry_id: null,
    party_credit_id: creditId,
    reversed_by: null,
    reversed_at: null,
    reversal_reason: null,
    created_by: "MSBUK1",
    created_at: "2026-12-16T09:00:00Z",
    updated_at: "2026-12-16T09:00:00Z",
    allocations: [],
  });
}

test("invoice from dispatched shipment posts a partial quantity once with an idempotency key", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/sales/shipments/${SHP_ID}`);
  await expect(page.getByTestId("shipment-create-invoice")).toBeVisible();
  await expect(page.getByTestId(`shipment-invoiced-${SHP_LINE_ID}`)).toContainText("0 of 10");
  await page.getByTestId("shipment-create-invoice").click();
  await expect(page.getByRole("heading", { name: "New sales invoice" })).toBeVisible();
  await expect(page.getByTestId("invoice-line-remaining-0")).toContainText("10 EA");

  // Above remaining is blocked client-side: no POST, submit disabled.
  await page.getByLabel("Invoice quantity for STK-001").fill("999");
  await expect(page.getByTestId("invoice-line-error-0")).toContainText("Above remaining");
  await expect(page.getByTestId("invoice-issue-submit")).toBeDisabled();
  expect(state.invoiceBodies).toHaveLength(0);

  await page.getByLabel("Invoice quantity for STK-001").fill("4");
  await page.getByTestId("invoice-issue-submit").click();
  await expect(page.getByTestId("invoice-open-balance")).toContainText("£63.00");
  await expect.poll(() => state.invoiceBodies.length).toBe(1);
  const body = state.invoiceBodies[0];
  const lines = body.lines as MockRecord[];
  expect(lines).toHaveLength(1);
  expect(lines[0].quantity).toBe("4");
  expect(lines[0].shipment_line_id).toBe(SHP_LINE_ID);
  expect(state.invoiceKeys[0]).toBeTruthy();
  await expect(page.getByText("Outbound freight").first()).toBeVisible();
  await expect(page.getByTestId("invoice-ar-control")).toContainText("1200");
  await expect(page.getByTestId("invoice-journal")).toContainText(JOURNAL_NUMBER);
  await expect(page.getByTestId("invoice-due-date")).toContainText("2027-01-13");
});

test("non-stock invoice from an acknowledged sales order", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/sales/sales-orders/${SO_ACK_ID}`);
  await expect(page.getByTestId("so-create-invoice")).toBeVisible();
  await expect(page.getByTestId(`so-invoiced-${SO_LINE_SERVICE_ID}`)).toContainText("0 of 2");
  await page.getByTestId("so-create-invoice").click();
  await expect(page.getByRole("heading", { name: "New sales invoice" })).toBeVisible();
  await expect(page.getByTestId("invoice-line-remaining-0")).toContainText("2 EA");
  await page.getByLabel("Invoice quantity for SVC-001").fill("1");
  await page.getByTestId("invoice-issue-submit").click();
  await expect(page.getByTestId("invoice-open-balance")).toContainText("£60.00");
  await expect.poll(() => state.invoiceBodies.length).toBe(1);
  const lines = state.invoiceBodies[0].lines as MockRecord[];
  expect(lines[0].shipment_line_id).toBeNull();

  await page.goto(`/sales/sales-orders/${SO_ACK_ID}`);
  await expect(page.getByTestId("so-linked-invoices")).toContainText("SIN-20261214-");
});

test("invoice detail shows AR control, posting journal and open balance", async ({
  page,
}) => {
  await setup(page);
  await page.goto(`/sales/sales-invoices/${INV1_ID}`);
  await expect(page.getByTestId("invoice-grand-total")).toContainText("£120.00");
  await expect(page.getByTestId("invoice-open-balance")).toContainText("£120.00");
  await expect(page.getByTestId("invoice-ar-control")).toContainText("1200 · Accounts Receivable");
  await expect(page.getByTestId("invoice-journal")).toContainText(JOURNAL_NUMBER);
  await expect(page.getByTestId("invoice-shipments")).toContainText("SHP-20261210-001");
  await expect(page.locator(".status-pill", { hasText: "Issued" }).first()).toBeVisible();
});

test("invoice receipts section shows a credit-funded receipt and its unallocated balance", async ({
  page,
}) => {
  const state = await setup(page);
  const invoice = state.invoices.find((row) => row.id === INV2_ID);
  if (!invoice) throw new Error("The seeded invoice is missing.");
  invoice.receipt_allocations = [
    {
      id: "credit-funded-alloc-1",
      source_payment_id: "receipt-funded-by-credit",
      source_document_number: "RCP-20261220-001",
      party_credit_id: "credit-from-receipt",
      source_type: "PARTY_CREDIT",
      amount: "60.00",
      status: "ACTIVE",
      receipt_amount: "100.00",
      receipt_unallocated_amount: "40.00",
    },
  ];

  await page.goto(`/sales/sales-invoices/${INV2_ID}`);
  await expect(page.getByText("Receipts received")).toBeVisible();
  const receiptLink = page.getByRole("link", { name: "RCP-20261220-001" });
  await expect(receiptLink).toHaveAttribute(
    "href",
    "/sales/customer-receipts/receipt-funded-by-credit",
  );
  await expect(page.getByRole("row", { name: /RCP-20261220-001/ })).toContainText(
    "Customer credit",
  );
  await expect(page.getByTestId("invoice-receipt-amount-credit-funded-alloc-1")).toHaveText(
    "£60.00",
  );
  await expect(page.getByTestId("invoice-receipt-unallocated-credit-funded-alloc-1")).toHaveText(
    "£40.00",
  );
  await expect(page.getByText("No receipt allocations")).toHaveCount(0);
});

test("invoice PDF downloads, shows in attachments and reports a failure", async ({ page }) => {
  await setup(page);
  let fail = false;
  const stored: unknown[] = [];
  await page.route(`**/api/v1/documents/sales-invoices/${INV1_ID}/document.pdf`, (route) => {
    if (fail) {
      return route.fulfill({
        status: 409,
        json: { error: { code: "conflict", message: "Choose another bank account." } },
      });
    }
    stored.push({
      id: "00000000-0000-0000-0000-000000009101",
      record_type: "sales_invoice",
      record_id: INV1_ID,
      original_filename: "stored-invoice.pdf",
      mime_type: "application/pdf",
      size_bytes: 100,
      sha256: "a".repeat(64),
      status: "ACTIVE",
      superseded_by_id: null,
      uploaded_by: "operator",
      uploaded_at: "2026-12-26T10:00:00Z",
    });
    return route.fulfill({ contentType: "application/pdf", body: "%PDF-1.4" });
  });
  await page.route(`**/api/v1/records/sales_invoice/${INV1_ID}/attachments*`, (route) =>
    route.fulfill({
      json: {
        data: stored,
        pagination: { page: 1, page_size: 50, total: stored.length, pages: 1 },
      },
    }),
  );
  await page.goto(`/sales/sales-invoices/${INV1_ID}`);
  const pdfButton = page.getByRole("button", { name: "Invoice PDF" });
  const download = page.waitForEvent("download");
  await pdfButton.click();
  expect((await download).suggestedFilename()).toMatch(/^SIN-.*\.pdf$/);
  await expect(page.getByText("stored-invoice.pdf")).toBeVisible();

  fail = true;
  await pdfButton.click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Choose another bank account." }),
  ).toBeVisible();
  await expect(pdfButton).toBeEnabled();
});

test("a credit note has its own PDF button and a void document has none", async ({ page }) => {
  const state = await setup(page);
  const invoice = state.invoices.find((row) => row.id === INV1_ID);
  if (!invoice) throw new Error("The seeded invoice is missing.");
  invoice.invoice_type = "CREDIT_NOTE";
  await page.goto(`/sales/sales-invoices/${INV1_ID}`);
  await expect(page.getByRole("button", { name: "Credit note PDF" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Invoice PDF" })).toHaveCount(0);

  invoice.status = "VOID";
  await page.reload();
  await expect(page.getByTestId("invoice-void-notice")).toBeVisible();
  await expect(page.getByRole("button", { name: /PDF/ })).toHaveCount(0);
});

test("void succeeds with no allocations and is blocked by a live receipt allocation", async ({
  page,
}) => {
  const state = await setup(page);
  // Blocked: INV2 has a live seed receipt allocation.
  await page.goto(`/sales/sales-invoices/${INV2_ID}`);
  await page.getByRole("button", { name: "Void" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Void" }).click();
  await expect(dialog).toContainText("live receipt allocations");
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // Success: INV3 has no allocation.
  await page.goto(`/sales/sales-invoices/${INV3_ID}`);
  await page.getByRole("button", { name: "Void" }).click();
  const dialog2 = page.getByRole("dialog");
  await dialog2.getByRole("button", { name: "Void" }).click();
  await expect(page.getByTestId("invoice-void-notice")).toContainText("voided");
  expect(state.voidIds).toContain(INV3_ID);
});

test("credit note caps at remaining creditable and shows applied vs excess split", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/sales/sales-invoices/${INV2_ID}`);
  await page.getByRole("link", { name: "Credit note" }).click();
  await expect(page.getByRole("heading", { name: "New credit note" })).toBeVisible();
  await expect(page.getByTestId("credit-note-original-context")).toContainText("Open balance £60.00");

  await page.getByLabel("Credit quantity for STK-001").fill("999");
  await expect(page.getByTestId("credit-line-error-0")).toContainText("Above remaining creditable");
  await expect(page.getByTestId("credit-note-submit")).toBeDisabled();
  expect(state.creditNoteBodies).toHaveLength(0);

  await page.getByLabel("Credit quantity for STK-001").fill("10");
  await page.getByTestId("credit-note-submit").click();
  await expect(page.getByTestId("credit-note-applied-amount")).toContainText("£60.00");
  await expect(page.getByTestId("credit-note-unapplied-amount")).toContainText("£60.00");
  await expect.poll(() => state.creditNoteBodies.length).toBe(1);
});

test("receipt allocates across two invoices, draws held credit and holds the remainder as customer credit", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto("/sales/customer-receipts/new");
  await page.getByLabel("Customer", { exact: true }).selectOption(CUSTOMER_ID);
  await page.getByLabel("Payment method", { exact: true }).selectOption(METHOD_BACS_ID);
  await page.getByLabel("Receipt amount", { exact: true }).fill("200.00");

  // Row 0 = INV1 cash 100; row 1 = INV2 from held customer credit 30.
  await page.getByLabel("Allocation amount for SIN-20261212-001").fill("100.00");
  await page
    .getByLabel("Allocation source for SIN-20261212-002")
    .selectOption("PARTY_CREDIT");
  await page
    .getByLabel("Held credit row for SIN-20261212-002")
    .selectOption(CREDIT_SEED_ID);
  await page.getByLabel("Allocation amount for SIN-20261212-002").fill("30.00");
  await expect(page.getByTestId("receipt-remainder-credit")).toContainText("customer credit");
  await page.getByTestId("receipt-post-submit").click();

  await expect(page.getByTestId("receipt-unallocated-credit")).toContainText("£100.00");
  await expect(page.getByTestId("receipt-credit-created")).toContainText("customer credit");
  await expect.poll(() => state.paymentBodies.length).toBe(1);
  const body = state.paymentBodies[0];
  expect(body.payment_type).toBe("RECEIPT");
  expect(body.customer_id).toBe(CUSTOMER_ID);
  const allocations = body.allocations as MockRecord[];
  expect(allocations).toHaveLength(2);
  expect(allocations[1].party_credit_id).toBe(CREDIT_SEED_ID);
});

test("reversing a receipt reopens the invoice", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/sales/customer-receipts/new");
  await page.getByLabel("Customer", { exact: true }).selectOption(CUSTOMER_ID);
  await page.getByLabel("Payment method", { exact: true }).selectOption(METHOD_BACS_ID);
  await page.getByLabel("Receipt amount", { exact: true }).fill("120.00");
  await page.getByLabel("Allocation amount for SIN-20261212-001").fill("120.00");
  await page.getByTestId("receipt-post-submit").click();
  await expect(page.getByTestId("receipt-amount-total")).toContainText("£120.00");

  await page.getByRole("button", { name: "Reverse" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Reverse receipt" }).click();
  await expect(page.getByTestId("receipt-reversed-notice")).toContainText("reversed");
  expect(state.reverseIds).toHaveLength(1);

  await page.goto(`/sales/sales-invoices/${INV1_ID}`);
  await expect(page.getByTestId("invoice-open-balance")).toContainText("£120.00");
  await expect(page.locator(".status-pill", { hasText: "Issued" }).first()).toBeVisible();
});

test("receipt auto-allocates oldest document date first, keeps amounts editable and posts manual edits", async ({
  page,
}) => {
  const state = await setup(page);
  seedOpenInvoices(state, [
    {
      id: "auto-inv-c",
      number: "SIN-20261201-001",
      documentDate: "2026-12-01",
      dueDate: "2027-03-01",
      openBalance: "90.0000",
    },
    {
      id: "auto-inv-a",
      number: "SIN-20261210-001",
      documentDate: "2026-12-10",
      dueDate: "2026-12-01",
      openBalance: "359.7000",
    },
    {
      id: "auto-inv-b",
      number: "SIN-20261201-002",
      documentDate: "2026-12-01",
      dueDate: "2027-02-01",
      openBalance: "359.7000",
    },
  ]);
  await page.goto("/sales/customer-receipts/new");
  await page.getByLabel("Customer", { exact: true }).selectOption(CUSTOMER_ID);
  await page.getByLabel("Payment method", { exact: true }).selectOption(METHOD_BACS_ID);

  await expect(page.getByTestId("receipt-balance-to-allocate")).toHaveText(
    "Enter receipt amount",
  );
  await page.getByLabel("Receipt amount", { exact: true }).fill("600.00");
  await expect(page.getByTestId("receipt-allocation-table")).toBeVisible();
  await expect(page.getByTestId("receipt-allocation-help")).toContainText(
    "allocate column",
  );
  await expect(page.getByTestId("receipt-allocation-help")).toContainText(
    "customer credit",
  );
  await expect(page.getByTestId("receipt-balance-to-allocate")).toHaveText(
    "£600.00",
  );
  await expect(page.getByTestId("receipt-open-ar")).toHaveText("£809.40");
  await expect(
    page.getByLabel("Allocation amount for SIN-20261201-001"),
  ).toBeVisible();
  await expect(
    page.getByLabel("Allocation amount for SIN-20261201-001"),
  ).toBeEnabled();

  await page.getByTestId("receipt-auto-allocate").click();
  // Same document date: lower invoice number first. Earlier due dates lose to
  // document date: SIN-20261210-001 is only filled third.
  await expect(
    page.getByLabel("Allocation amount for SIN-20261201-001"),
  ).toHaveValue("90.00");
  await expect(
    page.getByLabel("Allocation amount for SIN-20261201-002"),
  ).toHaveValue("359.70");
  await expect(
    page.getByLabel("Allocation amount for SIN-20261210-001"),
  ).toHaveValue("150.30");
  await expect(page.getByTestId("receipt-balance-to-allocate")).toHaveText(
    "£0.00",
  );

  await page
    .getByLabel("Allocation amount for SIN-20261210-001")
    .fill("100.30");
  await expect(page.getByTestId("receipt-balance-to-allocate")).toHaveText(
    "£50.00",
  );
  await page.getByTestId("receipt-post-submit").click();

  await expect.poll(() => state.paymentBodies.length).toBe(1);
  const body = state.paymentBodies[0];
  expect(body.amount).toBe("600.00");
  const allocations = body.allocations as MockRecord[];
  expect(allocations).toHaveLength(3);
  const byInvoice = (id: string) =>
    allocations.find((row) => row.sales_invoice_id === id);
  expect(byInvoice("auto-inv-c")?.amount).toBe("90.00");
  expect(byInvoice("auto-inv-b")?.amount).toBe("359.70");
  expect(byInvoice("auto-inv-a")?.amount).toBe("100.30");
  for (const allocation of allocations) {
    expect(allocation.party_credit_id).toBeUndefined();
  }
  await expect(page.getByTestId("receipt-unallocated-credit")).toContainText(
    "£50.00",
  );
  await expect(page.getByTestId("receipt-credit-created")).toContainText(
    "customer credit",
  );
});

test("receipt allocation columns never overlap (issue 111)", async ({ page }) => {
  const state = await setup(page);
  seedOpenInvoices(state, [
    {
      id: "overlap-inv-1",
      number: "SIN-20261212-001",
      documentDate: "2026-12-01",
      dueDate: "2026-12-31",
      openBalance: "120.00",
    },
  ]);
  await page.goto("/sales/customer-receipts/new");
  await page.getByLabel("Customer", { exact: true }).selectOption(CUSTOMER_ID);
  const table = page.getByTestId("receipt-allocation-table");
  await expect(table).toContainText("SIN-20261212-001");
  for (const density of ["comfy", "compact"]) {
    await page
      .locator("html")
      .evaluate((root, value) => root.setAttribute("data-density", value), density);
    expect(await overlappingCells(table)).toEqual([]);
  }
});

test("receipt allocate input stays in view without page overflow at 390, 1024 and 1440 widths", async ({
  page,
}) => {
  const state = await setup(page);
  seedOpenInvoices(state, [
    {
      id: "vis-inv-1",
      number: "SIN-20261212-001",
      documentDate: "2026-12-01",
      dueDate: "2026-12-31",
      openBalance: "120.00",
    },
    {
      id: "vis-inv-2",
      number: "SIN-20261212-002",
      documentDate: "2026-12-02",
      dueDate: "2027-01-31",
      openBalance: "60.00",
    },
  ]);
  await page.goto("/sales/customer-receipts/new");
  await page.getByLabel("Customer", { exact: true }).selectOption(CUSTOMER_ID);
  await page.getByLabel("Payment method", { exact: true }).selectOption(METHOD_BACS_ID);
  await page.getByLabel("Receipt amount", { exact: true }).fill("100.00");
  const allocateInput = page.getByLabel(
    "Allocation amount for SIN-20261212-001",
  );
  await expect(allocateInput).toBeVisible();
  await expect(allocateInput).toBeEnabled();

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1024, height: 768 },
    { width: 1440, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await allocateInput.evaluate((element) =>
      element.scrollIntoView({ block: "center", inline: "nearest" }),
    );
    await expect(allocateInput).toBeVisible();
    await expect(allocateInput).toBeEnabled();
    await expect(allocateInput).toBeInViewport();
    const box = await allocateInput.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
    }
    const widths = await page.evaluate(() => ({
      documentWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
    }));
    expect(widths.documentWidth).toBeLessThanOrEqual(widths.viewportWidth + 1);
  }
});

test("receipt detail applies held credit oldest first, refreshes remaining credit and still supports manual apply", async ({
  page,
}) => {
  const state = await setup(page);
  seedOpenInvoices(state, [
    {
      id: "apply-inv-b",
      number: "SIN-20261201-002",
      documentDate: "2026-12-01",
      dueDate: "2027-05-01",
      openBalance: "100.00",
    },
    {
      id: "apply-inv-c",
      number: "SIN-20261210-001",
      documentDate: "2026-12-10",
      dueDate: "2026-12-01",
      openBalance: "200.00",
    },
    {
      id: "apply-inv-a",
      number: "SIN-20261201-001",
      documentDate: "2026-12-01",
      dueDate: "2027-06-01",
      openBalance: "50.00",
    },
  ]);
  seedReceiptWithCredit(state, "held-credit-1", "held-receipt-1", "400.00");

  await page.goto("/sales/customer-receipts/held-receipt-1");
  await expect(page.getByTestId("receipt-credit-remaining")).toContainText(
    "£400.00",
  );
  const openApply = page.getByTestId("receipt-apply-credit-open");
  await expect(openApply).toBeVisible();
  await expect(openApply).toHaveText("Apply credit to open invoices");
  await expect(
    page.getByRole("link", { name: "View customer cash allocation" }),
  ).toBeVisible();
  await openApply.click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("apply-credit-credit-balance")).toContainText(
    "£400.00",
  );
  await expect(dialog.getByTestId("apply-credit-open-ar")).toContainText(
    "£350.00",
  );
  const oldestAmount = dialog.getByTestId("apply-credit-oldest-first-amount");
  await expect(oldestAmount).toHaveValue("350.00");

  // Preview sorts by document date then invoice number, not due date.
  const previewItems = dialog.locator(".apply-credit-preview-list li");
  await expect(previewItems).toHaveCount(3);
  await expect(previewItems.nth(0)).toHaveAttribute(
    "data-testid",
    "apply-credit-preview-SIN-20261201-001",
  );
  await expect(previewItems.nth(0)).toContainText("Allocate £50.00");
  await expect(previewItems.nth(1)).toHaveAttribute(
    "data-testid",
    "apply-credit-preview-SIN-20261201-002",
  );
  await expect(previewItems.nth(1)).toContainText("Allocate £100.00");
  await expect(previewItems.nth(2)).toHaveAttribute(
    "data-testid",
    "apply-credit-preview-SIN-20261210-001",
  );
  await expect(previewItems.nth(2)).toContainText("Allocate £200.00");

  // More than open AR is allowed up to the credit remaining: excess stays credit.
  await oldestAmount.fill("380.00");
  await expect(dialog.getByTestId("apply-credit-excess-hint")).toContainText(
    "remaining after allocation £20.00",
  );
  await expect(dialog.getByTestId("apply-credit-excess-hint")).toContainText(
    "held as cash on account",
  );
  await oldestAmount.fill("280.00");
  await expect(dialog.getByTestId("apply-credit-remaining-after")).toHaveText(
    "£120.00",
  );
  await dialog.getByTestId("apply-credit-oldest-first").click();

  await expect.poll(() => state.oldestFirstBodies.length).toBe(1);
  expect(state.oldestFirstBodies[0]).toEqual({ amount: "280.00" });
  expect(state.oldestFirstKeys[0]).toBeTruthy();
  await expect(dialog.getByTestId("apply-credit-result-summary")).toContainText(
    "Allocated £280.00 across 3 invoices",
  );
  await expect(dialog.getByTestId("apply-credit-result-summary")).toContainText(
    "Remaining cash £120.00",
  );
  await expect(
    dialog.getByTestId("apply-credit-result-SIN-20261210-001"),
  ).toContainText("£130.00");
  await expect(page.getByText("Cash allocated").first()).toBeVisible();
  await dialog.getByTestId("apply-credit-close-result").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("receipt-credit-remaining")).toContainText(
    "£120.00",
  );

  // Manual mode still settles a single named invoice.
  await page.getByTestId("receipt-apply-credit-open").click();
  const manualDialog = page.getByRole("dialog");
  await expect(
    manualDialog.getByTestId("apply-credit-credit-balance"),
  ).toContainText("£120.00");
  await manualDialog.getByRole("button", { name: "Manual invoice" }).click();
  await manualDialog
    .getByLabel("Target sales invoice")
    .selectOption("apply-inv-c");
  await manualDialog.getByLabel("Amount to allocate").fill("25.00");
  await manualDialog
    .getByRole("button", { name: "Allocate cash", exact: true })
    .click();
  await expect.poll(() => state.creditBodies.length).toBe(1);
  expect(state.creditBodies[0].sales_invoice_id).toBe("apply-inv-c");
  expect(state.creditBodies[0].amount).toBe("25.00");
  await expect(manualDialog).toHaveCount(0);
  await expect(page.getByTestId("receipt-credit-remaining")).toContainText(
    "£95.00",
  );
});

test("receipt detail oldest-first default normalizes 4-decimal credit and invoice balances", async ({
  page,
}) => {
  const state = await setup(page);
  seedOpenInvoices(state, [
    {
      id: "apply-4dp-inv-1",
      number: "SIN-20261201-001",
      documentDate: "2026-12-01",
      dueDate: "2027-01-15",
      openBalance: "359.7000",
      grandTotal: "359.7000",
    },
    {
      id: "apply-4dp-inv-2",
      number: "SIN-20261201-002",
      documentDate: "2026-12-01",
      dueDate: "2027-01-01",
      openBalance: "240.3000",
      grandTotal: "240.3000",
    },
  ]);
  seedReceiptWithCredit(state, "held-credit-4dp", "held-receipt-4dp", "600.0000");

  await page.goto("/sales/customer-receipts/held-receipt-4dp");
  await expect(page.getByTestId("receipt-credit-remaining")).toContainText(
    "£600.00",
  );
  await page.getByTestId("receipt-apply-credit-open").click();

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("apply-credit-credit-balance")).toContainText(
    "£600.00",
  );
  await expect(dialog.getByTestId("apply-credit-open-ar")).toContainText(
    "£600.00",
  );
  const oldestAmount = dialog.getByTestId("apply-credit-oldest-first-amount");
  await expect(oldestAmount).toHaveValue("600.00");
  const applyButton = dialog.getByTestId("apply-credit-oldest-first");
  await expect(applyButton).toBeEnabled();

  const previewItems = dialog.locator(".apply-credit-preview-list li");
  await expect(previewItems).toHaveCount(2);
  await expect(previewItems.nth(0)).toHaveAttribute(
    "data-testid",
    "apply-credit-preview-SIN-20261201-001",
  );
  await expect(previewItems.nth(0)).toContainText("Allocate £359.70");
  await expect(previewItems.nth(1)).toHaveAttribute(
    "data-testid",
    "apply-credit-preview-SIN-20261201-002",
  );
  await expect(previewItems.nth(1)).toContainText("Allocate £240.30");

  await applyButton.click();
  await expect.poll(() => state.oldestFirstBodies.length).toBe(1);
  expect(state.oldestFirstBodies[0]).toEqual({ amount: "600.00" });
  expect(state.oldestFirstKeys[0]).toBeTruthy();
  await expect(dialog.getByTestId("apply-credit-result-summary")).toContainText(
    "Allocated £600.00 across 2 invoices",
  );
  await expect(dialog.getByTestId("apply-credit-result-summary")).toContainText(
    "Remaining cash £0.00",
  );
});

test("receipt detail held credit hides the apply action without finance:receipt:post", async ({
  page,
}) => {
  const state = await setup(page, VIEW_ONLY_PERMISSIONS);
  seedOpenInvoices(state, [
    {
      id: "perm-inv-1",
      number: "SIN-20261201-001",
      documentDate: "2026-12-01",
      dueDate: "2027-01-01",
      openBalance: "100.00",
    },
  ]);
  seedReceiptWithCredit(state, "held-credit-2", "held-receipt-2", "150.00");
  await page.goto("/sales/customer-receipts/held-receipt-2");
  await expect(page.getByTestId("receipt-credit-remaining")).toContainText(
    "£150.00",
  );
  await expect(page.getByTestId("receipt-apply-credit-open")).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "View customer cash allocation" }),
  ).toBeVisible();
  await expect(page.getByText(/finance:receipt:post/)).toBeVisible();
});

test("write-off needs reason code and text, full write-off sets WRITTEN OFF and reversal reopens", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/sales/sales-invoices/${INV3_ID}`);
  await page.getByTestId("invoice-writeoff-open").click();
  await expect(page.getByTestId("writeoff-submit")).toBeDisabled();
  await expect(page.getByTestId("writeoff-reason-required")).toBeVisible();
  await page.getByLabel("Write-off reason code").fill("BAD_DEBT");
  await expect(page.getByTestId("writeoff-submit")).toBeDisabled();
  await page.getByLabel("Write-off reason text").fill("CUSTOMER INSOLVENT");
  await expect(page.getByTestId("writeoff-submit")).toBeEnabled();
  // Amount is prefilled with the open balance.
  await expect(page.getByLabel("Write-off amount")).toHaveValue("90.00");
  await page.getByTestId("writeoff-submit").click();

  await expect(page.getByText("Written off").first()).toBeVisible();
  await expect.poll(() => state.writeOffBodies.length).toBe(1);
  expect(state.writeOffBodies[0].reason_code).toBe("BAD_DEBT");

  await page.getByRole("button", { name: /Reverse write-off/ }).click();
  const confirm = page.getByRole("dialog");
  await confirm.getByRole("button", { name: "Reverse" }).click();
  await expect(page.locator(".status-pill", { hasText: "Issued" }).first()).toBeVisible();
  await expect(page.getByTestId("invoice-open-balance")).toContainText("£90.00");
  expect(state.writeOffReverseIds).toHaveLength(1);
});

test("RMA create with disposition, record receipt needs the lot for a tracked item, then issue credit completes it", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto("/sales/sales-returns/new");
  await page.getByLabel("Sales order", { exact: true }).selectOption(SO_RET_ID);
  await page.getByLabel("RMA reference").fill("RET-44");
  await page.getByLabel("Return reason code").fill("DAMAGED");
  await page.getByLabel("Return quantity for STK-001").fill("2");
  await page.getByLabel("Disposition for STK-001").selectOption("RESTOCK");
  // No lot at create: the audited untraceable reason lets the RMA open,
  // and the exact lot is then required at the receipt stage.
  await page.getByLabel("Untraceable reason for STK-001").fill("LABEL LOST IN TRANSIT");
  await page.getByTestId("return-create-submit").click();

  await expect(page.getByTestId("return-stock-state")).toContainText("Pending");
  await expect(page.getByTestId("return-credit-state")).toContainText("Pending");
  await expect.poll(() => state.returnBodies.length).toBe(1);
  const createdLines = state.returnBodies[0].lines as MockRecord[];
  expect(createdLines[0].disposition).toBe("RESTOCK");
  expect(createdLines[0].is_stocked).toBe(true);

  // Lot is required for the tracked product at receipt.
  await page.getByLabel("Receipt lot number for STK-001").fill("");
  await expect(page.getByTestId("return-receipt-line-error-0")).toContainText("lot or serial");
  await expect(page.getByTestId("return-record-receipt-submit")).toBeDisabled();
  expect(state.receiptBodies).toHaveLength(0);

  await page.getByLabel("Receipt lot number for STK-001").fill("LOT-1001");
  await page.getByTestId("return-record-receipt-submit").click();
  await expect(page.getByTestId("return-stock-state")).toContainText("Recorded ✓");
  await expect(page.getByTestId("return-credit-state")).toContainText("Pending");

  await page.getByTestId("return-issue-credit-open").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Issue credit note" }).click();
  await expect(page.getByTestId("return-complete-state")).toContainText("Complete ✓");
  await expect(page.getByTestId("return-credit-state")).toContainText("SCN-20261214-");
});

test("AR aging groups by control account with overdue flags", async ({ page }) => {
  await setup(page);
  await page.goto("/sales/ar-aging");
  await expect(page.getByTestId("aging-grand-total")).toContainText("£180.00");
  await expect(page.getByText("1200 · Accounts Receivable")).toBeVisible();
  await expect(page.getByText("ACM-001 · Acme Manufacturing").first()).toBeVisible();
  await expect(page.getByText("Overdue").first()).toBeVisible();
  await expect(page.getByText("SIN-20261212-001")).toBeVisible();
});

test("applying held customer credit settles an open invoice", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/sales/customer-credits");
  const applyButton = page.getByRole("button", { name: /Allocate cash of/ });
  await expect(applyButton).toContainText("Allocate to invoice");
  await applyButton.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("apply-credit-credit-balance")).toContainText(
    "£30.00",
  );
  await expect(dialog.getByTestId("apply-credit-open-ar")).toContainText(
    "£318.00",
  );
  await expect(
    dialog.getByTestId("apply-credit-oldest-first-amount"),
  ).toHaveValue("30.00");
  await expect(
    dialog.getByTestId("apply-credit-preview-SIN-20261212-001"),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Manual invoice" }).click();
  await dialog.getByLabel("Target sales invoice").selectOption(INV1_ID);
  await dialog.getByLabel("Amount to allocate").fill("30.00");
  await dialog.getByRole("button", { name: "Allocate cash", exact: true }).click();
  await expect.poll(() => state.creditBodies.length).toBe(1);
  expect(state.creditBodies[0].sales_invoice_id).toBe(INV1_ID);
  await expect(page.getByText("Cash allocated")).toBeVisible();
});

test("invoice and receipt actions are permission gated", async ({ page }) => {
  await setup(page, VIEW_ONLY_PERMISSIONS);
  await page.goto(`/sales/shipments/${SHP_ID}`);
  await expect(page.getByText("SHP-20261210-001").first()).toBeVisible();
  await expect(page.getByTestId("shipment-create-invoice")).toHaveCount(0);

  await page.goto(`/sales/sales-invoices/${INV1_ID}`);
  await expect(page.getByTestId("invoice-open-balance")).toContainText("£120.00");
  await expect(page.getByRole("button", { name: "Void" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Credit note" })).toHaveCount(0);
  await expect(page.getByTestId("invoice-writeoff-open")).toHaveCount(0);

  await page.goto("/sales/customer-receipts");
  await expect(page.getByRole("link", { name: "New receipt" })).toHaveCount(0);

  await page.goto(`/sales/sales-returns/${RETURN_SEED_ID}`);
  await expect(page.getByTestId("return-stock-state")).toContainText("Pending");
  await expect(page.getByTestId("return-record-receipt-submit")).toHaveCount(0);
  await expect(page.getByTestId("return-issue-credit-open")).toHaveCount(0);
});

test("sales invoice, aging, receipts and returns routes are guarded by their scopes", async ({
  page,
}) => {
  await setup(page, ["dashboard:view"]);
  await page.goto("/sales/sales-invoices");
  await page.waitForURL(/\/denied/);
  await expect(page.getByText("sales:invoice:view")).toBeVisible();

  await page.goto("/sales/ar-aging");
  await page.waitForURL(/\/denied/);
  await expect(page.getByText("sales:invoice:view")).toBeVisible();

  await page.goto("/sales/customer-receipts");
  await page.waitForURL(/\/denied/);
  await expect(page.getByText("finance:receipt:view")).toBeVisible();

  await page.goto("/sales/sales-returns");
  await page.waitForURL(/\/denied/);
  await expect(page.getByText("sales:return:view")).toBeVisible();
});
