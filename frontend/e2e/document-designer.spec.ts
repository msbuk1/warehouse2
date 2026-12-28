import { expect, test, type Page, type Route } from "@playwright/test";

import { mockIncoterms } from "./incoterms";

/**
 * Feature 28 e2e: self-contained mocks with the real backend shapes from
 * `backend/app/domains/documents/{schemas,fields,routes}.py`. One catch-all
 * API handler dispatches by pathname so no request escapes to the dev proxy.
 */

const USER_ID = "00000000-0000-0000-0000-000000000001";
const SUPPLIER_NORTH_ID = "00000000-0000-0000-0000-000000000101";
const SUPPLIER_HYDRA_ID = "00000000-0000-0000-0000-000000000102";
const CUSTOMER_ACME_ID = "00000000-0000-0000-0000-000000000201";
const CUSTOMER_BETA_ID = "00000000-0000-0000-0000-000000000202";
const WAREHOUSE_MAIN_ID = "00000000-0000-0000-0000-000000005001";
const LOCATION_ONE_ID = "00000000-0000-0000-0000-000000006001";
const LOCATION_TWO_ID = "00000000-0000-0000-0000-000000006002";
const PRODUCT_ID = "00000000-0000-0000-0000-000000000301";
const UOM_EA_ID = "00000000-0000-0000-0000-000000000801";
const VAT_ID = "00000000-0000-0000-0000-000000000501";
const PO_ONE_ID = "00000000-0000-0000-0000-000000001001";
const PO_TWO_ID = "00000000-0000-0000-0000-000000001002";
const BANK_ID = "00000000-0000-0000-0000-000000009001";
const LOGO_SHA = "abc123sha";

const T_PO_DEFAULT = "00000000-0000-0000-0000-00000000a001";
const T_PO_NORTH_DEFAULT = "00000000-0000-0000-0000-00000000a002";
const T_PO_NORTH_ALT = "00000000-0000-0000-0000-00000000a003";
const T_PO_GLOBAL_ALT = "00000000-0000-0000-0000-00000000a004";
const T_SO_DEFAULT = "00000000-0000-0000-0000-00000000b001";
const T_PUTAWAY_DEFAULT = "00000000-0000-0000-0000-00000000c001";
const T_PACKAGE_DEFAULT = "00000000-0000-0000-0000-00000000d001";
const T_CREATED = "00000000-0000-0000-0000-00000000a099";

const FULL_PERMISSIONS = [
  "identity:self",
  "dashboard:view",
  "documents:design:edit",
  "purchasing:order:view",
  "purchasing:order:create",
  "purchasing:order:edit",
  "purchasing:order:confirm",
  "purchasing:order:cancel",
  "warehouse:location:view",
  "warehouse:location:edit",
  "warehouse:warehouse:view",
  "partners:supplier:view",
  "partners:supplier:edit",
  "partners:customer:view",
  "partners:customer:edit",
  "partners:payment-term:view",
  "accounting:settings:view",
  "accounting:settings:edit",
  "accounting:vat:view",
  "charges:override",
];

const SECTION_NAMES = [
  "page_header",
  "document_header",
  "pre_grid",
  "grid",
  "post_grid",
  "document_footer",
  "page_footer",
] as const;

type JsonRecord = Record<string, unknown>;

const FONT = {
  font_family: "sans",
  size_pt: 10,
  bold: false,
  italic: false,
  align: "left",
};

function fld(field: string, width = 100, extra: JsonRecord = {}): JsonRecord {
  return {
    type: "field",
    field,
    label: null,
    show_label: true,
    format: null,
    width_pct: width,
    position: "left",
    ...FONT,
    ...extra,
  };
}

function col(field: string, width: number, extra: JsonRecord = {}): JsonRecord {
  return { field, label: null, format: null, width_pct: width, ...FONT, ...extra };
}

function emptySections(extra: Partial<Record<string, JsonRecord[]>> = {}): JsonRecord {
  const sections: Record<string, JsonRecord[]> = {};
  for (const name of SECTION_NAMES) {
    sections[name] = extra[name] ?? [];
  }
  return { sections };
}

function poDefaultLayout(): JsonRecord {
  return emptySections({
    page_header: [
      { type: "logo", width_pct: 25, align: "left", position: "left" },
      fld("company_name", 75, { show_label: false, bold: true, size_pt: 14 }),
      fld("company_address_line1", 50, { show_label: false }),
      fld("company_address_line2", 50, { show_label: false }),
    ],
    document_header: [
      {
        type: "text",
        text: "Purchase Order",
        width_pct: 100,
        position: "left",
        ...FONT,
        font_family: "serif",
        bold: true,
        size_pt: 16,
      },
      fld("document_number", 50, { show_label: false, bold: true, size_pt: 12 }),
      fld("order_date", 50, { format: "uk_long" }),
    ],
    pre_grid: [
      fld("supplier_name", 100, { bold: true }),
      fld("warehouse_name", 100),
      fld("reference", 100),
    ],
    grid: [
      {
        type: "table",
        source: "lines",
        width_pct: 100,
        position: "left",
        columns: [
          col("product_sku", 12),
          col("product_description", 28),
          col("quantity", 10, { align: "right" }),
          col("uom_code", 8),
          col("unit_cost", 12, { align: "right", format: "gbp_2dp" }),
          col("net_amount", 12, { align: "right" }),
          col("expected_date", 10),
        ],
      },
    ],
    post_grid: [
      {
        type: "totals",
        rows: ["line_net_total", "grand_total"],
        width_pct: 50,
        position: "left",
        ...FONT,
        bold: true,
        align: "right",
      },
    ],
    page_footer: [
      fld("document_number", 50, { show_label: false, size_pt: 8 }),
      fld("page_number", 50, { show_label: false, align: "right", size_pt: 8 }),
    ],
  });
}

function minimalOrderLayout(): JsonRecord {
  return emptySections({
    grid: [
      {
        type: "table",
        source: "lines",
        width_pct: 100,
        position: "left",
        columns: [col("product_sku", 20), col("quantity", 20, { align: "right" })],
      },
    ],
  });
}

function templateRecord(overrides: JsonRecord): JsonRecord {
  return {
    document_type: "purchase_order",
    name: "Template",
    supplier_id: null,
    customer_id: null,
    is_active: true,
    is_default: false,
    page_width_mm: "210",
    page_height_mm: "297",
    margin_mm: "10",
    layout: minimalOrderLayout(),
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
  };
}

const FORMATS: Record<string, string[]> = {
  text: ["plain"],
  money: ["gbp_2dp", "plain_2dp", "plain_0dp"],
  quantity: ["trimmed", "fixed_0", "fixed_1", "fixed_2", "fixed_3"],
  date: ["uk_short", "uk_long", "iso"],
  percent: ["pct_1dp", "pct_2dp"],
};
const DEFAULT_FORMAT: Record<string, string> = {
  text: "plain",
  money: "gbp_2dp",
  quantity: "trimmed",
  date: "uk_short",
  percent: "pct_1dp",
};

function catField(
  key: string,
  label: string,
  kind = "text",
  group = "document",
  scope = "header",
  barcode = false,
): JsonRecord {
  return {
    key,
    label,
    kind,
    group,
    scope,
    barcode_capable: barcode,
    formats: FORMATS[kind],
    default_format: DEFAULT_FORMAT[kind],
  };
}

const PO_CATALOGUE_FIELDS: JsonRecord[] = [
  catField("company_name", "Company name", "text", "company"),
  catField("company_address_line1", "Company address line 1", "text", "company"),
  catField("company_address_line2", "Company address line 2", "text", "company"),
  catField("document_number", "Document number"),
  catField("order_date", "Order date", "date"),
  catField("reference", "Reference"),
  catField("currency_code", "Currency"),
  catField("payment_term_code", "Payment term"),
  catField("status_label", "Status"),
  catField("supplier_code", "Supplier code", "text", "supplier"),
  catField("supplier_name", "Supplier name", "text", "supplier"),
  catField("supplier_city", "Supplier city", "text", "supplier"),
  catField("supplier_postcode", "Supplier postcode", "text", "supplier"),
  catField("warehouse_code", "Warehouse code", "text", "warehouse"),
  catField("warehouse_name", "Warehouse name", "text", "warehouse"),
  catField("line_number", "Line", "quantity", "lines", "lines"),
  catField("product_sku", "SKU", "text", "lines", "lines"),
  catField("product_description", "Description", "text", "lines", "lines"),
  catField("quantity", "Qty", "quantity", "lines", "lines"),
  catField("uom_code", "UoM", "text", "lines", "lines"),
  catField("unit_cost", "Unit cost", "money", "lines", "lines"),
  catField("unit_price", "Unit price", "money", "lines", "lines"),
  catField("discount_percent", "Discount %", "percent", "lines", "lines"),
  catField("net_amount", "Net", "money", "lines", "lines"),
  catField("vat_amount", "VAT", "money", "lines", "lines"),
  catField("gross_amount", "Gross", "money", "lines", "lines"),
  catField("expected_date", "Expected", "date", "lines", "lines"),
  catField("vat_rate_pct", "VAT %", "percent", "lines", "lines"),
  catField("definition_code", "Charge code", "text", "charges", "charges"),
  catField("definition_name", "Charge", "text", "charges", "charges"),
  catField("basis_quantity", "Basis qty", "quantity", "charges", "charges"),
  catField("rate", "Rate", "money", "charges", "charges"),
  catField("amount", "Amount", "money", "charges", "charges"),
  catField("effective_amount", "Effective amount", "money", "charges", "charges"),
  catField("location_code", "Location code", "text", "document", "header", true),
  catField("location_name", "Location name"),
  catField("tracking_number", "Tracking number", "text", "shipment", "header", true),
  catField("shipment_number", "Shipment number", "text", "shipment"),
  catField("package_number", "Package number", "text", "package"),
  catField("page_number", "Page", "text", "page", "page"),
];

const PO_TOTALS = [
  { key: "line_net_total", label: "Line net total" },
  { key: "line_vat_total", label: "Line VAT total" },
  { key: "charge_net_total", label: "Charges net total" },
  { key: "charge_vat_total", label: "Charges VAT total" },
  { key: "grand_total", label: "Grand total" },
];

function catalogueFor(documentType: string): JsonRecord {
  if (documentType === "purchase_order") {
    return {
      document_type: documentType,
      fields: PO_CATALOGUE_FIELDS,
      totals: PO_TOTALS,
      allowed_table_sources: ["lines", "charges"],
      sections: [...SECTION_NAMES],
    };
  }
  if (documentType === "sales_order_acknowledgement" || documentType === "sales_invoice") {
    return {
      document_type: documentType,
      fields: PO_CATALOGUE_FIELDS,
      totals: [
        { key: "net_total", label: "Net total" },
        { key: "vat_total", label: "VAT total" },
        { key: "grand_total", label: "Grand total" },
      ],
      allowed_table_sources: ["lines", "charges"],
      sections: [...SECTION_NAMES],
    };
  }
  return {
    document_type: documentType,
    fields: PO_CATALOGUE_FIELDS.filter(
      (f) => f.scope === "header" || f.scope === "page",
    ),
    totals: [],
    allowed_table_sources: [],
    sections: [...SECTION_NAMES],
  };
}

const FIELD_LABELS: Record<string, string> = {};
for (const entry of PO_CATALOGUE_FIELDS) {
  FIELD_LABELS[String(entry.key)] = String(entry.label);
}

const SAMPLE_VALUES: Record<string, string> = {
  company_name: "Example Company Ltd",
  company_address_line1: "1 Example Street",
  company_address_line2: "Example District",
  document_number: "PO-20261211-042",
  order_date: "11/12/2026",
  reference: "REF-EXAMPLE-001",
  currency_code: "GBP",
  payment_term_code: "NET30",
  status_label: "Confirmed",
  supplier_code: "SUP-001",
  supplier_name: "Example Supplier With A Long Name",
  supplier_city: "Exampleton",
  supplier_postcode: "EX1 2AM",
  warehouse_code: "MAIN",
  warehouse_name: "Main Warehouse",
  location_code: "MAIN-A7-B23-S4",
  location_name: "Aisle 7 Bay 23 Shelf 4",
  tracking_number: "1Z-EXAMPLE-TRACK",
  shipment_number: "SHP-20261211-042",
  package_number: "PKG-00042",
};

const REAL_VALUES: Record<string, string> = {
  ...SAMPLE_VALUES,
  document_number: "PO-20261205-001",
  order_date: "05/12/2026",
  supplier_name: "Northwind Components",
  supplier_code: "NW-001",
  supplier_address_line1: "Unit 4, Canal Works",
  supplier_city: "Leeds",
  supplier_postcode: "LS1 1AA",
  location_code: "A-01-01",
};

const CELL_VALUES: Record<string, string> = {
  line_number: "1",
  product_sku: "FG-001-01",
  product_description: "Industrial Bearing 6204",
  quantity: "10",
  uom_code: "EA",
  unit_cost: "£4.82",
  unit_price: "£9.99",
  discount_percent: "0.0%",
  net_amount: "£48.20",
  vat_amount: "£9.64",
  gross_amount: "£57.84",
  expected_date: "20/12/2026",
  vat_rate_pct: "20.0%",
  definition_code: "FR-IN",
  definition_name: "Inbound freight",
  basis_quantity: "1",
  rate: "£5.00",
  amount: "£5.00",
  effective_amount: "£5.00",
};

const TOTAL_VALUES: Record<string, string> = {
  line_net_total: "£48.20",
  line_vat_total: "£9.64",
  charge_net_total: "£5.00",
  charge_vat_total: "£1.00",
  grand_total: "£63.84",
  net_total: "£48.20",
  vat_total: "£9.64",
};

/** DOC-25 mirror: evaluate a pick-list visibility rule against flat values. */
function blockVisible(block: JsonRecord, values: Record<string, string>): boolean {
  const rule = block.visible_when as JsonRecord | null | undefined;
  if (!rule) return true;
  const raw = values[String(rule.field)];
  const op = String(rule.op ?? "is_set");
  const value = rule.value == null ? "" : String(rule.value);
  if (op === "is_set") return raw !== undefined && raw !== "";
  if (op === "is_not_set") return raw === undefined || raw === "";
  const text = raw ?? "";
  if (op === "equals") return text === value;
  return text !== value;
}

function resolveBlock(block: JsonRecord, values: Record<string, string>): JsonRecord {
  const resolved = resolveBlockInner(block, values);
  // Mirrors resolve(): the array is never filtered (path -> index stays
  // stable); a failing rule only adds visible: false.
  if (!blockVisible(block, values)) {
    resolved.visible = false;
  }
  return resolved;
}

function resolveBlockInner(block: JsonRecord, values: Record<string, string>): JsonRecord {
  const width = Number(block.width_pct ?? 100);
  const position = block.position ?? "left";
  const font = (extra: JsonRecord = {}) => ({
    font_family: block.font_family ?? "sans",
    size_pt: block.size_pt ?? 10,
    bold: block.bold ?? false,
    italic: block.italic ?? false,
    align: block.align ?? "left",
    width_pct: width,
    ...(block.colour && block.colour !== "#000000" ? { colour: block.colour } : {}),
    ...extra,
  });
  switch (block.type) {
    case "column":
      return {
        kind: "column",
        width_pct: width,
        position,
        blocks: ((block.blocks as JsonRecord[]) ?? []).map((inner) =>
          resolveBlock(inner, values),
        ),
      };
    case "logo":
      return {
        kind: "logo",
        width_pct: width,
        align: block.align ?? "left",
        position,
        has_logo: true,
        logo_sha256: LOGO_SHA,
      };
    case "text":
      return { kind: "text", text: block.text ?? "", position, ...font() };
    case "field": {
      const key = String(block.field);
      if (key === "page_number") {
        return {
          kind: "field",
          field: key,
          label: null,
          value: "Page — of —",
          format: "plain",
          position,
          ...font(),
        };
      }
      return {
        kind: "field",
        field: key,
        label: block.show_label
          ? ((block.label as string | null) ?? FIELD_LABELS[key] ?? key)
          : null,
        value: values[key] ?? "",
        format: block.format ?? "plain",
        position,
        ...font(),
      };
    }
    case "table": {
      const columns = (block.columns as JsonRecord[]).map((column) => ({
        field: column.field,
        label: (column.label as string | null) ?? FIELD_LABELS[String(column.field)] ?? String(column.field),
        format: column.format ?? "plain",
        font_family: column.font_family ?? "sans",
        size_pt: column.size_pt ?? 10,
        bold: column.bold ?? false,
        italic: column.italic ?? false,
        align: column.align ?? "left",
        width_pct: column.width_pct ?? 20,
        ...(column.colour && column.colour !== "#000000" ? { colour: column.colour } : {}),
      }));
      const rows = [
        columns.map((column) => CELL_VALUES[String(column.field)] ?? ""),
      ];
      return { kind: "table", source: block.source, width_pct: width, position, columns, rows };
    }
    case "totals":
      return {
        kind: "totals",
        position,
        ...font(),
        rows: ((block.rows as string[]) ?? []).map((key) => ({
          key,
          label: PO_TOTALS.find((t) => t.key === key)?.label ?? key,
          value: TOTAL_VALUES[key] ?? "£0.00",
        })),
      };
    case "barcode":
      return {
        kind: "barcode",
        field: block.field,
        value: values[String(block.field)] ?? "",
        human_readable: block.human_readable ?? true,
        position,
        ...font(),
      };
    case "qr": {
      const value = values[String(block.field)] ?? "";
      // Deterministic stand-in matrix: the mock is not a QR encoder, it only
      // mirrors the resolved SHAPE (real QR correctness lives in the backend
      // tests that decode the reportlab matrix).
      const matrix = value
        ? Array.from({ length: 21 }, (_, row) =>
            Array.from(
              { length: 21 },
              (_, col) => ((row * 7 + col * 5 + value.length) % 3 === 0 ? "1" : "0"),
            ).join(""),
          )
        : [];
      return { kind: "qr", field: block.field, value, matrix, position, width_pct: width };
    }
    case "rule": {
      const rule: JsonRecord = { kind: "rule", width_pct: width, position };
      if (block.colour && block.colour !== "#000000") {
        rule.colour = block.colour;
      }
      return rule;
    }
    case "spacer":
      return { kind: "spacer", height_mm: String(block.height_mm ?? "5"), width_pct: width };
    case "page_break":
      return { kind: "page_break" };
    default:
      return { kind: String(block.type) };
  }
}

function resolveTemplate(template: JsonRecord, mode: "sample" | "real"): JsonRecord {
  const values = mode === "real" ? REAL_VALUES : SAMPLE_VALUES;
  const layoutSections = (template.layout as JsonRecord).sections as Record<
    string,
    JsonRecord[]
  >;
  const sections: Record<string, JsonRecord[]> = {};
  for (const name of SECTION_NAMES) {
    sections[name] = (layoutSections[name] ?? []).map((block) =>
      resolveBlock(block, values),
    );
  }
  return {
    document_type: template.document_type,
    template_id: template.id,
    template_version: template.version,
    template_name: template.name,
    page: {
      width_mm: String(template.page_width_mm),
      height_mm: String(template.page_height_mm),
      margin_mm: String(template.margin_mm),
    },
    sample: mode === "sample",
    company: { has_logo: true, logo_sha256: LOGO_SHA },
    sections,
  };
}

const SUPPLIERS: JsonRecord[] = [
  {
    id: SUPPLIER_NORTH_ID,
    code: "NW-001",
    name: "Northwind Components",
    is_active: true,
    payment_term_id: null,
    vat_registration_number: "GB100200300",
    tax_status: null,
    vat_code_id: VAT_ID,
    currency: "GBP",
    email: "orders@northwind.example",
    phone: "0113 496 0000",
    lead_time_days: 7,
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
    id: SUPPLIER_HYDRA_ID,
    code: "HYD-002",
    name: "HydraFlow Ltd",
    is_active: true,
    payment_term_id: null,
    vat_registration_number: null,
    tax_status: null,
    vat_code_id: VAT_ID,
    currency: "GBP",
    email: null,
    phone: null,
    lead_time_days: 5,
    has_bank_details: false,
    account_number_masked: null,
    address_line1: "Pier 9",
    address_line2: null,
    city: "Manchester",
    county: null,
    postcode: "M1 1AA",
    country_code: "GB",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const CUSTOMERS: JsonRecord[] = [
  {
    id: CUSTOMER_ACME_ID,
    code: "ACM-001",
    name: "Acme Manufacturing",
    is_active: true,
    credit_limit: "10000.00",
    credit_hold: false,
    currency: "GBP",
    payment_term_id: null,
    customer_group_id: null,
    vat_code_id: VAT_ID,
    vat_registration_number: "GB200300400",
    tax_status: null,
    email: "buy@acme.example",
    phone: null,
    has_bank_details: false,
    account_number_masked: null,
    address_line1: "1 Mill Lane",
    address_line2: null,
    city: "Leeds",
    county: null,
    postcode: "LS2 2BB",
    country_code: "GB",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: CUSTOMER_BETA_ID,
    code: "BET-002",
    name: "Beta Retail Group",
    is_active: true,
    credit_limit: "5000.00",
    credit_hold: false,
    currency: "GBP",
    payment_term_id: null,
    customer_group_id: null,
    vat_code_id: VAT_ID,
    vat_registration_number: null,
    tax_status: null,
    email: null,
    phone: null,
    has_bank_details: false,
    account_number_masked: null,
    address_line1: null,
    address_line2: null,
    city: "York",
    county: null,
    postcode: "YO1 1AA",
    country_code: "GB",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const LOCATIONS: JsonRecord[] = [
  {
    id: LOCATION_ONE_ID,
    warehouse_id: WAREHOUSE_MAIN_ID,
    code: "A-01-01",
    name: "Aisle 1 Rack 1 Shelf 1",
    zone: "A",
    rack: "01",
    shelf: "01",
    capacity_weight_kg: null,
    capacity_volume_m3: null,
    location_type: "STANDARD",
    is_virtual: false,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: LOCATION_TWO_ID,
    warehouse_id: WAREHOUSE_MAIN_ID,
    code: "B-02-02",
    name: "Aisle 2 Rack 2 Shelf 2",
    zone: "B",
    rack: "02",
    shelf: "02",
    capacity_weight_kg: null,
    capacity_volume_m3: null,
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

function poOrder(id: string, number: string, supplierId: string): JsonRecord {
  const supplier = SUPPLIERS.find((s) => s.id === supplierId) ?? SUPPLIERS[0];
  return {
    id,
    document_type: "PURCHASE_ORDER",
    document_number: number,
    status: 30,
    status_label: "Confirmed",
    version: 3,
    currency_code: "GBP",
    supplier_id: supplier?.id ?? null,
    supplier_code: supplier?.code ?? null,
    supplier_name: supplier?.name ?? null,
    supplier_address_line1: supplier?.address_line1 ?? null,
    supplier_address_line2: supplier?.address_line2 ?? null,
    supplier_city: supplier?.city ?? null,
    supplier_county: supplier?.county ?? null,
    supplier_postcode: supplier?.postcode ?? null,
    supplier_country_code: supplier?.country_code ?? null,
    warehouse_id: WAREHOUSE_MAIN_ID,
    warehouse_code: "MAIN",
    warehouse_name: "Main Warehouse",
    order_date: "2026-12-05",
    payment_term_id: null,
    payment_term_code: "NET30",
    reference: "REF-1",
    line_net_total: "48.20",
    line_vat_total: "9.64",
    charge_net_total: "0.00",
    charge_vat_total: "0.00",
    grand_total: "57.84",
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
    lines: [
      {
        id: "00000000-0000-0000-0000-000000002001",
        line_number: 1,
        product_id: PRODUCT_ID,
        product_sku: "FG-001-01",
        product_description: "Industrial Bearing 6204",
        product_type_code: "FIN",
        uom_id: UOM_EA_ID,
        uom_code: "EA",
        gross_weight_kg: "0.150",
        unit_volume_m3: "0.001",
        quantity: "10.0000",
        unit_cost: "4.8200",
        discount_percent: "0.0000",
        expected_date: "2026-12-20",
        vat_code_id: VAT_ID,
        vat_rate_pct: "20.0000",
        net_amount: "48.20",
        vat_amount: "9.64",
        gross_amount: "57.84",
        quantity_received: "0.0000",
        quantity_closed: "0.0000",
        closed_by: null,
        closed_at: null,
        close_reason: null,
        dimensions: [],
        source_document_type: null,
        source_document_id: null,
        source_line_id: null,
      },
    ],
    charges: [],
  };
}

interface MockState {
  templates: JsonRecord[];
  profile: JsonRecord;
  patchBodies: Array<{ id: string; body: JsonRecord }>;
  createBodies: JsonRecord[];
  setDefaultIds: string[];
  pdfRequests: Array<{ kind: string; id: string; body: JsonRecord }>;
  documentDataRequests: Array<{ poId: string; templateId: string | null }>;
  previewRequests: Array<{ templateId: string; recordId: string | null }>;
  resolveRequests: Array<{ templateId: string; body: JsonRecord }>;
  holdResolveRequests: boolean;
  pendingResolveReleases: Array<() => void>;
  activeResolveRequests: number;
  profilePatchBodies: JsonRecord[];
  logoUploads: number;
  templateEtagSuffix: string;
  templateEtagWeak: boolean;
  templatePatchIfMatches: string[];
}

function newState(): MockState {
  const profile: JsonRecord = {
    id: 1,
    company_name: "Example Company Ltd",
    address_line1: "1 Example Street",
    address_line2: "",
    city: "Exampleton",
    county: "Exampleshire",
    postcode: "EX1 2AM",
    country_code: "GB",
    company_registration_number: "",
    registered_in: "",
    registered_office: "",
    vat_registration_number: "GB999888777",
    phone: "0113 496 0100",
    email: "docs@example.co.uk",
    accounts_payable_email: "",
    purchase_terms_location: "",
    invoice_terms: "",
    payment_note: "",
    invoice_bank_account_id: null,
    logo_id: "00000000-0000-0000-0000-000000007001",
    has_logo: true,
    logo: {
      id: "00000000-0000-0000-0000-000000007001",
      sha256: LOGO_SHA,
      filename: "logo.png",
      mime_type: "image/png",
      size_bytes: 68,
      uploaded_at: "2026-01-01T00:00:00Z",
    },
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
  return {
    templates: [
      templateRecord({
        id: T_PO_DEFAULT,
        document_type: "purchase_order",
        name: "Default purchase order",
        is_default: true,
        version: 3,
        layout: poDefaultLayout(),
      }),
      templateRecord({
        id: T_PO_GLOBAL_ALT,
        document_type: "purchase_order",
        name: "Classic purchase order",
        version: 1,
      }),
      templateRecord({
        id: T_PO_NORTH_DEFAULT,
        document_type: "purchase_order",
        name: "Northwind PO design",
        supplier_id: SUPPLIER_NORTH_ID,
        is_default: true,
        version: 2,
      }),
      templateRecord({
        id: T_PO_NORTH_ALT,
        document_type: "purchase_order",
        name: "Northwind Classic PO",
        supplier_id: SUPPLIER_NORTH_ID,
        version: 1,
      }),
      templateRecord({
        id: T_SO_DEFAULT,
        document_type: "sales_order_acknowledgement",
        name: "Default sales order acknowledgement",
        is_default: true,
        layout: minimalOrderLayout(),
      }),
      templateRecord({
        id: T_PUTAWAY_DEFAULT,
        document_type: "putaway_label",
        name: "Default putaway label",
        is_default: true,
        page_width_mm: "50",
        page_height_mm: "30",
        margin_mm: "5",
        layout: emptySections({
          document_header: [fld("warehouse_name", 100, { show_label: false })],
          document_footer: [
            {
              type: "barcode",
              field: "location_code",
              human_readable: true,
              width_pct: 100,
              ...FONT,
            },
          ],
        }),
      }),
      templateRecord({
        id: T_PACKAGE_DEFAULT,
        document_type: "package_label",
        name: "Default package label",
        is_default: true,
        page_width_mm: "102",
        page_height_mm: "152",
        layout: emptySections(),
      }),
    ],
    profile,
    patchBodies: [],
    createBodies: [],
    setDefaultIds: [],
    pdfRequests: [],
    documentDataRequests: [],
    previewRequests: [],
    resolveRequests: [],
    holdResolveRequests: false,
    pendingResolveReleases: [],
    activeResolveRequests: 0,
    profilePatchBodies: [],
    logoUploads: 0,
    templateEtagSuffix: "",
    templateEtagWeak: false,
    templatePatchIfMatches: [],
  };
}

function wireUser(permissions: string[]): JsonRecord {
  return {
    id: USER_ID,
    login: "MSBUK1",
    display_name: "MSBUK1",
    role: "ADMINISTRATOR",
    roles: ["ADMINISTRATOR"],
    permissions,
    explicit_permissions: [],
    location_scope: null,
    theme: "standard",
    theme_mode: "dark",
    break_glass: [],
    reauthenticated_until: null,
  };
}

function sessionBody(permissions: string[]): string {
  return JSON.stringify({ status: "authenticated", user: wireUser(permissions) });
}

function json(route: Route, body: unknown, status = 200, etag?: string) {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: etag ? { ETag: etag } : undefined,
    body: JSON.stringify(body),
  });
}

function pageEnvelope<T>(data: T[]): JsonRecord {
  return {
    data,
    pagination: { page: 1, page_size: 100, total: data.length, pages: 1 },
  };
}

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  "base64",
);
const PDF_BYTES = "%PDF-1.4\n% mock document designer pdf\n";

async function mockApi(page: Page, permissions: string[]): Promise<MockState> {
  const state = newState();
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();

    const fulfillJson = (body: unknown, status = 200, etag?: string) =>
      json(route, body, status, etag);

    if (path === "/api/v1/health") {
      return fulfillJson({ status: "ok", service: "mock", version: "test", environment: "test" });
    }
    if (path === "/api/v1/auth/session" || path === "/api/v1/auth/preferences") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: sessionBody(permissions),
      });
    }
    if (path === "/api/v1/auth/sign-out") {
      return route.fulfill({ status: 204, body: "" });
    }

    // -- company profile ------------------------------------------------------
    if (path === "/api/v1/documents/company-profile") {
      if (method === "GET") {
        return fulfillJson(state.profile, 200, `"${String(state.profile.version)}"`);
      }
      if (method === "PATCH") {
        const body = request.postDataJSON() as JsonRecord;
        state.profilePatchBodies.push(body);
        Object.assign(state.profile, body);
        state.profile.version = Number(state.profile.version) + 1;
        return fulfillJson(state.profile, 200, `"${String(state.profile.version)}"`);
      }
    }
    if (path === "/api/v1/documents/company-profile/logo" && method === "POST") {
      state.logoUploads += 1;
      state.profile.has_logo = true;
      state.profile.version = Number(state.profile.version) + 1;
      return fulfillJson(state.profile, 200, `"${String(state.profile.version)}"`);
    }
    if (path === "/api/v1/documents/company-profile/logo/content" && method === "GET") {
      return route.fulfill({
        status: 200,
        contentType: "image/png",
        headers: { ETag: `"${LOGO_SHA}"` },
        body: TINY_PNG,
      });
    }

    // -- templates ------------------------------------------------------------
    const templatesMatch = path.match(
      /^\/api\/v1\/documents\/templates(?:\/([^/]+))?(?:\/(.+))?$/,
    );
    if (templatesMatch) {
      const templateId = templatesMatch[1];
      const rest = templatesMatch[2];
      if (!templateId) {
        if (method === "GET") {
          let rows = state.templates;
          const docType = url.searchParams.get("document_type");
          const supplierId = url.searchParams.get("supplier_id");
          const customerId = url.searchParams.get("customer_id");
          const activeOnly = url.searchParams.get("active_only");
          if (docType) rows = rows.filter((r) => r.document_type === docType);
          if (supplierId) rows = rows.filter((r) => r.supplier_id === supplierId);
          if (customerId) rows = rows.filter((r) => r.customer_id === customerId);
          if (activeOnly === "true") rows = rows.filter((r) => r.is_active);
          return fulfillJson(rows);
        }
        if (method === "POST") {
          const body = request.postDataJSON() as JsonRecord;
          state.createBodies.push(body);
          const created = templateRecord({
            ...body,
            id: T_CREATED,
            version: 1,
            created_at: "2026-12-11T09:00:00Z",
            updated_at: "2026-12-11T09:00:00Z",
          });
          state.templates.push(created);
          return fulfillJson(created, 201, '"1"');
        }
      } else if (templateId === "active" && method === "GET") {
        let rows = state.templates.filter((r) => r.is_active);
        const docType = url.searchParams.get("document_type");
        const supplierId = url.searchParams.get("supplier_id");
        const customerId = url.searchParams.get("customer_id");
        if (docType) rows = rows.filter((r) => r.document_type === docType);
        if (supplierId) {
          rows = rows.filter(
            (r) => r.supplier_id === null || r.supplier_id === supplierId,
          );
        }
        if (customerId) {
          rows = rows.filter(
            (r) => r.customer_id === null || r.customer_id === customerId,
          );
        }
        return fulfillJson(rows);
      } else if (!rest) {
        const found = state.templates.find((r) => r.id === templateId);
        if (!found) {
          return fulfillJson(
            { error: { code: "not_found", message: "Template not found.", details: null, request_id: null } },
            404,
          );
        }
        if (method === "GET") {
          const quoted = `"${String(found.version)}${state.templateEtagSuffix}"`;
          return fulfillJson(
            found,
            200,
            state.templateEtagWeak ? `W/${quoted}` : quoted,
          );
        }
        if (method === "PATCH") {
          // Enforce If-Match like the real API, so a stale ETag is a 409
          // rather than a silent overwrite.
          const ifMatch = request.headers()["if-match"] ?? "";
          state.templatePatchIfMatches.push(ifMatch);
          if (ifMatch !== `"${String(found.version)}"`) {
            return fulfillJson(
              {
                error: {
                  code: "conflict",
                  message: `If-Match does not match the current version (${String(found.version)}).`,
                  details: null,
                  request_id: null,
                },
              },
              409,
            );
          }
          const body = request.postDataJSON() as JsonRecord;
          state.patchBodies.push({ id: templateId, body });
          if (body.name !== undefined) found.name = body.name;
          if (body.page_width_mm !== undefined) found.page_width_mm = body.page_width_mm;
          if (body.page_height_mm !== undefined) found.page_height_mm = body.page_height_mm;
          if (body.margin_mm !== undefined) found.margin_mm = body.margin_mm;
          if (body.layout !== undefined) found.layout = body.layout;
          found.version = Number(found.version) + 1;
          found.updated_at = "2026-12-11T10:00:00Z";
          return fulfillJson(found, 200, `"${String(found.version)}"`);
        }
      } else if (rest === "preview-data" && method === "GET") {
        const found = state.templates.find((r) => r.id === templateId);
        if (!found) {
          return fulfillJson(
            { error: { code: "not_found", message: "Template not found.", details: null, request_id: null } },
            404,
          );
        }
        const recordId = url.searchParams.get("record_id");
        state.previewRequests.push({ templateId, recordId });
        return fulfillJson(resolveTemplate(found, recordId ? "real" : "sample"));
      } else if (rest === "resolve-preview" && method === "POST") {
        const found = state.templates.find((r) => r.id === templateId);
        if (!found) {
          return fulfillJson(
            { error: { code: "not_found", message: "Template not found.", details: null, request_id: null } },
            404,
          );
        }
        const body = (request.postDataJSON() ?? {}) as JsonRecord;
        state.resolveRequests.push({ templateId, body });
        state.activeResolveRequests += 1;
        try {
          if (state.holdResolveRequests) {
            await new Promise<void>((resolve) => {
              state.pendingResolveReleases.push(resolve);
            });
          }
          const requestedLayout = (body.layout as JsonRecord | undefined) ?? {};
          const requestedSections =
            (requestedLayout.sections as Record<string, JsonRecord[]> | undefined) ??
            ((found.layout as JsonRecord).sections as Record<string, JsonRecord[]>);
          const resolved = resolveTemplate(
            { ...found, layout: { sections: requestedSections } },
            "sample",
          );
          const pageOverride = body.page as JsonRecord | undefined;
          if (pageOverride) {
            resolved.page = {
              width_mm: String(pageOverride.width_mm ?? found.page_width_mm),
              height_mm: String(pageOverride.height_mm ?? found.page_height_mm),
              margin_mm: String(pageOverride.margin_mm ?? found.margin_mm),
            };
          }
          return fulfillJson(resolved);
        } finally {
          state.activeResolveRequests -= 1;
        }
      } else if (
        (rest === "activate" || rest === "deactivate" || rest === "set-default") &&
        method === "POST"
      ) {
        const found = state.templates.find((r) => r.id === templateId);
        if (!found) {
          return fulfillJson(
            { error: { code: "not_found", message: "Template not found.", details: null, request_id: null } },
            404,
          );
        }
        if (rest === "activate") {
          found.is_active = true;
        } else if (rest === "deactivate") {
          found.is_active = false;
          found.is_default = false;
        } else {
          state.setDefaultIds.push(templateId);
          for (const row of state.templates) {
            if (
              row.document_type === found.document_type &&
              row.supplier_id === found.supplier_id &&
              row.customer_id === found.customer_id &&
              row.id !== templateId
            ) {
              row.is_default = false;
            }
          }
          found.is_active = true;
          found.is_default = true;
        }
        found.version = Number(found.version) + 1;
        return fulfillJson(found, 200, `"${String(found.version)}"`);
      }
    }

    if (path === "/api/v1/documents/field-catalogue" && method === "GET") {
      const docType = url.searchParams.get("document_type");
      const types = docType
        ? [catalogueFor(docType)]
        : [
            "purchase_order",
            "sales_order_acknowledgement",
            "sales_invoice",
            "putaway_label",
            "package_label",
          ].map(catalogueFor);
      return fulfillJson({ document_types: types });
    }

    const poDocMatch = path.match(
      /^\/api\/v1\/documents\/purchase-orders\/([^/]+)\/(document-data|document\.pdf)$/,
    );
    if (poDocMatch) {
      const poId = poDocMatch[1] ?? "";
      if (poDocMatch[2] === "document-data") {
        const templateId = url.searchParams.get("template_id");
        state.documentDataRequests.push({ poId, templateId });
        const template =
          state.templates.find((r) => r.id === templateId) ??
          state.templates.find(
            (r) =>
              r.document_type === "purchase_order" &&
              r.is_default &&
              r.supplier_id === SUPPLIER_NORTH_ID,
          ) ??
          state.templates.find(
            (r) => r.document_type === "purchase_order" && r.is_default,
          ) ??
          state.templates[0];
        return fulfillJson(resolveTemplate(template as JsonRecord, "real"));
      }
      const body = (request.postDataJSON() ?? {}) as JsonRecord;
      state.pdfRequests.push({ kind: "po", id: poId, body });
      return route.fulfill({
        status: 200,
        contentType: "application/pdf",
        headers: { "Content-Disposition": 'attachment; filename="po.pdf"' },
        body: PDF_BYTES,
      });
    }

    const putawayMatch = path.match(
      /^\/api\/v1\/documents\/putaway-labels\/([^/]+)\/document\.pdf$/,
    );
    if (putawayMatch && method === "POST") {
      const body = (request.postDataJSON() ?? {}) as JsonRecord;
      state.pdfRequests.push({
        kind: "putaway",
        id: putawayMatch[1] ?? "",
        body,
      });
      return route.fulfill({
        status: 200,
        contentType: "application/pdf",
        headers: { "Content-Disposition": 'attachment; filename="putaway.pdf"' },
        body: PDF_BYTES,
      });
    }

    // -- master / partner data ---------------------------------------------------
    if (path === "/api/v1/suppliers" && method === "GET") {
      return fulfillJson(pageEnvelope(SUPPLIERS));
    }
    const supplierMatch = path.match(/^\/api\/v1\/suppliers\/([^/]+)$/);
    if (supplierMatch && method === "GET") {
      const row = SUPPLIERS.find((s) => s.id === supplierMatch[1]) ?? SUPPLIERS[0];
      return fulfillJson(row, 200, '"2"');
    }
    if (path === "/api/v1/customers" && method === "GET") {
      return fulfillJson(pageEnvelope(CUSTOMERS));
    }
    const customerMatch = path.match(/^\/api\/v1\/customers\/([^/]+)$/);
    if (customerMatch && method === "GET") {
      const row = CUSTOMERS.find((c) => c.id === customerMatch[1]) ?? CUSTOMERS[0];
      return fulfillJson(row, 200, '"2"');
    }
    if (path === "/api/v1/payment-terms" && method === "GET") {
      return fulfillJson(pageEnvelope([]));
    }
    if (path === "/api/v1/vat-codes" && method === "GET") {
      return fulfillJson(
        pageEnvelope([
          {
            id: VAT_ID,
            code: "STD",
            name: "Standard",
            category: "standard",
            output_account_id: null,
            input_account_id: null,
            is_active: true,
            applies_to: "BOTH",
            rates: [
              {
                id: "00000000-0000-0000-0000-000000000502",
                rate_pct: "20.0000",
                valid_from: null,
                valid_to: null,
              },
            ],
          },
        ]),
      );
    }
    if (path === "/api/v1/warehouses" && method === "GET") {
      return fulfillJson(
        pageEnvelope([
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
        ]),
      );
    }
    if (path === "/api/v1/products" && method === "GET") {
      return fulfillJson(
        pageEnvelope([
          {
            id: PRODUCT_ID,
            sku: "FG-001-01",
            description: "Industrial Bearing 6204",
            category_id: "00000000-0000-0000-0000-000000000601",
            category_code: "BEA",
            category_name: "Bearings",
            type_id: "00000000-0000-0000-0000-000000000701",
            type_code: "FIN",
            type_name: "Finished",
            uom_id: UOM_EA_ID,
            retail_price: "6.95",
            wac: "4.8200",
            lead_time_days: 7,
            net_weight_kg: "0.120",
            gross_weight_kg: "0.150",
            unit_volume_m3: "0.001",
            lot_tracked: false,
            lot_policy: null,
            serial_tracked: false,
            sales_uom_id: null,
            sales_uom_conversion: null,
            vat_code_id: VAT_ID,
            expiry_tracked: false,
            default_supplier_id: SUPPLIER_NORTH_ID,
            is_active: true,
            version: 3,
            created_by: "MSBUK1",
            updated_by: "MSBUK1",
            created_at: "2026-01-02T09:00:00Z",
            updated_at: "2026-01-03T14:22:00Z",
          },
        ]),
      );
    }
    if (path === "/api/v1/uoms" && method === "GET") {
      return fulfillJson(
        pageEnvelope([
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
    if (path === "/api/v1/locations" && method === "GET") {
      return fulfillJson(pageEnvelope(LOCATIONS));
    }
    const locationMatch = path.match(/^\/api\/v1\/locations\/([^/]+)$/);
    if (locationMatch && method === "GET") {
      const row =
        LOCATIONS.find((l) => l.id === locationMatch[1]) ?? LOCATIONS[0];
      return fulfillJson(row, 200, '"1"');
    }
    if (path === "/api/v1/purchase-orders" && method === "GET") {
      const orders = [
        poOrder(PO_ONE_ID, "PO-20261205-001", SUPPLIER_NORTH_ID),
        poOrder(PO_TWO_ID, "PO-20261204-002", SUPPLIER_HYDRA_ID),
      ];
      const rows = orders.map(({ lines: _lines, charges: _charges, ...rest }) => {
        void _lines;
        void _charges;
        return rest;
      });
      return fulfillJson({
        data: rows,
        pagination: { page: 1, page_size: 20, total: rows.length, pages: 1 },
        summary: {
          open_po_count: 2,
          open_warehouse_count: 1,
          value_on_order: "115.68",
          late_count: 0,
          received_this_month_total: "0.00",
          received_this_month_count: 0,
        },
      });
    }
    const poMatch = path.match(/^\/api\/v1\/purchase-orders\/([^/]+)$/);
    if (poMatch && method === "GET") {
      const order =
        poMatch[1] === PO_TWO_ID
          ? poOrder(PO_TWO_ID, "PO-20261204-002", SUPPLIER_HYDRA_ID)
          : poOrder(PO_ONE_ID, "PO-20261205-001", SUPPLIER_NORTH_ID);
      return fulfillJson(order, 200, '"3"');
    }
    if (path === "/api/v1/dimensions" && method === "GET") {
      return fulfillJson(pageEnvelope([]));
    }
    if (path === "/api/v1/dimension-defaults" && method === "GET") {
      return fulfillJson({
        owner_type: url.searchParams.get("owner_type"),
        owner_id: url.searchParams.get("owner_id"),
        defaults: [],
      });
    }
    if (path === "/api/v1/charge-definitions" && method === "GET") {
      return fulfillJson(pageEnvelope([]));
    }
    if (path === "/api/v1/accounting-settings") {
      if (method === "GET") {
        return fulfillJson({
          fiscal_year_start_month: 4,
          ap_cutoff_days: 5,
          grni_account_id: null,
          vat_clearing_account_id: null,
          year_end_clearing_account_id: null,
          payment_run_sun: null,
          originating_sort_code: null,
          originating_account_number: null,
        });
      }
      if (method === "PATCH") {
        return fulfillJson(request.postDataJSON() ?? {});
      }
    }
    if (path === "/api/v1/accounts" && method === "GET") {
      return fulfillJson(pageEnvelope([]));
    }
    const bankMatch = path.match(
      /^\/api\/v1\/(suppliers|customers)\/([^/]+)\/bank-details$/,
    );
    if (bankMatch && method === "GET") {
      return fulfillJson({
        account_name: null,
        account_number: null,
        sort_code: null,
        iban: null,
        swift_bic: null,
      });
    }

    if (method === "GET") {
      return fulfillJson(pageEnvelope([]));
    }
    return fulfillJson({});
  });
  return state;
}

async function setup(page: Page, permissions: string[] = FULL_PERMISSIONS) {
  const state = await mockApi(page, permissions);
  await mockIncoterms(page);
  return state;
}

async function gotoDesigner(page: Page) {
  await page.goto(`/system/document-designer/${T_PO_DEFAULT}`);
  await expect(
    page.getByRole("heading", { name: "Document designer" }),
  ).toBeVisible({ timeout: 20000 });
  await expect(page.getByTestId("designer-canvas")).toBeVisible({
    timeout: 20000,
  });
  await page.getByTestId("designer-view-structure").click();
  await expect(page.getByTestId("designer-zone-grid")).toBeVisible({
    timeout: 20000,
  });
}

/** Default DOCUMENT view for the WYSIWYG canvas tests (no structure switch). */
async function gotoDesignerDocument(page: Page, templateId = T_PO_DEFAULT) {
  await page.goto(`/system/document-designer/${templateId}`);
  await expect(
    page.getByRole("heading", { name: "Document designer" }),
  ).toBeVisible({ timeout: 20000 });
  await expect(page.getByTestId("designer-canvas")).toBeVisible({
    timeout: 20000,
  });
}

/** Tabs + preview toolbar live in the sticky bar; renderer in the PREVIEW tabpanel. */
async function openPreviewTab(page: Page) {
  await page.getByRole("tab", { name: /Preview/ }).click();
  await expect(page.getByTestId("designer-preview-pane")).toBeVisible();
}

async function openCanvasTab(page: Page) {
  await page.getByRole("tab", { name: /Canvas/ }).click();
  await page.getByTestId("designer-view-structure").click();
  await expect(page.getByTestId("designer-zone-grid")).toBeVisible();
}

/** Click the block summary (not the card centre, which can hit an action button). */
async function selectBlock(
  zone: ReturnType<Page["getByTestId"]>,
  text?: string,
) {
  const card = text
    ? zone.getByTestId("designer-block").filter({ hasText: text })
    : zone.getByTestId("designer-block");
  await card.locator(".designer-block-main").click();
}

/**
 * Build an inner `company_address_line1` field block inside a column in
 * document_header (the lower section), mirroring the reported layout where
 * page_header already carries a top-level block with the same label.
 */
async function buildInnerAddressLine1InDocumentHeader(page: Page) {
  const docHeader = page.getByTestId("designer-zone-document_header");
  await page.getByTestId("add-block-document_header").click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "+ Field" })
    .click();
  await page
    .getByLabel("Field", { exact: true })
    .selectOption("company_address_line1");
  await page.getByTestId("add-column-document_header").click();
  // Cards no longer carry action buttons: select the block, then use the
  // properties-panel →COL button.
  await selectBlock(docHeader, "company_address_line1");
  await page
    .getByRole("button", {
      name: "Move company_address_line1 into following column",
    })
    .click();
  const inner = docHeader
    .getByTestId("designer-block")
    .filter({ hasText: "company_address_line1" });
  await expect(inner).toBeVisible();
  return inner;
}

/**
 * Native HTML5 drag in Playwright: dispatch a real DragEvent (with a
 * DataTransfer, which the grip handlers call into) and dragover/drop events
 * carrying client coordinates computed from bounding boxes.
 */
async function dispatchDragStart(grip: ReturnType<Page["locator"]>) {
  await grip.evaluate((el) => {
    el.dispatchEvent(
      new DragEvent("dragstart", {
        bubbles: true,
        cancelable: true,
        dataTransfer: new DataTransfer(),
      }),
    );
  });
}

async function dispatchDragAt(
  target: ReturnType<Page["locator"]>,
  type: "dragover" | "drop",
  clientX: number,
  clientY: number,
) {
  await target.dispatchEvent(type, { clientX, clientY });
}

function lastPatch(state: MockState): JsonRecord {
  const entry = state.patchBodies[state.patchBodies.length - 1];
  if (!entry) throw new Error("no template PATCH captured");
  return entry.body;
}

function layoutOf(body: JsonRecord): Record<string, JsonRecord[]> {
  return (body.layout as JsonRecord).sections as Record<string, JsonRecord[]>;
}

test("template list renders grouped defaults and scopes", async ({ page }) => {
  await setup(page);
  await page.goto("/system/document-designer");
  await expect(
    page.getByRole("heading", { name: "Document designer" }),
  ).toBeVisible();
  await expect(page.getByText("Default purchase order")).toBeVisible();
  await expect(page.getByText("Default").first()).toBeVisible();
  await expect(page.getByText("Northwind PO design")).toBeVisible();
  await expect(page.getByText("Party default")).toBeVisible();
  await expect(
    page.getByText("Supplier: NW-001 · Northwind Components").first(),
  ).toBeVisible();
  await expect(page.getByText("Default putaway label")).toBeVisible();
});

test("template list redirects to denied without design permission", async ({
  page,
}) => {
  await setup(page, ["dashboard:view", "identity:self"]);
  await page.goto("/system/document-designer");
  await expect(page).toHaveURL(/\/denied\?scope=documents%3Adesign%3Aedit/);
  await expect(
    page.getByRole("heading", { name: "Access denied" }),
  ).toBeVisible();
});

test("new template dialog assigns a supplier and opens the designer", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto("/system/document-designer");
  await page.getByRole("button", { name: "New template" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Template name").fill("Northwind overflow PO");
  await dialog.getByLabel("Supplier assignment").selectOption(SUPPLIER_NORTH_ID);
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(page).toHaveURL(
    new RegExp(`/system/document-designer/${T_CREATED}`),
  );
  await expect.poll(() => state.createBodies.length).toBe(1);
  expect(state.createBodies[0]).toMatchObject({
    document_type: "purchase_order",
    name: "Northwind overflow PO",
    supplier_id: SUPPLIER_NORTH_ID,
  });
  const createdLayout = state.createBodies[0]?.layout as JsonRecord;
  const createdSections = createdLayout.sections as Record<string, JsonRecord[]>;
  expect(createdSections.grid?.[0]).toMatchObject({ type: "table", source: "lines" });
});

test("canvas renders seven sections with seeded blocks", async ({ page }) => {
  await setup(page);
  await gotoDesigner(page);
  for (const section of SECTION_NAMES) {
    await expect(page.getByTestId(`designer-zone-${section}`)).toBeVisible();
  }
  const preGrid = page.getByTestId("designer-zone-pre_grid");
  await expect(preGrid.getByTestId("designer-block")).toHaveCount(3);
  await expect(preGrid.getByText("supplier_name")).toBeVisible();
  await expect(
    page.getByTestId("designer-zone-grid").getByText("Lines · 7 columns"),
  ).toBeVisible();
  await expect(
    page.getByTestId("designer-zone-page_footer").getByText("page_number"),
  ).toBeVisible();
});

test("keyboard move swaps block order and save patches the layout", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesigner(page);
  const preGrid = page.getByTestId("designer-zone-pre_grid");
  // Panel-only move: select the card first, then use the properties ↑.
  await selectBlock(preGrid, "warehouse_name");
  await page.getByRole("button", { name: "Move warehouse_name up" }).click();
  await expect(preGrid.getByTestId("designer-block").first()).toContainText(
    "warehouse_name",
  );
  // Selection followed the block: the panel still edits warehouse_name
  // (now first, so its ↑ is disabled and its width control is shown).
  await expect(
    page.getByRole("button", { name: "Move warehouse_name up" }),
  ).toBeDisabled();
  await expect(page.getByLabel("Block width percent")).toBeVisible();
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => state.patchBodies.length).toBeGreaterThan(0);
  const fields = (layoutOf(lastPatch(state)).pre_grid ?? []).map((b) => b.field);
  expect(fields).toEqual(["warehouse_name", "supplier_name", "reference"]);
});

test("save recovers when the template version moved on after loading", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesigner(page);
  // The template changes behind this page's back (another save, or the
  // sandbox data being reset), so the ETag the page holds is stale.
  const stored = state.templates.find((r) => r.id === T_PO_DEFAULT);
  if (!stored) throw new Error("default template missing from mock state");
  stored.version = Number(stored.version) + 1;
  const preGrid = page.getByTestId("designer-zone-pre_grid");
  await selectBlock(preGrid, "warehouse_name");
  await page.getByRole("button", { name: "Move warehouse_name up" }).click();
  await page.getByRole("button", { name: "Save" }).click();
  // Plain-English explanation, edits kept, no raw If-Match message.
  await expect(
    page.getByText("This template changed since you opened it"),
  ).toBeVisible();
  await expect(page.getByText("If-Match does not match")).toHaveCount(0);
  expect(state.patchBodies).toHaveLength(0);
  // Saving again is the deliberate overwrite and now succeeds.
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => state.patchBodies.length).toBe(1);
  const fields = (layoutOf(lastPatch(state)).pre_grid ?? []).map((b) => b.field);
  expect(fields).toEqual(["warehouse_name", "supplier_name", "reference"]);
});

for (const { suffix, weak } of [
  { suffix: "-gzip", weak: false },
  { suffix: "-zstd", weak: true },
]) {
  test(`save normalises a ${weak ? "weak " : ""}${suffix} proxy ETag before sending If-Match`, async ({
    page,
  }) => {
    const state = await setup(page);
    state.templateEtagSuffix = suffix;
    state.templateEtagWeak = weak;
    await gotoDesigner(page);
    const preGrid = page.getByTestId("designer-zone-pre_grid");
    await selectBlock(preGrid, "warehouse_name");
    await page.getByRole("button", { name: "Move warehouse_name up" }).click();
    await page.getByRole("button", { name: "Save" }).click();
    await expect.poll(() => state.patchBodies.length).toBe(1);
    expect(state.templatePatchIfMatches).toEqual(['"3"']);
    await expect(page.getByText("Template saved.")).toBeVisible();
  });
}

test("adding a text block with size and bold saves the new block", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesigner(page);
  await page.getByTestId("add-block-document_footer").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "+ Text" }).click();
  await page.getByLabel("Block text").fill("HELLO DESIGNER");
  await page.getByLabel("Size, pt").fill("14");
  await page.getByRole("button", { name: "Bold" }).click();
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => state.patchBodies.length).toBeGreaterThan(0);
  const footer = layoutOf(lastPatch(state)).document_footer ?? [];
  expect(footer[0]).toMatchObject({
    type: "text",
    text: "HELLO DESIGNER",
    size_pt: 14,
    bold: true,
  });
});

test("table column format change saves plain_2dp for unit_cost", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesigner(page);
  await selectBlock(page.getByTestId("designer-zone-grid"));
  await page.getByLabel("Format for column unit_cost").selectOption("plain_2dp");
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => state.patchBodies.length).toBeGreaterThan(0);
  const grid = layoutOf(lastPatch(state)).grid ?? [];
  const table = grid.find((b) => b.type === "table");
  const columns = (table?.columns as JsonRecord[]) ?? [];
  expect(columns.find((c) => c.field === "unit_cost")?.format).toBe("plain_2dp");
});

test("table column remove and add keeps exactly one lines table", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesigner(page);
  await selectBlock(page.getByTestId("designer-zone-grid"));
  await page.getByRole("button", { name: "Remove column expected_date" }).click();
  await page.getByRole("button", { name: "Add column", exact: true }).click();
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => state.patchBodies.length).toBeGreaterThan(0);
  const grid = layoutOf(lastPatch(state)).grid ?? [];
  const tables = grid.filter((b) => b.type === "table");
  expect(tables).toHaveLength(1);
  expect(tables[0]).toMatchObject({ source: "lines" });
  const columns = (tables[0]?.columns as JsonRecord[]) ?? [];
  expect(columns.map((c) => c.field)).not.toContain("expected_date");
  expect(columns).toHaveLength(7);
});

test("width controls set two pre-grid blocks to 50 percent", async ({ page }) => {
  const state = await setup(page);
  await gotoDesigner(page);
  const preGrid = page.getByTestId("designer-zone-pre_grid");
  await selectBlock(preGrid, "supplier_name");
  await page.getByLabel("Block width percent").fill("50");
  await selectBlock(preGrid, "warehouse_name");
  await page.getByLabel("Block width percent").fill("50");
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => state.patchBodies.length).toBeGreaterThan(0);
  const blocks = layoutOf(lastPatch(state)).pre_grid ?? [];
  expect(blocks[0]?.width_pct).toBe(50);
  expect(blocks[1]?.width_pct).toBe(50);
});

test("preview switches from sample to a real purchase order", async ({ page }) => {
  const state = await setup(page);
  await gotoDesigner(page);
  await openPreviewTab(page);
  await expect(page.getByTestId("designer-zone-grid")).toBeHidden();
  const renderer = page.getByTestId("document-renderer");
  await expect(renderer).toContainText("PO-20261211-042", { timeout: 15000 });
  await page.getByRole("button", { name: "Real record" }).click();
  await page.locator("#designer-preview-record").selectOption(PO_ONE_ID);
  await expect(renderer).toContainText("PO-20261205-001");
  await expect
    .poll(() =>
      state.previewRequests.some(
        (r) => r.templateId === T_PO_DEFAULT && r.recordId === PO_ONE_ID,
      ),
    )
    .toBe(true);
});

test("company profile saves and shows the logo preview", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/system/settings");
  await expect(
    page.getByRole("heading", { name: "Company document profile" }),
  ).toBeVisible();
  await page.locator("#company-profile-name").fill("Acme Widgets Ltd");
  await page.getByLabel("Company registration number").fill("01234567");
  await page.getByLabel("Email for supplier invoices").fill("accounts@example.co.uk");
  await page.locator("#company-profile-invoice-terms").fill("Payment within 30 days.");
  // Where customers pay needs the same permission as the bank account.
  await expect(page.locator("#company-profile-payment-note")).toHaveCount(0);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => state.profilePatchBodies.length).toBeGreaterThan(0);
  expect(state.profilePatchBodies[0]).toMatchObject({
    company_name: "Acme Widgets Ltd",
    company_registration_number: "01234567",
    accounts_payable_email: "accounts@example.co.uk",
    invoice_terms: "Payment within 30 days.",
    country_code: "GB",
  });
  const logo = page.getByTestId("company-logo-preview");
  await expect(logo).toBeVisible();
  await expect(logo).toHaveAttribute(
    "src",
    new RegExp(`/api/v1/documents/company-profile/logo/content\\?sha=${LOGO_SHA}`),
  );
});

test("company profile chooses the bank account printed on invoices", async ({ page }) => {
  const state = await setup(page, [...FULL_PERMISSIONS, "accounting:bank:reveal"]);
  await page.route("**/api/v1/bank-accounts?*", (route) =>
    route.fulfill({
      json: {
        data: [
          { id: BANK_ID, name: "Main current account", is_active: true },
          { id: "00000000-0000-0000-0000-000000009002", name: "Old account", is_active: false },
        ],
        pagination: { page: 1, page_size: 100, total: 2, pages: 1 },
      },
    }),
  );
  await page.goto("/system/settings");
  const picker = page.getByLabel("Bank account on invoices");
  await expect(picker.locator("option")).toHaveText([
    "None — no bank details printed",
    "Main current account",
  ]);
  await picker.selectOption(BANK_ID);
  await page.locator("#company-profile-payment-note").fill("Pay at example.com/pay");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => state.profilePatchBodies.length).toBe(1);
  expect(state.profilePatchBodies[0]).toMatchObject({
    invoice_bank_account_id: BANK_ID,
    payment_note: "Pay at example.com/pay",
  });
});

test("PO print page renders the designed document without form controls", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(
    `/purchasing/purchase-orders/${PO_ONE_ID}/print?template_id=${T_PO_DEFAULT}`,
  );
  const renderer = page.getByTestId("document-renderer");
  await expect(renderer).toContainText("PO-20261205-001", { timeout: 15000 });
  await expect(renderer).toContainText("Northwind Components");
  await expect(renderer.locator("input, select, textarea")).toHaveCount(0);
  await expect(renderer.locator("button")).toHaveCount(0);
  await expect(
    page.locator('[data-doc-section="page_footer"]'),
  ).toContainText("Page — of —");
  await expect(
    page.locator("[data-doc-section='page_footer']"),
  ).toBeVisible();
  const pageStyle = await page
    .locator("style[data-document-print-page]")
    .textContent();
  expect(pageStyle).toContain("@page");
  expect(state.documentDataRequests).toContainEqual({
    poId: PO_ONE_ID,
    templateId: T_PO_DEFAULT,
  });
});

test("DOC-31 PO print page leaves out a charges table with no rows", async ({
  page,
}) => {
  const state = await setup(page);
  const template = state.templates.find((entry) => entry.id === T_PO_DEFAULT);
  const sections = (template?.layout as JsonRecord).sections as Record<string, JsonRecord[]>;
  sections.post_grid?.unshift({
    type: "table",
    source: "charges",
    width_pct: 100,
    position: "left",
    columns: [col("definition_name", 50), col("effective_amount", 50)],
  });
  const printUrl = `/purchasing/purchase-orders/${PO_ONE_ID}/print?template_id=${T_PO_DEFAULT}`;
  const documentData = "**/purchase-orders/*/document-data*";
  const charges = page.locator('[data-doc-section="post_grid"] table');

  const response = page.waitForResponse(documentData);
  await page.goto(printUrl);
  await expect(charges).toHaveCount(1, { timeout: 15000 });
  const resolved = (await (await response).json()) as {
    sections: Record<string, JsonRecord[]>;
  };

  for (const block of resolved.sections.post_grid ?? []) {
    if (block.source === "charges") {
      block.rows = [];
    }
  }
  await page.route(documentData, (route) => route.fulfill({ json: resolved }));
  await page.goto(printUrl);
  await expect(page.locator('[data-doc-section="grid"] table')).toHaveCount(1, {
    timeout: 15000,
  });
  await expect(charges).toHaveCount(0);
});

test("PO print navigation carries the selected template_id", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/purchasing/purchase-orders/${PO_ONE_ID}`);
  await expect(page.locator("#po-document-template")).toBeVisible();
  await page
    .locator("#po-document-template")
    .selectOption(T_PO_GLOBAL_ALT);
  await page.getByRole("button", { name: "Print" }).click();
  await expect(page).toHaveURL(
    new RegExp(
      `/purchasing/purchase-orders/${PO_ONE_ID}/print\\?template_id=${T_PO_GLOBAL_ALT}`,
    ),
  );
  await expect
    .poll(() =>
      state.documentDataRequests.some(
        (r) => r.poId === PO_ONE_ID && r.templateId === T_PO_GLOBAL_ALT,
      ),
    )
    .toBe(true);
});

test("PO PDF posts the selected template and downloads the file", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/purchasing/purchase-orders/${PO_ONE_ID}`);
  await expect(page.locator("#po-document-template")).toBeVisible();
  await page
    .locator("#po-document-template")
    .selectOption(T_PO_GLOBAL_ALT);
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "PDF" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("PO-20261205-001.pdf");
  await expect.poll(() => state.pdfRequests.length).toBe(1);
  expect(state.pdfRequests[0]).toMatchObject({
    kind: "po",
    id: PO_ONE_ID,
    body: { template_id: T_PO_GLOBAL_ALT },
  });
});

test("supplier form party design section sets the party default", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/master-data/suppliers/${SUPPLIER_NORTH_ID}`);
  await expect(
    page.getByRole("heading", { name: "Purchase order design" }),
  ).toBeVisible();
  const select = page.locator("#party-design-supplier-template");
  await expect(select).toHaveValue(T_PO_NORTH_DEFAULT);
  await select.selectOption(T_PO_NORTH_ALT);
  await expect.poll(() => state.setDefaultIds).toContain(T_PO_NORTH_ALT);
});

test("putaway label PDF posts the location and downloads the label", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/master-data/locations/${LOCATION_ONE_ID}`);
  await expect(
    page.getByRole("heading", { name: "Putaway label" }),
  ).toBeVisible();
  await expect(page.locator("#location-label-template")).toBeVisible();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Label PDF" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("putaway-A-01-01.pdf");
  await expect.poll(() => state.pdfRequests.length).toBe(1);
  expect(state.pdfRequests[0]).toMatchObject({
    kind: "putaway",
    id: LOCATION_ONE_ID,
  });
});

test("block position right on totals saves and previews offset; logo centre offsets too", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesigner(page);

  // Totals: POSITION=RIGHT (align stays right, as content alignment).
  await selectBlock(page.getByTestId("designer-zone-post_grid"));
  await expect(
    page.getByText("Places the block in its row; Align positions text inside it."),
  ).toBeVisible();
  await page.getByLabel("Block position").selectOption("right");
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => state.patchBodies.length).toBeGreaterThan(0);
  const totals = (layoutOf(lastPatch(state)).post_grid ?? []).find(
    (b) => b.type === "totals",
  );
  expect(totals).toMatchObject({ position: "right", align: "right", width_pct: 50 });

  await openPreviewTab(page);
  const renderer = page.getByTestId("document-renderer");
  const totalsWrapper = renderer.locator('[data-position="right"][data-block-kind="totals"]');
  await expect(totalsWrapper).toBeVisible({ timeout: 15000 });
  await expect(totalsWrapper).toHaveAttribute("data-position", "right");
  const totalsMargin = await totalsWrapper.evaluate(
    (el) => (el as HTMLElement).style.marginLeft,
  );
  // Chromium simplifies calc(100% - 50%) to calc(50%) in the inline style.
  expect(totalsMargin).toMatch(/calc\((100% - 50%|50%)\)/);
  const totalsBox = await totalsWrapper.boundingBox();
  const rendererBox = await renderer.boundingBox();
  expect(totalsBox).not.toBeNull();
  expect(rendererBox).not.toBeNull();
  if (totalsBox && rendererBox) {
    expect(totalsBox.x).toBeGreaterThan(rendererBox.x + 80);
  }

  // Logo centre case: select the logo card by its grip (its main label is
  // squeezed at 25% width on the canvas), set POSITION=CENTER, save again.
  await openCanvasTab(page);
  const patchCountBefore = state.patchBodies.length;
  await page
    .getByTestId("designer-zone-page_header")
    .getByTestId("designer-block")
    .first()
    .locator(".designer-grip")
    .click();
  await page.getByLabel("Block position").selectOption("center");
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => state.patchBodies.length).toBeGreaterThan(patchCountBefore);
  const logo = (layoutOf(lastPatch(state)).page_header ?? []).find(
    (b) => b.type === "logo",
  );
  expect(logo).toMatchObject({ position: "center" });

  await openPreviewTab(page);
  const logoWrapper = renderer.locator('[data-position="center"][data-block-kind="logo"]');
  await expect(logoWrapper).toBeVisible({ timeout: 15000 });
  await expect(logoWrapper).toHaveAttribute("data-position", "center");
  const logoMargin = await logoWrapper.evaluate(
    (el) => (el as HTMLElement).style.marginLeft,
  );
  // Chromium simplifies calc((100% - 25%)/2) to calc(37.5%).
  expect(logoMargin).toContain("37.5%");
});

test("column in page header: +COLUMN then arrow-COL moves address line 1 into the column and saves", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesigner(page);
  const pageHeader = page.getByTestId("designer-zone-page_header");

  await pageHeader.getByTestId("add-column-page_header").click();
  await expect(pageHeader.getByTestId("designer-column")).toBeVisible();
  // Give the block a non-default width first: →COL must preserve it exactly
  // (previously entering a column reset width_pct to 100).
  await selectBlock(pageHeader, "company_address_line1");
  await page.getByLabel("Block width percent").fill("45");
  await page
    .getByRole("button", { name: "Move company_address_line1 into following column" })
    .click();
  await expect(pageHeader.getByTestId("designer-column")).toContainText(
    "company_address_line1",
  );
  const innerCard = pageHeader
    .getByTestId("designer-column")
    .getByTestId("designer-block")
    .filter({ hasText: "company_address_line1" });
  const innerBasis = await innerCard.evaluate(
    (el) => (el.parentElement as HTMLElement).style.flexBasis,
  );
  expect(innerBasis).toContain("45%");

  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => state.patchBodies.length).toBeGreaterThan(0);
  const header = layoutOf(lastPatch(state)).page_header ?? [];
  const column = header.find((b) => b.type === "column");
  expect(column).toMatchObject({ type: "column", width_pct: 50 });
  const inner = (column?.blocks as JsonRecord[]) ?? [];
  expect(inner).toHaveLength(1);
  expect(inner[0]).toMatchObject({
    type: "field",
    field: "company_address_line1",
    width_pct: 45,
  });
  expect(header.some((b) => b.type === "field" && b.field === "company_address_line1")).toBe(
    false,
  );

  await openPreviewTab(page);
  const columnWrapper = page
    .getByTestId("document-renderer")
    .locator('[data-kind="column"]')
    .first();
  await expect(columnWrapper).toBeVisible({ timeout: 15000 });
  await expect(columnWrapper).toContainText("1 Example Street");
});

test("column in page header: arrow-OUT moves the address back to top level and saves", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesigner(page);
  const pageHeader = page.getByTestId("designer-zone-page_header");

  await pageHeader.getByTestId("add-column-page_header").click();
  await selectBlock(pageHeader, "company_address_line1");
  await page
    .getByRole("button", { name: "Move company_address_line1 into following column" })
    .click();
  await expect(pageHeader.getByTestId("designer-column")).toContainText(
    "company_address_line1",
  );

  // Select the inner card, then use the panel ←OUT button.
  await selectBlock(pageHeader, "company_address_line1");
  await page
    .getByRole("button", { name: "Move company_address_line1 out of column" })
    .click();
  await expect(pageHeader.getByTestId("designer-column")).not.toContainText(
    "company_address_line1",
  );

  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => state.patchBodies.length).toBeGreaterThan(0);
  const header = layoutOf(lastPatch(state)).page_header ?? [];
  const column = header.find((b) => b.type === "column");
  expect(column).toMatchObject({ type: "column", width_pct: 50 });
  expect((column?.blocks as JsonRecord[]) ?? []).toHaveLength(0);
  expect(header.some((b) => b.type === "field" && b.field === "company_address_line1")).toBe(
    true,
  );
});

test("sticky bar keeps SAVE and template name visible and clickable at page bottom", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesigner(page);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const saveButton = page.getByRole("button", { name: "Save" });
  const nameInput = page.locator("#designer-template-name");
  await expect(saveButton).toBeVisible();
  await expect(nameInput).toBeVisible();
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  for (const locator of [saveButton, nameInput]) {
    const box = await locator.boundingBox();
    expect(box).not.toBeNull();
    if (box && viewport) {
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    }
  }
  await expect(saveButton).toBeEnabled();
  // Clicking proves it receives events (not obscured by scrolling content).
  await saveButton.click();
  await expect.poll(() => state.patchBodies.length).toBeGreaterThan(0);
});

test("page setup button toggles the panel with a plain label, reachable while scrolled down", async ({
  page,
}) => {
  await setup(page);
  await gotoDesigner(page);
  const toggle = page.getByRole("button", { name: /Page setup/ });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toHaveText("Page setup");
  await expect(page.locator("#designer-page-preset")).toBeHidden();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#designer-page-preset")).toBeVisible();
  await page.locator("#designer-width-mm").fill("180");
  await expect(toggle).toHaveText("Page setup");

  // While scrolled to the bottom the sticky toggle still opens/closes it.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#designer-width-mm")).toBeHidden();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#designer-width-mm")).toBeVisible();
  await expect(page.locator("#designer-width-mm")).toHaveValue("180");
});

test("canvas/preview tabs: canvas default, preview replaces sheet, draft preserved, arrow key activates preview", async ({
  page,
}) => {
  await setup(page);
  await gotoDesigner(page);
  const canvasTab = page.getByRole("tab", { name: /Canvas/ });
  const previewTab = page.getByRole("tab", { name: /Preview/ });
  await expect(canvasTab).toHaveAttribute("aria-selected", "true");
  await expect(previewTab).toHaveAttribute("aria-selected", "false");
  await expect(page.getByTestId("designer-zone-grid")).toBeVisible();
  await expect(page.getByTestId("designer-preview-pane")).toBeHidden();

  // Draft edits: rename the template and select a block (width control shows).
  await page.locator("#designer-template-name").fill("Renamed draft template");
  await selectBlock(page.getByTestId("designer-zone-pre_grid"), "supplier_name");
  await expect(page.getByLabel("Block width percent")).toBeVisible();

  await previewTab.click();
  await expect(previewTab).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("designer-preview-pane")).toBeVisible();
  await expect(page.getByTestId("designer-zone-grid")).toBeHidden();
  await expect(page.getByTestId("document-renderer")).toContainText(
    "PO-20261211-042",
    { timeout: 15000 },
  );

  await canvasTab.click();
  await expect(canvasTab).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("designer-zone-grid")).toBeVisible();
  await expect(page.locator("#designer-template-name")).toHaveValue(
    "Renamed draft template",
  );
  // Selection survived the round trip: properties still edit supplier_name.
  await expect(page.getByLabel("Block width percent")).toBeVisible();

  await canvasTab.focus();
  await page.keyboard.press("ArrowRight");
  await expect(previewTab).toHaveAttribute("aria-selected", "true");
  await expect(previewTab).toBeFocused();
  await expect(page.getByTestId("designer-preview-pane")).toBeVisible();
});

test("sticky tabs and preview toolbar work from page bottom in both tabs", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesigner(page);
  const canvasTab = page.getByRole("tab", { name: /Canvas/ });
  const previewTab = page.getByRole("tab", { name: /Preview/ });
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();

  const expectInViewport = async (
    locator: ReturnType<Page["getByRole"]>,
  ) => {
    const box = await locator.boundingBox();
    expect(box).not.toBeNull();
    if (box && viewport) {
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    }
  };

  // Draft edits that must survive the tab round trips below.
  await page.locator("#designer-template-name").fill("Renamed draft template");
  await selectBlock(page.getByTestId("designer-zone-pre_grid"), "supplier_name");
  await expect(page.getByLabel("Block width percent")).toBeVisible();

  // CANVAS at page bottom: the tablist is pinned in the sticky bar.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(canvasTab).toBeVisible();
  await expect(previewTab).toBeVisible();
  await expectInViewport(canvasTab);
  await expectInViewport(previewTab);

  await previewTab.click();
  await expect(previewTab).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("designer-preview-pane")).toBeVisible();
  await expect(page.getByTestId("designer-zone-grid")).toBeHidden();
  await expect(page.getByTestId("document-renderer")).toContainText(
    "PO-20261211-042",
    { timeout: 15000 },
  );

  // PREVIEW at page bottom: the toolbar is pinned too; switch sample -> real there.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const realRecordButton = page.getByRole("button", { name: "Real record" });
  const recordSelect = page.locator("#designer-preview-record");
  await expect(realRecordButton).toBeVisible();
  await expect(recordSelect).toBeVisible();
  await expectInViewport(realRecordButton);
  await expectInViewport(recordSelect);
  await realRecordButton.click();
  await recordSelect.selectOption(PO_ONE_ID);
  await expect(page.getByTestId("document-renderer")).toContainText(
    "PO-20261205-001",
  );
  await expect
    .poll(() =>
      state.previewRequests.some(
        (r) => r.templateId === T_PO_DEFAULT && r.recordId === PO_ONE_ID,
      ),
    )
    .toBe(true);

  // Back to CANVAS from the bottom (still scrolled down): sheet and draft return.
  await canvasTab.click();
  await expect(canvasTab).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("designer-zone-grid")).toBeVisible();
  await expect(page.locator("#designer-template-name")).toHaveValue(
    "Renamed draft template",
  );
  // Selection survived: properties still edit the supplier_name block.
  await expect(page.getByLabel("Block width percent")).toBeVisible();
});

test("canvas row packing: 40/20/40 columns share one line inside the zone", async ({
  page,
}) => {
  await setup(page);
  await gotoDesigner(page);
  const zone = page.getByTestId("designer-zone-document_footer");
  for (let i = 0; i < 3; i += 1) {
    await page.getByTestId("add-column-document_footer").click();
  }
  const columns = zone.getByTestId("designer-column");
  await expect(columns).toHaveCount(3);
  const widths = [40, 20, 40];
  for (let i = 0; i < widths.length; i += 1) {
    await columns.nth(i).locator(".designer-block-main").click();
    await page.getByLabel("Block width percent").fill(String(widths[i]));
  }
  await columns.first().scrollIntoViewIfNeeded();
  const boxes = await Promise.all(
    widths.map((_, i) => columns.nth(i).boundingBox()),
  );
  for (const box of boxes) {
    expect(box).not.toBeNull();
  }
  if (boxes.every(Boolean)) {
    // Same line: all three column cards start at (about) the same y.
    expect(Math.abs((boxes[1]?.y ?? 0) - (boxes[0]?.y ?? 0))).toBeLessThanOrEqual(2);
    expect(Math.abs((boxes[2]?.y ?? 0) - (boxes[0]?.y ?? 0))).toBeLessThanOrEqual(2);
    // No overflow/clip: the last column ends inside the zone's right edge.
    const zoneBox = await zone.boundingBox();
    expect(zoneBox).not.toBeNull();
    const last = boxes[2];
    if (zoneBox && last) {
      expect(last.x + last.width).toBeLessThanOrEqual(
        zoneBox.x + zoneBox.width + 2,
      );
    }
  }
});

test("selection isolation: editing an inner block in document_header leaves the page_header block untouched", async ({
  page,
}) => {
  await setup(page);
  await gotoDesigner(page);
  const inner = await buildInnerAddressLine1InDocumentHeader(page);

  // The same-labelled top-level block in the section above (page_header).
  const above = page
    .getByTestId("designer-zone-page_header")
    .getByTestId("designer-block")
    .filter({ hasText: "company_address_line1" });
  await expect(above).toBeVisible();
  const wrapperMetrics = (locator: ReturnType<Page["locator"]>) =>
    locator.evaluate((el) => {
      const wrapper = el.parentElement as HTMLElement;
      return {
        flexBasis: wrapper.style.flexBasis,
        width: wrapper.getBoundingClientRect().width,
      };
    });
  const before = await wrapperMetrics(above);

  await inner.locator(".designer-block-main").click();
  await expect(page.locator(".designer-sheet .is-selected")).toHaveCount(1);
  await page.getByLabel("Block width percent").fill("60");

  // Exactly one highlighted card in the whole canvas, and it is the inner one.
  await expect(page.locator(".designer-sheet .is-selected")).toHaveCount(1);
  await expect(inner).toHaveClass(/is-selected/);
  await expect(above).not.toHaveClass(/is-selected/);
  const innerBasis = await inner.evaluate(
    (el) => (el.parentElement as HTMLElement).style.flexBasis,
  );
  expect(innerBasis).toContain("60%");

  // The same-labelled block above kept its width.
  const after = await wrapperMetrics(above);
  expect(after.flexBasis).toBe(before.flexBasis);
  expect(Math.abs(after.width - before.width)).toBeLessThanOrEqual(2);

  // Every draft bid in the DOM is unique.
  const bids = await page
    .locator("[data-bid]")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-bid")));
  expect(bids.length).toBeGreaterThan(0);
  expect(new Set(bids).size).toBe(bids.length);
});

test("narrow inner block: 10% width card does not spill horizontally", async ({
  page,
}) => {
  await setup(page);
  await gotoDesigner(page);
  const inner = await buildInnerAddressLine1InDocumentHeader(page);
  await inner.locator(".designer-block-main").click();
  await page.getByLabel("Block width percent").fill("10");

  const metrics = await inner.evaluate((el) => {
    const wrapper = el.parentElement as HTMLElement;
    return {
      scrollWidth: el.scrollWidth,
      clientWidth: wrapper.clientWidth,
    };
  });
  // At mobile width 10% of the 50% column is ~14px — narrower than the
  // card's own horizontal padding + borders, so scrollWidth (which includes
  // padding) cannot fit the wrapper there. The card itself (grip + summary
  // only — action buttons now live in the properties panel) must still not
  // spill past the column wrapper at any viewport.
  if (metrics.clientWidth > 24) {
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 2);
  }
  await expect(
    page.locator(".designer-sheet .designer-block-actions"),
  ).toHaveCount(0);
  const column = page
    .getByTestId("designer-zone-document_header")
    .getByTestId("designer-column");
  const columnBox = await column.boundingBox();
  expect(columnBox).not.toBeNull();
  const gripBox = await inner.locator(".designer-grip").boundingBox();
  expect(gripBox).not.toBeNull();
  if (gripBox && columnBox) {
    expect(gripBox.x).toBeGreaterThanOrEqual(columnBox.x - 2);
    expect(gripBox.x + gripBox.width).toBeLessThanOrEqual(
      columnBox.x + columnBox.width + 2,
    );
  }
});

/** Set the first two pre-grid blocks to 50/50 so they share one known row. */
async function setPreGridPairTo50(page: Page) {
  const preGrid = page.getByTestId("designer-zone-pre_grid");
  await selectBlock(preGrid, "supplier_name");
  await page.getByLabel("Block width percent").fill("50");
  await selectBlock(preGrid, "warehouse_name");
  await page.getByLabel("Block width percent").fill("50");
  return preGrid;
}

function blockCard(
  zone: ReturnType<Page["getByTestId"]>,
  text: string,
) {
  return zone.getByTestId("designer-block").filter({ hasText: text });
}

test("drag guides appear in the hovered section only while dragging", async ({
  page,
}) => {
  await setup(page);
  await gotoDesigner(page);
  const preGrid = page.getByTestId("designer-zone-pre_grid");
  const supplier = blockCard(preGrid, "supplier_name");
  await supplier.scrollIntoViewIfNeeded();
  await dispatchDragStart(supplier.locator(".designer-grip"));
  const box = await supplier.boundingBox();
  expect(box).not.toBeNull();
  if (!box) return;
  await dispatchDragAt(
    preGrid,
    "dragover",
    box.x + box.width / 2,
    box.y + box.height / 2,
  );
  await expect
    .poll(() => preGrid.locator(".designer-guide-line").count())
    .toBeGreaterThan(0);
  // Only the hovered section shows guides.
  await expect(
    page.getByTestId("designer-zone-grid").locator(".designer-guide-line"),
  ).toHaveCount(0);
});

test("snap to boundary: drop near the right edge of the first block inserts after it", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesigner(page);
  const preGrid = await setPreGridPairTo50(page);

  const supplier = blockCard(preGrid, "supplier_name");
  const reference = blockCard(preGrid, "reference");
  // Give the dragged block a distinctive width: the drop must preserve it.
  await selectBlock(preGrid, "reference");
  await page.getByLabel("Block width percent").fill("45");
  await supplier.scrollIntoViewIfNeeded();
  const supplierBox = await supplier.boundingBox();
  expect(supplierBox).not.toBeNull();
  if (!supplierBox) return;
  const rightEdgeX = supplierBox.x + supplierBox.width;
  const midY = supplierBox.y + supplierBox.height / 2;

  await dispatchDragStart(reference.locator(".designer-grip"));
  // Pointer 3px left of supplier_name's right edge (within the 10px snap
  // threshold; the next boundary, warehouse's left edge, is 9px away).
  await dispatchDragAt(preGrid, "dragover", rightEdgeX - 3, midY);
  const snapped = preGrid.locator(".designer-guide-line.is-snapped");
  await expect(snapped).toHaveCount(1);
  const snappedBox = await snapped.boundingBox();
  expect(snappedBox).not.toBeNull();
  if (snappedBox) {
    expect(Math.abs(snappedBox.x - rightEdgeX)).toBeLessThanOrEqual(3);
  }

  await dispatchDragAt(preGrid, "drop", rightEdgeX - 3, midY);
  const cards = preGrid.getByTestId("designer-block");
  await expect(cards.nth(0)).toContainText("supplier_name");
  await expect(cards.nth(1)).toContainText("reference");
  await expect(cards.nth(2)).toContainText("warehouse_name");

  // Saving proves the flat order is [supplier, reference, warehouse] and
  // that snapping did not mutate the dragged block's width.
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => state.patchBodies.length).toBeGreaterThan(0);
  const blocks = layoutOf(lastPatch(state)).pre_grid ?? [];
  expect(blocks.map((b) => b.field)).toEqual([
    "supplier_name",
    "reference",
    "warehouse_name",
  ]);
  expect(blocks.map((b) => b.width_pct)).toEqual([50, 45, 50]);
});

test("no snap mid-card: no emphasised guide and insertion follows before-card fallback", async ({
  page,
}) => {
  await setup(page);
  await gotoDesigner(page);
  const preGrid = await setPreGridPairTo50(page);

  const warehouse = blockCard(preGrid, "warehouse_name");
  const reference = blockCard(preGrid, "reference");
  await warehouse.scrollIntoViewIfNeeded();
  const warehouseBox = await warehouse.boundingBox();
  expect(warehouseBox).not.toBeNull();
  if (!warehouseBox) return;
  const midX = warehouseBox.x + warehouseBox.width / 2;
  const midY = warehouseBox.y + warehouseBox.height / 2;
  // The pointer is far from every boundary (edges of a 50% card).
  expect(warehouseBox.width / 2).toBeGreaterThan(20);

  await dispatchDragStart(reference.locator(".designer-grip"));
  await dispatchDragAt(warehouse, "dragover", midX, midY);
  await expect
    .poll(() => preGrid.locator(".designer-guide-line").count())
    .toBeGreaterThan(0);
  await expect(
    preGrid.locator(".designer-guide-line.is-snapped"),
  ).toHaveCount(0);

  // Fallback: insert BEFORE the hovered warehouse_name card.
  await dispatchDragAt(warehouse, "drop", midX, midY);
  const cards = preGrid.getByTestId("designer-block");
  await expect(cards.nth(0)).toContainText("supplier_name");
  await expect(cards.nth(1)).toContainText("reference");
  await expect(cards.nth(2)).toContainText("warehouse_name");
});

test("column snap: drop near the right edge of the last inner block moves the dragged inner block after it", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesigner(page);
  const docHeader = page.getByTestId("designer-zone-document_header");
  // Column in document_header holding [company_address_line1], then move
  // order_date into it (prepended): inners become [order_date, address].
  await buildInnerAddressLine1InDocumentHeader(page);
  await selectBlock(docHeader, "order_date");
  await page
    .getByRole("button", { name: "Move order_date into following column" })
    .click();
  const column = docHeader.getByTestId("designer-column");
  const inners = column.getByTestId("designer-block");
  await expect(inners.nth(0)).toContainText("order_date");
  await expect(inners.nth(1)).toContainText("company_address_line1");

  // Put both inners at 50% so they share one row with a known boundary.
  await inners.nth(0).locator(".designer-block-main").click();
  await page.getByLabel("Block width percent").fill("50");
  await inners.nth(1).locator(".designer-block-main").click();
  await page.getByLabel("Block width percent").fill("50");

  const firstInner = inners.nth(0);
  const lastInner = inners.nth(1);
  await lastInner.scrollIntoViewIfNeeded();
  const lastBox = await lastInner.boundingBox();
  expect(lastBox).not.toBeNull();
  if (!lastBox) return;
  const rightEdgeX = lastBox.x + lastBox.width;
  const midY = lastBox.y + lastBox.height / 2;

  await dispatchDragStart(firstInner.locator(".designer-grip"));
  await dispatchDragAt(lastInner, "dragover", rightEdgeX - 3, midY);
  await expect(
    docHeader.locator(".designer-guide-line.is-snapped"),
  ).toHaveCount(1);

  // Snapped after the last inner block: order_date moves to the end.
  await dispatchDragAt(lastInner, "drop", rightEdgeX - 3, midY);
  await expect(inners.nth(0)).toContainText("company_address_line1");
  await expect(inners.nth(1)).toContainText("order_date");

  // Within-column drag must not reset the dragged block's width to 100.
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => state.patchBodies.length).toBeGreaterThan(0);
  const columnLayout = (layoutOf(lastPatch(state)).document_header ?? []).find(
    (b) => b.type === "column",
  );
  const savedInners = (columnLayout?.blocks as JsonRecord[]) ?? [];
  expect(savedInners.map((b) => b.field)).toEqual([
    "company_address_line1",
    "order_date",
  ]);
  expect(savedInners.map((b) => b.width_pct)).toEqual([50, 50]);
});

test("cards carry no action buttons; panel-only flow reorders, moves out, and removes an inner block", async ({
  page,
}) => {
  await setup(page);
  await gotoDesigner(page);

  // (a) No card-level ↑/↓/×/→COL/←OUT controls anywhere on the sheet.
  const sheet = page.locator(".designer-sheet");
  await expect(sheet.locator(".designer-block-actions")).toHaveCount(0);
  await expect(
    sheet.getByRole("button", { name: /^Move .+ (up|down)$/ }),
  ).toHaveCount(0);
  await expect(
    sheet.getByRole("button", { name: /^Remove .+/ }),
  ).toHaveCount(0);
  await expect(
    sheet.getByRole("button", { name: /into following column|out of column/ }),
  ).toHaveCount(0);

  // (b) Panel-only flow on an inner block, without any drag.
  const docHeader = page.getByTestId("designer-zone-document_header");
  await buildInnerAddressLine1InDocumentHeader(page);
  await selectBlock(docHeader, "order_date");
  await page
    .getByRole("button", { name: "Move order_date into following column" })
    .click();
  const column = docHeader.getByTestId("designer-column");
  const inners = column.getByTestId("designer-block");
  await expect(inners).toHaveCount(2);
  await expect(inners.nth(0)).toContainText("order_date");
  await expect(inners.nth(1)).toContainText("company_address_line1");

  // Select the second inner block and move it up within the column.
  await inners.nth(1).locator(".designer-block-main").click();
  await page
    .getByRole("button", { name: "Move company_address_line1 up" })
    .click();
  await expect(inners.nth(0)).toContainText("company_address_line1");
  await expect(inners.nth(1)).toContainText("order_date");
  // Selection followed the block: still attached (now first — ↑ disabled).
  await expect(
    page.getByRole("button", { name: "Move company_address_line1 up" }),
  ).toBeDisabled();
  await expect(page.getByLabel("Block width percent")).toBeVisible();

  // Move it back out to the top level via the panel.
  await page
    .getByRole("button", { name: "Move company_address_line1 out of column" })
    .click();
  await expect(inners).toHaveCount(1);
  await expect(inners.nth(0)).toContainText("order_date");
  await expect(
    docHeader
      .getByTestId("designer-block")
      .filter({ hasText: "company_address_line1" }),
  ).toHaveCount(1);
  // Selection followed the block out of the column (panel still attached).
  await expect(
    page.getByRole("button", { name: "Move company_address_line1 up" }),
  ).toBeEnabled();
  // Its width_pct travelled unchanged through →COL and ←OUT: created at
  // 50%, still 50% (the old move paths reset it to 100).
  await expect(page.getByLabel("Block width percent")).toHaveValue("50");

  // Remove it from the panel; the block is gone from the section.
  await page.getByRole("button", { name: "Remove block" }).click();
  await expect(
    docHeader
      .getByTestId("designer-block")
      .filter({ hasText: "company_address_line1" }),
  ).toHaveCount(0);
  await expect(page.getByText("No block selected")).toBeVisible();
});

test("drag into a column preserves width_pct exactly", async ({ page }) => {
  const state = await setup(page);
  await gotoDesigner(page);
  const pageHeader = page.getByTestId("designer-zone-page_header");

  // company_address_line1 at 45% in page_header, column appended after it.
  await selectBlock(pageHeader, "company_address_line1");
  await page.getByLabel("Block width percent").fill("45");
  await pageHeader.getByTestId("add-column-page_header").click();
  const column = pageHeader.getByTestId("designer-column");
  await expect(column).toBeVisible();

  const dragged = blockCard(pageHeader, "company_address_line1");
  await column.scrollIntoViewIfNeeded();
  const columnBox = await column.boundingBox();
  expect(columnBox).not.toBeNull();
  if (!columnBox) return;
  const dropX = columnBox.x + columnBox.width / 2;
  const dropY = columnBox.y + columnBox.height / 2;

  await dispatchDragStart(dragged.locator(".designer-grip"));
  await dispatchDragAt(column, "dragover", dropX, dropY);
  await expect
    .poll(() => pageHeader.locator(".designer-guide-line").count())
    .toBeGreaterThan(0);
  await dispatchDragAt(column, "drop", dropX, dropY);

  // Draft wrapper keeps the 45% basis inside the column...
  await expect(column).toContainText("company_address_line1");
  const innerCard = column
    .getByTestId("designer-block")
    .filter({ hasText: "company_address_line1" });
  const innerBasis = await innerCard.evaluate(
    (el) => (el.parentElement as HTMLElement).style.flexBasis,
  );
  expect(innerBasis).toContain("45%");

  // ...and so does the saved layout (previously reset to 100 on drop).
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => state.patchBodies.length).toBeGreaterThan(0);
  const columnLayout = (layoutOf(lastPatch(state)).page_header ?? []).find(
    (b) => b.type === "column",
  );
  const savedInners = (columnLayout?.blocks as JsonRecord[]) ?? [];
  expect(savedInners).toHaveLength(1);
  expect(savedInners[0]).toMatchObject({
    type: "field",
    field: "company_address_line1",
    width_pct: 45,
  });
});

test("beside drop into right column fits width to remaining space (screenshot scenario)", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesigner(page);
  const zone = page.getByTestId("designer-zone-document_footer");

  // LEFT TEXT (100%) starts as a top-level block, then moves into column 1.
  await page.getByTestId("add-block-document_footer").click();
  await page.getByRole("dialog").getByRole("button", { name: "+ Text" }).click();
  await page.getByLabel("Block text").fill("LEFT TEXT");
  await page.getByTestId("add-column-document_footer").click();
  await selectBlock(zone, "LEFT TEXT");
  await page
    .getByRole("button", { name: "Move LEFT TEXT into following column" })
    .click();

  // Two fields at top level: addr at 60%, warehouse at 100%.
  await page.getByTestId("add-block-document_footer").click();
  await page.getByRole("dialog").getByRole("button", { name: "+ Field" }).click();
  await page
    .getByLabel("Field", { exact: true })
    .selectOption("company_address_line1");
  await page.getByLabel("Block width percent").fill("60");
  await page.getByTestId("add-block-document_footer").click();
  await page.getByRole("dialog").getByRole("button", { name: "+ Field" }).click();
  await page
    .getByLabel("Field", { exact: true })
    .selectOption("warehouse_name");
  await page.getByLabel("Block width percent").fill("100");

  // Column 2 after both fields; move warehouse first, then addr on top of it.
  await page.getByTestId("add-column-document_footer").click();
  await selectBlock(zone, "warehouse_name");
  await page
    .getByRole("button", { name: "Move warehouse_name into following column" })
    .click();
  await selectBlock(zone, "company_address_line1");
  await page
    .getByRole("button", { name: "Move company_address_line1 into following column" })
    .click();
  const columns = zone.getByTestId("designer-column");
  await expect(columns).toHaveCount(2);
  await expect(
    columns.nth(1).getByTestId("designer-block").nth(0),
  ).toContainText("company_address_line1");

  // Left column 40%, right column 60%. (The column header summary is the
  // first .designer-block-main in DOM order; inner mains follow it.)
  await columns.nth(0).locator(".designer-block-main").first().click();
  await page.getByLabel("Block width percent").fill("40");
  await columns.nth(1).locator(".designer-block-main").first().click();
  await page.getByLabel("Block width percent").fill("60");

  // Drag LEFT TEXT onto the right edge of the FIELD in the right column.
  const textCard = columns
    .nth(0)
    .getByTestId("designer-block")
    .filter({ hasText: "LEFT TEXT" });
  const fieldCard = columns
    .nth(1)
    .getByTestId("designer-block")
    .filter({ hasText: "company_address_line1" });
  await fieldCard.scrollIntoViewIfNeeded();
  const fieldBox = await fieldCard.boundingBox();
  expect(fieldBox).not.toBeNull();
  if (!fieldBox) return;
  const rightEdgeX = fieldBox.x + fieldBox.width;
  const midY = fieldBox.y + fieldBox.height / 2;

  await dispatchDragStart(textCard.locator(".designer-grip"));
  await dispatchDragAt(fieldCard, "dragover", rightEdgeX - 2, midY);
  // Beside-after: vertical insertion line + emphasised snapped guide coincide.
  await expect(
    zone.locator(".insertion-line-vertical.is-after"),
  ).toHaveCount(1);
  await expect(zone.locator(".designer-guide-line.is-snapped")).toHaveCount(1);

  await dispatchDragAt(fieldCard, "drop", rightEdgeX - 2, midY);
  const rightInners = columns.nth(1).getByTestId("designer-block");
  await expect(rightInners).toHaveCount(3);
  await expect(rightInners.nth(0)).toContainText("company_address_line1");
  await expect(rightInners.nth(1)).toContainText("LEFT TEXT");
  await expect(rightInners.nth(2)).toContainText("warehouse_name");
  await expect(
    columns.nth(0).getByTestId("designer-block"),
  ).toHaveCount(0);

  // TEXT shares the FIELD's row in the canvas, at fitted width 40.
  const newTextBox = await rightInners.nth(1).boundingBox();
  const newFieldBox = await rightInners.nth(0).boundingBox();
  expect(newTextBox).not.toBeNull();
  expect(newFieldBox).not.toBeNull();
  if (newTextBox && newFieldBox) {
    expect(Math.abs(newTextBox.y - newFieldBox.y)).toBeLessThanOrEqual(2);
    expect(newTextBox.x).toBeGreaterThan(newFieldBox.x);
  }
  const fittedBasis = await rightInners.nth(1).evaluate(
    (el) => (el.parentElement as HTMLElement).style.flexBasis,
  );
  expect(fittedBasis).toContain("40%");

  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => state.patchBodies.length).toBeGreaterThan(0);
  const savedColumns = (layoutOf(lastPatch(state)).document_footer ?? []).filter(
    (b) => b.type === "column",
  );
  expect(savedColumns).toHaveLength(2);
  expect((savedColumns[0]?.blocks as JsonRecord[]) ?? []).toHaveLength(0);
  const rightBlocks = (savedColumns[1]?.blocks as JsonRecord[]) ?? [];
  expect(rightBlocks.map((b) => [b.type, b.field ?? b.text, b.width_pct])).toEqual([
    ["field", "company_address_line1", 60],
    ["text", "LEFT TEXT", 40],
    ["field", "warehouse_name", 100],
  ]);
});

test("beside-before: drop on the left edge of a 60% block inserts before it at width 40", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesigner(page);
  const preGrid = page.getByTestId("designer-zone-pre_grid");
  await selectBlock(preGrid, "warehouse_name");
  await page.getByLabel("Block width percent").fill("60");

  const supplier = blockCard(preGrid, "supplier_name");
  const warehouse = blockCard(preGrid, "warehouse_name");
  await warehouse.scrollIntoViewIfNeeded();
  const warehouseBox = await warehouse.boundingBox();
  expect(warehouseBox).not.toBeNull();
  if (!warehouseBox) return;
  const midY = warehouseBox.y + warehouseBox.height / 2;

  await dispatchDragStart(supplier.locator(".designer-grip"));
  await dispatchDragAt(warehouse, "dragover", warehouseBox.x + 3, midY);
  await expect(
    preGrid.locator(".insertion-line-vertical.is-before"),
  ).toHaveCount(1);
  await dispatchDragAt(warehouse, "drop", warehouseBox.x + 3, midY);

  const cards = preGrid.getByTestId("designer-block");
  await expect(cards.nth(0)).toContainText("supplier_name");
  await expect(cards.nth(1)).toContainText("warehouse_name");
  await expect(cards.nth(2)).toContainText("reference");
  const supplierBox = await cards.nth(0).boundingBox();
  const newWarehouseBox = await cards.nth(1).boundingBox();
  expect(supplierBox).not.toBeNull();
  expect(newWarehouseBox).not.toBeNull();
  if (supplierBox && newWarehouseBox) {
    expect(Math.abs(supplierBox.y - newWarehouseBox.y)).toBeLessThanOrEqual(2);
  }

  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => state.patchBodies.length).toBeGreaterThan(0);
  const blocks = layoutOf(lastPatch(state)).pre_grid ?? [];
  expect(blocks.map((b) => b.field)).toEqual([
    "supplier_name",
    "warehouse_name",
    "reference",
  ]);
  expect(blocks.map((b) => b.width_pct)).toEqual([40, 60, 100]);
});

test("beside drop onto an isolated (position=right) target un-isolates both blocks", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesigner(page);
  const postGrid = page.getByTestId("designer-zone-post_grid");

  // Totals (50%) isolated on the right; a 100% text block below it.
  await selectBlock(postGrid);
  await page.getByLabel("Block position").selectOption("right");
  await page.getByTestId("add-block-post_grid").click();
  await page.getByRole("dialog").getByRole("button", { name: "+ Text" }).click();
  await page.getByLabel("Block text").fill("BESIDE ME");

  const totals = postGrid.getByTestId("designer-block").nth(0);
  const text = blockCard(postGrid, "BESIDE ME");
  await totals.scrollIntoViewIfNeeded();
  const totalsBox = await totals.boundingBox();
  expect(totalsBox).not.toBeNull();
  if (!totalsBox) return;
  const midY = totalsBox.y + totalsBox.height / 2;

  await dispatchDragStart(text.locator(".designer-grip"));
  await dispatchDragAt(totals, "dragover", totalsBox.x + 3, midY);
  await expect(
    postGrid.locator(".insertion-line-vertical.is-before"),
  ).toHaveCount(1);
  await dispatchDragAt(totals, "drop", totalsBox.x + 3, midY);

  const cards = postGrid.getByTestId("designer-block");
  await expect(cards.nth(0)).toContainText("BESIDE ME");
  await expect(cards.nth(1)).toContainText("2 rows");
  const textBox = await cards.nth(0).boundingBox();
  const newTotalsBox = await cards.nth(1).boundingBox();
  expect(textBox).not.toBeNull();
  expect(newTotalsBox).not.toBeNull();
  if (textBox && newTotalsBox) {
    expect(Math.abs(textBox.y - newTotalsBox.y)).toBeLessThanOrEqual(2);
  }

  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => state.patchBodies.length).toBeGreaterThan(0);
  const blocks = layoutOf(lastPatch(state)).post_grid ?? [];
  const totalsBlock = blocks.find((b) => b.type === "totals");
  const textBlock = blocks.find((b) => b.type === "text");
  // Target un-isolated to left; dragged block fitted to the remaining 50.
  expect(totalsBlock).toMatchObject({ position: "left", width_pct: 50 });
  expect(textBlock).toMatchObject({
    text: "BESIDE ME",
    position: "left",
    width_pct: 50,
  });
});

// -- WYSIWYG canvas (slice 1) ------------------------------------------------

const MM_TO_PX = 96 / 25.4;

async function elementSize(
  locator: ReturnType<Page["getByTestId"]>,
): Promise<{ width: number; height: number; x: number; y: number }> {
  return locator.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return { width: rect.width, height: rect.height, x: rect.x, y: rect.y };
  });
}

test("canvas defaults to DOCUMENT view at true A4 size (zoom 100)", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesignerDocument(page);

  await expect(page.getByTestId("designer-view-document")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByTestId("designer-view-structure")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(page.getByTestId("designer-zone-grid")).toHaveCount(0);
  await expect(page.getByTestId("designer-zoom").locator("select")).toHaveValue(
    "100",
  );
  await expect(page.getByTestId("designer-sample-badge")).toHaveText(
    "Sample data",
  );

  const pageSize = await elementSize(page.getByTestId("designer-page"));
  expect(Math.abs(pageSize.width - 210 * MM_TO_PX)).toBeLessThanOrEqual(1);
  expect(Math.abs(pageSize.height - 297 * MM_TO_PX)).toBeLessThanOrEqual(1);

  const canvas = page.getByTestId("designer-canvas");
  await expect(canvas.getByTestId("document-renderer")).toContainText(
    "Purchase Order",
  );
  await expect(canvas.getByTestId("document-renderer")).toContainText(
    "PO-20261211-042",
  );

  // The draft resolve was called with the current page setup as the override.
  await expect.poll(() => state.resolveRequests.length).toBeGreaterThan(0);
  expect(state.resolveRequests[0]).toMatchObject({
    templateId: T_PO_DEFAULT,
    body: { page: { width_mm: "210", height_mm: "297", margin_mm: "10" } },
  });

  // STRUCTURE toggle still reaches the existing block-card zones.
  await page.getByTestId("designer-view-structure").click();
  await expect(page.getByTestId("designer-zone-grid")).toBeVisible();
  await page.getByTestId("designer-view-document").click();
  await expect(page.getByTestId("designer-canvas")).toBeVisible();
});

test("canvas renders a putaway label at true label size (50 x 30 mm)", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesignerDocument(page, T_PUTAWAY_DEFAULT);

  const pageSize = await elementSize(page.getByTestId("designer-page"));
  expect(Math.abs(pageSize.width - 50 * MM_TO_PX)).toBeLessThanOrEqual(1);
  expect(Math.abs(pageSize.height - 30 * MM_TO_PX)).toBeLessThanOrEqual(1);
  await expect.poll(() =>
    state.resolveRequests.some((r) => r.templateId === T_PUTAWAY_DEFAULT),
  ).toBe(true);
  const canvas = page.getByTestId("designer-canvas");
  await expect(canvas.getByTestId("document-renderer")).toContainText(
    "Main Warehouse",
  );
});

test("canvas zoom presets rescale the page proportionally", async ({ page }) => {
  await setup(page);
  await gotoDesignerDocument(page);

  const pageEl = page.getByTestId("designer-page");
  const zoomSelect = page.getByTestId("designer-zoom").locator("select");
  const at100 = await elementSize(pageEl);

  await zoomSelect.selectOption("150");
  await expect
    .poll(async () => (await elementSize(pageEl)).width)
    .toBeCloseTo(at100.width * 1.5, 0);
  const at150 = await elementSize(pageEl);
  expect(Math.abs(at150.width - at100.width * 1.5)).toBeLessThanOrEqual(1);
  expect(Math.abs(at150.height - at100.height * 1.5)).toBeLessThanOrEqual(1);

  await zoomSelect.selectOption("fit");
  await expect
    .poll(async () => (await elementSize(pageEl)).width)
    .toBeLessThan(at100.width);
  const fitted = await elementSize(pageEl);
  expect(fitted.width).toBeLessThanOrEqual(at100.width + 1);
  expect(fitted.height).toBeLessThanOrEqual(at100.height + 1);
});

test("canvas rulers show millimetres and the margin guide matches the margin", async ({
  page,
}) => {
  await setup(page);
  await gotoDesignerDocument(page);

  await expect(page.getByTestId("designer-ruler-corner")).toHaveText("mm");
  const rulerH = page.getByTestId("designer-ruler-h");
  const rulerV = page.getByTestId("designer-ruler-v");
  await expect(rulerH).toBeVisible();
  await expect(rulerV).toBeVisible();
  await expect(rulerH).toContainText("10");
  await expect(rulerH).toContainText("100");
  await expect(rulerV).toContainText("10");

  const pageSize = await elementSize(page.getByTestId("designer-page"));
  const hSize = await elementSize(rulerH);
  const vSize = await elementSize(rulerV);
  expect(Math.abs(hSize.width - pageSize.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(vSize.height - pageSize.height)).toBeLessThanOrEqual(1);

  // At zoom 100, 1 mm ticks would be < 4 px apart, so minor ticks are dropped.
  await expect(rulerH.locator('[data-tick-kind="minor"]')).toHaveCount(0);

  const marginPx = 10 * MM_TO_PX;
  const guide = page.getByTestId("designer-margin-guide");
  const guideBox = await elementSize(guide);
  const pageBox = await elementSize(page.getByTestId("designer-page"));
  expect(Math.abs(guideBox.x - pageBox.x - marginPx)).toBeLessThanOrEqual(1);
  expect(Math.abs(guideBox.y - pageBox.y - marginPx)).toBeLessThanOrEqual(1);
  expect(
    Math.abs(guideBox.width - (pageSize.width - marginPx * 2)),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(guideBox.height - (pageSize.height - marginPx * 2)),
  ).toBeLessThanOrEqual(1);
});

test("draft edit triggers resolve-preview and the DOCUMENT view updates", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesigner(page);

  // Structure view still edits the draft: change the document_header text.
  const docHeader = page.getByTestId("designer-zone-document_header");
  await selectBlock(docHeader, "Purchase Order");
  await page.getByLabel("Block text").fill("DRAFT HEADING");

  await expect
    .poll(
      () =>
        state.resolveRequests.some((request) => {
          const layout = request.body.layout as JsonRecord | undefined;
          const sections =
            (layout?.sections as Record<string, JsonRecord[]> | undefined) ??
            {};
          return (sections.document_header ?? []).some(
            (block) => block.type === "text" && block.text === "DRAFT HEADING",
          );
        }),
      { timeout: 5000 },
    )
    .toBe(true);

  await page.getByTestId("designer-view-document").click();
  const canvas = page.getByTestId("designer-canvas");
  await expect(canvas).toBeVisible();
  await expect(canvas.getByTestId("document-renderer")).toContainText(
    "DRAFT HEADING",
  );
});

test("canvas text uses the embedded Liberation Sans font", async ({ page }) => {
  await setup(page);
  await gotoDesignerDocument(page);

  const family = await page
    .getByTestId("designer-canvas")
    .locator('[data-testid="document-renderer"] > div')
    .evaluate((el) => getComputedStyle(el).fontFamily);
  expect(family).toContain("Liberation Sans");

  const fieldFamily = await page
    .getByTestId("designer-canvas")
    .locator('[data-block-kind="field"]')
    .first()
    .evaluate((el) => getComputedStyle(el).fontFamily);
  expect(fieldFamily).toContain("Liberation Sans");
});

// -- WYSIWYG canvas (slice 2): selection + inspector wiring ------------------

test("canvas click selects a block and the BLOCK PROPERTIES inspector shows its controls", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesignerDocument(page);

  const canvas = page.getByTestId("designer-canvas");
  const supplier = canvas.locator('[data-block-path="pre_grid:0"]');
  await expect(supplier).toContainText("Example Supplier With A Long Name");

  await supplier.click();
  await expect(supplier).toHaveClass(/is-selected/);
  await expect(canvas.locator("[data-block-path].is-selected")).toHaveCount(1);

  const props = page.locator(".designer-props");
  await expect(props).toContainText("Field · Pre-grid 1");
  await expect(page.getByLabel("Field", { exact: true })).toHaveValue("supplier_name");
  await expect(page.getByLabel("Font family")).toHaveValue("sans");
  await expect(page.getByLabel("Size, pt")).toHaveValue("10");
  await expect(page.getByLabel("Align")).toHaveValue("left");
  await expect(page.getByRole("button", { name: "Bold" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator("#block-show-label")).toBeChecked();
  await expect(page.getByLabel("Field label")).toBeVisible();

  // Wire copy stays stripped of client-only draft ids.
  const request = state.resolveRequests[0];
  expect(request).toBeDefined();
  expect(JSON.stringify(request?.body)).not.toContain("_bid");
});

test("inspector edit on a canvas-selected block patches the draft and the canvas re-renders", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesignerDocument(page);

  const canvas = page.getByTestId("designer-canvas");
  const supplier = canvas.locator('[data-block-path="pre_grid:0"]');
  await expect(supplier).toContainText("Example Supplier With A Long Name");
  await supplier.click();

  await page.getByLabel("Size, pt").fill("14");
  await page.getByLabel("Align").selectOption("right");
  await page.getByRole("button", { name: "Bold" }).click();

  await expect
    .poll(() =>
      state.resolveRequests.some((request) => {
        const layout = request.body.layout as JsonRecord | undefined;
        const sections =
          (layout?.sections as Record<string, JsonRecord[]> | undefined) ?? {};
        const block = sections.pre_grid?.[0];
        return (
          block?.size_pt === 14 && block?.align === "right" && block?.bold === false
        );
      }),
    )
    .toBe(true);

  await expect
    .poll(async () =>
      supplier.evaluate((el) => {
        const content = el.firstElementChild as HTMLElement | null;
        if (!content) return "";
        const style = getComputedStyle(content);
        return `${style.fontWeight}|${style.textAlign}|${parseFloat(style.fontSize).toFixed(2)}`;
      }),
    )
    .toBe(`400|right|${(14 * (96 / 72)).toFixed(2)}`);
  await expect(supplier).toContainText("Supplier name");

  // Visibility control (show_label): the field-label toggle reaches the canvas.
  await page.locator("#block-show-label").uncheck();
  await expect
    .poll(() =>
      state.resolveRequests.some((request) => {
        const layout = request.body.layout as JsonRecord | undefined;
        const sections =
          (layout?.sections as Record<string, JsonRecord[]> | undefined) ?? {};
        return sections.pre_grid?.[0]?.show_label === false;
      }),
    )
    .toBe(true);
  await expect(supplier).not.toContainText("Supplier name");
  await expect(supplier).toContainText("Example Supplier With A Long Name");
  await expect(supplier).toHaveClass(/is-selected/);
});

test("selection sync: structure selection highlights the canvas and canvas selection highlights the card", async ({
  page,
}) => {
  await setup(page);
  await gotoDesigner(page);

  const preGrid = page.getByTestId("designer-zone-pre_grid");
  await selectBlock(preGrid, "supplier_name");
  const supplierCard = preGrid
    .getByTestId("designer-block")
    .filter({ hasText: "supplier_name" });
  await expect(supplierCard).toHaveClass(/is-selected/);

  await page.getByTestId("designer-view-document").click();
  const canvas = page.getByTestId("designer-canvas");
  const supplier = canvas.locator('[data-block-path="pre_grid:0"]');
  await expect(supplier).toBeVisible();
  await expect(supplier).toHaveClass(/is-selected/);
  await expect(canvas.locator("[data-block-path].is-selected")).toHaveCount(1);
  await expect(page.locator(".designer-props")).toContainText("Field · Pre-grid 1");

  const heading = canvas.locator('[data-block-path="document_header:0"]');
  await expect(heading).toContainText("Purchase Order");
  await heading.click();
  await expect(heading).toHaveClass(/is-selected/);
  await expect(supplier).not.toHaveClass(/is-selected/);

  await page.getByTestId("designer-view-structure").click();
  const docHeader = page.getByTestId("designer-zone-document_header");
  const headingCard = docHeader
    .getByTestId("designer-block")
    .filter({ hasText: "Purchase Order" });
  await expect(headingCard).toHaveClass(/is-selected/);
  await expect(page.locator(".designer-sheet .is-selected")).toHaveCount(1);
  await expect(page.locator(".designer-props")).toContainText(
    "Text · Document header 1",
  );
});

test("inner column block selects with columnBid and its edit leaves sibling blocks untouched", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesigner(page);
  await buildInnerAddressLine1InDocumentHeader(page);

  await page.getByTestId("designer-view-document").click();
  const canvas = page.getByTestId("designer-canvas");
  const innerCanvas = canvas.locator('[data-block-path="document_header:3:0"]');
  await expect(innerCanvas).toBeVisible();
  await expect(innerCanvas).toContainText("Company address line 1");

  await innerCanvas.click();
  await expect(innerCanvas).toHaveClass(/is-selected/);
  await expect(canvas.locator("[data-block-path].is-selected")).toHaveCount(1);
  await expect(page.locator(".designer-props")).toContainText(
    "Field · Document header 1",
  );
  await expect(
    page.getByRole("button", { name: /Move company_address_line1 out of column/ }),
  ).toBeVisible();
  await expect(page.getByText("Width % of column")).toBeVisible();

  await page.getByLabel("Size, pt").fill("14");
  await page.getByLabel("Align").selectOption("center");
  await expect
    .poll(() =>
      state.resolveRequests.some((request) => {
        const layout = request.body.layout as JsonRecord | undefined;
        const sections =
          (layout?.sections as Record<string, JsonRecord[]> | undefined) ?? {};
        const column = sections.document_header?.[3];
        const inner = (column?.blocks as JsonRecord[] | undefined)?.[0];
        const headerSibling = sections.page_header?.[2];
        const docHeading = sections.document_header?.[0];
        return (
          column?.type === "column" &&
          inner?.field === "company_address_line1" &&
          inner?.size_pt === 14 &&
          inner?.align === "center" &&
          headerSibling?.size_pt === 10 &&
          headerSibling?.align === "left" &&
          docHeading?.size_pt === 16 &&
          docHeading?.align === "left"
        );
      }),
    )
    .toBe(true);
});

test("background click clears selection and the inspector returns to its empty state", async ({
  page,
}) => {
  await setup(page);
  await gotoDesignerDocument(page);

  const canvas = page.getByTestId("designer-canvas");
  const supplier = canvas.locator('[data-block-path="pre_grid:0"]');
  await expect(supplier).toContainText("Example Supplier With A Long Name");

  await supplier.click();
  await expect(canvas.locator("[data-block-path].is-selected")).toHaveCount(1);
  await expect(page.locator(".designer-props")).toContainText("Field · Pre-grid 1");

  // Sheet background in the left margin beside the block (not a block
  // wrapper). Same vertical band as the visible block so the sticky bar
  // cannot cover the click point on narrow viewports.
  const pageEl = page.getByTestId("designer-page");
  const viewportEl = canvas.locator(".designer-canvas-viewport");
  const supplierBox = await supplier.boundingBox();
  const pageBox = await pageEl.boundingBox();
  const viewportBox = await viewportEl.boundingBox();
  expect(supplierBox).not.toBeNull();
  expect(pageBox).not.toBeNull();
  expect(viewportBox).not.toBeNull();
  await pageEl.click({
    position: {
      x: 8,
      y: (supplierBox?.y ?? 0) - (pageBox?.y ?? 0) + (supplierBox?.height ?? 0) / 2,
    },
  });
  await expect(canvas.locator("[data-block-path].is-selected")).toHaveCount(0);
  await expect(page.getByText("No block selected")).toBeVisible();

  // Viewport padding outside the page sheet also clears (dispatch directly on
  // the viewport so internal scroll position cannot put a block under the
  // point on narrow viewports).
  await supplier.click();
  await expect(canvas.locator("[data-block-path].is-selected")).toHaveCount(1);
  await viewportEl.dispatchEvent("click");
  await expect(canvas.locator("[data-block-path].is-selected")).toHaveCount(0);
  await expect(page.getByText("No block selected")).toBeVisible();
});

test("PREVIEW tab and print page emit no data-block-path interaction layer", async ({
  page,
}) => {
  await setup(page);
  await gotoDesignerDocument(page);

  const canvas = page.getByTestId("designer-canvas");
  await expect(canvas.locator("[data-block-path]").first()).toBeVisible();

  await openPreviewTab(page);
  const previewRenderer = page
    .getByTestId("designer-preview-pane")
    .getByTestId("document-renderer");
  await expect(previewRenderer).toContainText("PO-20261211-042");
  await expect(previewRenderer.locator("[data-block-kind]").first()).toBeVisible();
  await expect(previewRenderer.locator("[data-block-path]")).toHaveCount(0);

  await page.goto(
    `/purchasing/purchase-orders/${PO_ONE_ID}/print?template_id=${T_PO_DEFAULT}`,
  );
  const printRenderer = page.getByTestId("document-renderer");
  await expect(printRenderer).toContainText("PO-20261205-001", { timeout: 15000 });
  await expect(printRenderer.locator("[data-block-kind]").first()).toBeVisible();
  await expect(printRenderer.locator("[data-block-path]")).toHaveCount(0);
});

test("stale-snapshot guard: old-position click while resolve-preview is delayed never selects a wrong block", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesignerDocument(page);

  const canvas = page.getByTestId("designer-canvas");
  const oldSupplier = canvas.locator('[data-block-path="pre_grid:0"]');
  await expect(oldSupplier).toContainText("Example Supplier With A Long Name");
  await expect.poll(() => state.activeResolveRequests).toBe(0);
  const initialResolves = state.resolveRequests.length;

  state.holdResolveRequests = true;

  // Delete supplier_name in STRUCTURE; the DOCUMENT canvas keeps the old render.
  await page.getByTestId("designer-view-structure").click();
  const preGrid = page.getByTestId("designer-zone-pre_grid");
  await selectBlock(preGrid, "supplier_name");
  await page.getByRole("button", { name: "Remove block" }).click();
  await expect(preGrid.getByTestId("designer-block")).toHaveCount(2);

  await page.getByTestId("designer-view-document").click();
  await expect(canvas).toBeVisible();
  await expect
    .poll(() => state.resolveRequests.length, { timeout: 5000 })
    .toBeGreaterThan(initialResolves);
  await expect.poll(() => state.pendingResolveReleases.length).toBeGreaterThan(0);

  // Still the pre-edit render (resolve is held).
  await expect(canvas.locator('[data-block-path="pre_grid:0"]')).toContainText(
    "Example Supplier With A Long Name",
  );

  // Old position 0 held the deleted block: its snapshot bid is gone from the
  // live draft, so the click is ignored (never selects the block that slid in).
  await canvas.locator('[data-block-path="pre_grid:0"]').click();
  await expect(canvas.locator("[data-block-path].is-selected")).toHaveCount(0);
  await expect(page.getByText("No block selected")).toBeVisible();

  // Old position 1 held warehouse_name, now at live index 0: bid mapping
  // selects warehouse_name and highlights where it is still rendered.
  await canvas.locator('[data-block-path="pre_grid:1"]').click();
  await expect(page.getByLabel("Field", { exact: true })).toHaveValue(
    "warehouse_name",
  );
  await expect(canvas.locator("[data-block-path].is-selected")).toHaveCount(1);
  await expect(canvas.locator('[data-block-path="pre_grid:1"]')).toHaveClass(
    /is-selected/,
  );

  state.holdResolveRequests = false;
  for (const release of state.pendingResolveReleases.splice(0)) {
    release();
  }
  await expect.poll(() => state.activeResolveRequests).toBe(0);
  await expect(canvas.locator('[data-block-path="pre_grid:0"]')).toContainText(
    "Main Warehouse",
  );
  await expect(canvas.locator('[data-block-path="pre_grid:0"]')).toHaveClass(
    /is-selected/,
  );
});

test("second draft edit during a held resolve still reaches the canvas", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesignerDocument(page);

  const canvas = page.getByTestId("designer-canvas");
  await expect(
    canvas.locator('[data-block-path="document_header:0"]'),
  ).toContainText("Purchase Order");
  await expect.poll(() => state.activeResolveRequests).toBe(0);
  const initialResolves = state.resolveRequests.length;

  state.holdResolveRequests = true;

  // Edit 1: retitle the text block; its resolve goes out and is held.
  await page.getByTestId("designer-view-structure").click();
  const docHeader = page.getByTestId("designer-zone-document_header");
  await selectBlock(docHeader, "Purchase Order");
  await page.getByLabel("Block text").fill("Purchase Order ALPHA");
  await expect
    .poll(() => state.resolveRequests.length, { timeout: 5000 })
    .toBe(initialResolves + 1);
  await expect.poll(() => state.pendingResolveReleases.length).toBe(1);

  // Edit 2 lands while edit 1 is still in flight: queued behind it (the
  // stable-key fetchQuery would otherwise reuse edit 1's promise and drop
  // this input's queryFn/snapshot entirely).
  await page.getByLabel("Block text").fill("Purchase Order BRAVO");
  await page.waitForTimeout(600); // past the 300 ms debounce
  expect(state.resolveRequests.length).toBe(initialResolves + 1);

  // Release: edit 1 resolves, edit 2 must then fetch with its own layout.
  state.holdResolveRequests = false;
  for (const release of state.pendingResolveReleases.splice(0)) {
    release();
  }
  await expect
    .poll(() => state.resolveRequests.length, { timeout: 15000 })
    .toBe(initialResolves + 2);
  await page.getByTestId("designer-view-document").click();
  await expect(
    canvas.locator('[data-block-path="document_header:0"]'),
  ).toContainText("Purchase Order BRAVO", { timeout: 15000 });
  const lastRequest = state.resolveRequests[state.resolveRequests.length - 1];
  expect(JSON.stringify(lastRequest.body.layout)).toContain(
    "Purchase Order BRAVO",
  );
  await expect.poll(() => state.activeResolveRequests).toBe(0);

  // The snapshot pairing survived the double-edit: canvas clicks still select.
  await canvas.locator('[data-block-path="document_header:0"]').click();
  await expect(canvas.locator("[data-block-path].is-selected")).toHaveCount(1);
});

// -- WYSIWYG canvas (slice 3): drag / resize / nudge / undo / duplicate ----

async function fitCanvas(page: Page) {
  await page.getByTestId("designer-zoom").locator("select").selectOption("fit");
  await expect
    .poll(async () => (await elementSize(page.getByTestId("designer-page"))).width)
    .toBeLessThan(210 * MM_TO_PX - 1);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  // Mouse gestures need the blocks on screen and clear of the sticky bar, and the
  // document can start below the fold: put the first block near the bottom.
  await page
    .getByTestId("designer-canvas")
    .locator('[data-block-path="pre_grid:0"]')
    .evaluate((node) =>
      window.scrollBy(0, node.getBoundingClientRect().top - (window.innerHeight - 150)),
    );
}

async function boxOf(locator: ReturnType<Page["locator"]>) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("element has no bounding box");
  return box;
}

function lastResolveSections(state: MockState): Record<string, JsonRecord[]> {
  const request = state.resolveRequests[state.resolveRequests.length - 1];
  if (!request) throw new Error("no resolve-preview request captured");
  const layout = request.body.layout as JsonRecord | undefined;
  return (layout?.sections as Record<string, JsonRecord[]> | undefined) ?? {};
}

async function waitForResolve(
  state: MockState,
  previousCount: number,
  predicate: (sections: Record<string, JsonRecord[]>) => boolean,
) {
  await expect
    .poll(
      () =>
        state.resolveRequests.length > previousCount &&
        predicate(lastResolveSections(state)),
      { timeout: 10000 },
    )
    .toBe(true);
}

function fieldOrder(
  sections: Record<string, JsonRecord[]>,
  section: string,
): string[] {
  return (sections[section] ?? []).map((block) =>
    String(block.field ?? block.type ?? ""),
  );
}

async function mouseDrag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  // Cross the 4 px drag threshold horizontally inside the source block.
  await page.mouse.move(from.x + 6, from.y, { steps: 2 });
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}

const PRE_GRID_INITIAL = "supplier_name,warehouse_name,reference";
const PRE_GRID_REORDERED = "warehouse_name,supplier_name,reference";

test("drag a canvas block after its sibling reorders the draft, resolves and re-renders", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesignerDocument(page);
  await fitCanvas(page);

  const canvas = page.getByTestId("designer-canvas");
  const supplier = canvas.locator('[data-block-path="pre_grid:0"]');
  const warehouse = canvas.locator('[data-block-path="pre_grid:1"]');
  await expect(supplier).toContainText("Example Supplier With A Long Name");
  await expect(warehouse).toContainText("Main Warehouse");

  const beforeCount = state.resolveRequests.length;
  const sourceBox = await boxOf(supplier);
  const targetBox = await boxOf(warehouse);
  await mouseDrag(
    page,
    {
      x: sourceBox.x + sourceBox.width / 2,
      y: sourceBox.y + sourceBox.height / 2,
    },
    {
      x: targetBox.x + targetBox.width * 0.8,
      y: targetBox.y + targetBox.height / 2,
    },
  );

  await waitForResolve(
    state,
    beforeCount,
    (sections) =>
      fieldOrder(sections, "pre_grid").join(",") === PRE_GRID_REORDERED,
  );
  await expect(canvas.locator('[data-block-path="pre_grid:0"]')).toContainText(
    "Main Warehouse",
  );
  await expect(canvas.locator('[data-block-path="pre_grid:1"]')).toContainText(
    "Example Supplier With A Long Name",
  );
  await expect(canvas.locator('[data-block-path="pre_grid:1"]')).toHaveClass(
    /is-selected/,
  );
});

test("resize via the right-edge handle snaps width_pct to the 1 mm grid and saves it", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesignerDocument(page);
  await fitCanvas(page);

  const canvas = page.getByTestId("designer-canvas");
  const supplier = canvas.locator('[data-block-path="pre_grid:0"]');
  await supplier.click();
  await expect(supplier).toHaveClass(/is-selected/);

  const handle = canvas.getByTestId("designer-resize-handle");
  await expect(handle).toBeVisible();
  await expect(handle).toHaveAttribute("title", "Drag to resize");

  const beforeCount = state.resolveRequests.length;
  const handleBox = await boxOf(handle);
  const scalerBox = await boxOf(page.locator(".designer-canvas-page-scaler"));
  const pageBox = await boxOf(page.getByTestId("designer-page"));
  const zoom = pageBox.width / (210 * MM_TO_PX);

  // Right edge at 120.4 mm: the screen edge snaps to the whole-mm grid
  // (120 mm) and 110/190 mm quantises to width_pct 58.
  const from = {
    x: handleBox.x + handleBox.width / 2,
    y: handleBox.y + handleBox.height / 2,
  };
  const targetX = scalerBox.x + 120.4 * MM_TO_PX * zoom;
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x - 6, from.y, { steps: 2 });
  await page.mouse.move(targetX, from.y, { steps: 12 });
  await expect(
    canvas.getByTestId("designer-canvas-resize-preview"),
  ).toBeVisible();
  await page.mouse.up();

  await waitForResolve(
    state,
    beforeCount,
    (sections) => sections.pre_grid?.[0]?.width_pct === 58,
  );

  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => state.patchBodies.length).toBeGreaterThan(0);
  const saved = layoutOf(lastPatch(state)).pre_grid?.[0];
  expect(saved).toMatchObject({
    type: "field",
    field: "supplier_name",
    width_pct: 58,
  });
});

test("arrow-key nudge moves the selected canvas block one position and Shift does the same step", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesignerDocument(page);
  await fitCanvas(page);

  const canvas = page.getByTestId("designer-canvas");
  const supplier = canvas.locator('[data-block-path="pre_grid:0"]');
  await supplier.click();
  await expect(supplier).toHaveClass(/is-selected/);
  await expect(page.locator(".designer-props")).toContainText(
    "Field · Pre-grid 1",
  );

  let count = state.resolveRequests.length;
  await page.keyboard.press("ArrowRight");
  await waitForResolve(
    state,
    count,
    (sections) =>
      fieldOrder(sections, "pre_grid").join(",") === PRE_GRID_REORDERED,
  );
  await expect(canvas.locator('[data-block-path="pre_grid:1"]')).toContainText(
    "Example Supplier With A Long Name",
  );
  await expect(canvas.locator('[data-block-path="pre_grid:1"]')).toHaveClass(
    /is-selected/,
  );

  count = state.resolveRequests.length;
  await page.keyboard.press("Shift+ArrowRight");
  await waitForResolve(
    state,
    count,
    (sections) =>
      fieldOrder(sections, "pre_grid").join(",") ===
      "warehouse_name,reference,supplier_name",
  );
  await expect(canvas.locator('[data-block-path="pre_grid:2"]')).toContainText(
    "Example Supplier With A Long Name",
  );
  await expect(canvas.locator('[data-block-path="pre_grid:2"]')).toHaveClass(
    /is-selected/,
  );
  await expect(page.locator(".designer-props")).toContainText(
    "Field · Pre-grid 3",
  );
});

test("alignment guide appears while a dragged edge lines up with the page margin", async ({
  page,
}) => {
  await setup(page);
  await gotoDesignerDocument(page);
  await fitCanvas(page);

  const canvas = page.getByTestId("designer-canvas");
  const totals = canvas.locator('[data-block-path="post_grid:0"]');
  await expect(totals).toContainText("Grand total");

  // Slice 4's palette strip sits above the sheet, so on a short viewport the
  // totals block can fall below the fold — raw mouse coordinates must be
  // inside the viewport for the drag to land.
  await totals.scrollIntoViewIfNeeded();
  const totalsBox = await boxOf(totals);
  const scalerBox = await boxOf(page.locator(".designer-canvas-page-scaler"));
  const pageBox = await boxOf(page.getByTestId("designer-page"));
  const zoom = pageBox.width / (210 * MM_TO_PX);
  const start = {
    x: totalsBox.x + totalsBox.width / 2,
    y: totalsBox.y + totalsBox.height / 2,
  };
  // After activation, move the left edge to 10.7 mm: within 1 mm of the
  // 10 mm page margin, so the drag snaps and draws the guide.
  const targetX =
    scalerBox.x + 10.7 * MM_TO_PX * zoom + totalsBox.width / 2;

  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x, start.y + 6, { steps: 3 });
  await page.mouse.move(targetX, start.y + 6, { steps: 10 });

  const guides = page.getByTestId("designer-canvas-guide");
  await expect(guides.first()).toBeVisible();
  const snapped = page.locator('[data-testid="designer-canvas-guide"].is-snapped');
  await expect(snapped).toHaveCount(1);
  await expect(snapped).toHaveAttribute("data-snapped", "true");
  const guideLeft = await snapped.evaluate((el) =>
    parseFloat((el as HTMLElement).style.left),
  );
  expect(Math.abs(guideLeft - 10 * MM_TO_PX)).toBeLessThanOrEqual(1);
  await expect(page.getByTestId("designer-canvas-ghost")).toBeVisible();

  await page.mouse.up();
  await expect(guides).toHaveCount(0);
});

test("undo restores the pre-drag draft and redo reapplies it via toolbar buttons and keys", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesignerDocument(page);
  await fitCanvas(page);

  const canvas = page.getByTestId("designer-canvas");
  const undo = page.getByTestId("designer-undo");
  const redo = page.getByTestId("designer-redo");
  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();

  const sourceBox = await boxOf(canvas.locator('[data-block-path="pre_grid:0"]'));
  const targetBox = await boxOf(canvas.locator('[data-block-path="pre_grid:1"]'));
  let count = state.resolveRequests.length;
  await mouseDrag(
    page,
    {
      x: sourceBox.x + sourceBox.width / 2,
      y: sourceBox.y + sourceBox.height / 2,
    },
    {
      x: targetBox.x + targetBox.width * 0.8,
      y: targetBox.y + targetBox.height / 2,
    },
  );
  await waitForResolve(
    state,
    count,
    (sections) =>
      fieldOrder(sections, "pre_grid").join(",") === PRE_GRID_REORDERED,
  );
  await expect(undo).toBeEnabled();
  await expect(redo).toBeDisabled();

  count = state.resolveRequests.length;
  await undo.click();
  await waitForResolve(
    state,
    count,
    (sections) =>
      fieldOrder(sections, "pre_grid").join(",") === PRE_GRID_INITIAL,
  );
  await expect(canvas.locator('[data-block-path="pre_grid:0"]')).toContainText(
    "Example Supplier With A Long Name",
  );
  await expect(undo).toBeDisabled();
  await expect(redo).toBeEnabled();

  count = state.resolveRequests.length;
  await redo.click();
  await waitForResolve(
    state,
    count,
    (sections) =>
      fieldOrder(sections, "pre_grid").join(",") === PRE_GRID_REORDERED,
  );
  await expect(canvas.locator('[data-block-path="pre_grid:0"]')).toContainText(
    "Main Warehouse",
  );
  await expect(undo).toBeEnabled();
  await expect(redo).toBeDisabled();

  count = state.resolveRequests.length;
  await page.keyboard.press("Control+z");
  await waitForResolve(
    state,
    count,
    (sections) =>
      fieldOrder(sections, "pre_grid").join(",") === PRE_GRID_INITIAL,
  );
  await expect(canvas.locator('[data-block-path="pre_grid:0"]')).toContainText(
    "Example Supplier With A Long Name",
  );
  await expect(redo).toBeEnabled();

  count = state.resolveRequests.length;
  await page.keyboard.press("Control+Shift+z");
  await waitForResolve(
    state,
    count,
    (sections) =>
      fieldOrder(sections, "pre_grid").join(",") === PRE_GRID_REORDERED,
  );
  await expect(canvas.locator('[data-block-path="pre_grid:0"]')).toContainText(
    "Main Warehouse",
  );
  await expect(undo).toBeEnabled();
  await expect(redo).toBeDisabled();
});

test("duplicate inserts a fresh-bid copy after the original and selects it; the required grid table cannot be duplicated", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesignerDocument(page);
  await fitCanvas(page);

  const canvas = page.getByTestId("designer-canvas");
  const supplier = canvas.locator('[data-block-path="pre_grid:0"]');
  await supplier.click();
  await expect(page.locator(".designer-props")).toContainText(
    "Field · Pre-grid 1",
  );

  const beforeCount = state.resolveRequests.length;
  await page.getByTestId("designer-duplicate-block").click();
  await waitForResolve(
    state,
    beforeCount,
    (sections) =>
      fieldOrder(sections, "pre_grid").join(",") ===
      "supplier_name,supplier_name,warehouse_name,reference",
  );
  await expect(canvas.locator('[data-block-path^="pre_grid:"]')).toHaveCount(4);
  await expect(canvas.locator('[data-block-path="pre_grid:1"]')).toHaveClass(
    /is-selected/,
  );
  await expect(page.locator(".designer-props")).toContainText(
    "Field · Pre-grid 2",
  );

  // Fresh bid: editing the selected copy never touches the original.
  const editCount = state.resolveRequests.length;
  await page.getByLabel("Size, pt").fill("14");
  await waitForResolve(state, editCount, (sections) => {
    const blocks = sections.pre_grid ?? [];
    return blocks[0]?.size_pt === 10 && blocks[1]?.size_pt === 14;
  });

  // Required grid lines table: disabled button and ignored shortcut.
  await canvas.locator('[data-block-path="grid:0"]').click();
  await expect(page.locator(".designer-props")).toContainText(
    "Required grid table — removal and duplication disabled.",
  );
  await expect(page.getByTestId("designer-duplicate-block")).toBeDisabled();
  const guardCount = state.resolveRequests.length;
  await page.keyboard.press("Control+d");
  await page.waitForTimeout(500);
  expect(state.resolveRequests.length).toBe(guardCount);
  await expect(canvas.locator('[data-block-path^="grid:"]')).toHaveCount(1);
});

test("inspector edits share the undo history with canvas drags", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesignerDocument(page);
  await fitCanvas(page);

  const canvas = page.getByTestId("designer-canvas");
  const sourceBox = await boxOf(canvas.locator('[data-block-path="pre_grid:0"]'));
  const targetBox = await boxOf(canvas.locator('[data-block-path="pre_grid:1"]'));
  let count = state.resolveRequests.length;
  await mouseDrag(
    page,
    {
      x: sourceBox.x + sourceBox.width / 2,
      y: sourceBox.y + sourceBox.height / 2,
    },
    {
      x: targetBox.x + targetBox.width * 0.8,
      y: targetBox.y + targetBox.height / 2,
    },
  );
  await waitForResolve(
    state,
    count,
    (sections) =>
      fieldOrder(sections, "pre_grid").join(",") === PRE_GRID_REORDERED,
  );
  await expect(page.locator(".designer-props")).toContainText(
    "Field · Pre-grid 2",
  );

  const editCount = state.resolveRequests.length;
  await page.getByLabel("Size, pt").fill("14");
  await waitForResolve(state, editCount, (sections) => {
    const blocks = sections.pre_grid ?? [];
    return (
      fieldOrder(sections, "pre_grid").join(",") === PRE_GRID_REORDERED &&
      blocks[1]?.size_pt === 14
    );
  });
  await expect(page.getByLabel("Size, pt")).toHaveValue("14");

  // Undo once: the inspector edit reverts, the drag order stays.
  count = state.resolveRequests.length;
  await page.getByTestId("designer-undo").click();
  await waitForResolve(state, count, (sections) => {
    const blocks = sections.pre_grid ?? [];
    return (
      fieldOrder(sections, "pre_grid").join(",") === PRE_GRID_REORDERED &&
      blocks[1]?.size_pt === 10
    );
  });
  await expect(page.getByLabel("Size, pt")).toHaveValue("10");

  // Undo again: the drag itself reverts from the same history stack.
  count = state.resolveRequests.length;
  await page.getByTestId("designer-undo").click();
  await waitForResolve(
    state,
    count,
    (sections) =>
      fieldOrder(sections, "pre_grid").join(",") === PRE_GRID_INITIAL,
  );
  await expect(page.getByLabel("Size, pt")).toHaveValue("10");
  await expect(page.locator(".designer-props")).toContainText(
    "Field · Pre-grid 1",
  );

  count = state.resolveRequests.length;
  await page.getByTestId("designer-redo").click();
  await waitForResolve(
    state,
    count,
    (sections) =>
      fieldOrder(sections, "pre_grid").join(",") === PRE_GRID_REORDERED,
  );
  await expect(page.locator(".designer-props")).toContainText(
    "Field · Pre-grid 2",
  );
});

test("PREVIEW tab and print page emit no handles, guides or data-block-path", async ({
  page,
}) => {
  await setup(page);
  await gotoDesignerDocument(page);

  const canvas = page.getByTestId("designer-canvas");
  await canvas.locator('[data-block-path="pre_grid:0"]').click();
  await expect(canvas.getByTestId("designer-resize-handle")).toBeVisible();

  const overlaySelector = [
    '[data-testid="designer-resize-handle"]',
    '[data-testid="designer-canvas-guide"]',
    '[data-testid="designer-canvas-ghost"]',
    '[data-testid="designer-canvas-drop-indicator"]',
    '[data-testid="designer-canvas-resize-preview"]',
    '[data-testid="designer-canvas"]',
  ].join(", ");

  await openPreviewTab(page);
  const previewPane = page.getByTestId("designer-preview-pane");
  const previewRenderer = previewPane.getByTestId("document-renderer");
  await expect(previewRenderer).toContainText("PO-20261211-042");
  await expect(previewRenderer.locator("[data-block-kind]").first()).toBeVisible();
  await expect(previewRenderer.locator("[data-block-path]")).toHaveCount(0);
  await expect(previewPane.locator(overlaySelector)).toHaveCount(0);
  await expect(page.locator(overlaySelector)).toHaveCount(0);

  await page.goto(
    `/purchasing/purchase-orders/${PO_ONE_ID}/print?template_id=${T_PO_DEFAULT}`,
  );
  const printRenderer = page.getByTestId("document-renderer");
  await expect(printRenderer).toContainText("PO-20261205-001", {
    timeout: 15000,
  });
  await expect(printRenderer.locator("[data-block-kind]").first()).toBeVisible();
  await expect(printRenderer.locator("[data-block-path]")).toHaveCount(0);
  await expect(page.locator(overlaySelector)).toHaveCount(0);
});


// ---------------------------------------------------------------------------
// Slice 4: palette add-element, element colour, DOC-25 conditional visibility
// ---------------------------------------------------------------------------

test("palette adds a field element into the chosen section", async ({ page }) => {
  const state = await setup(page);
  await gotoDesignerDocument(page);
  const before = state.resolveRequests.length;

  await page.getByTestId("designer-palette-field").click();
  await expect(page.getByTestId("add-element-section")).toBeVisible();
  await page.getByTestId("add-element-section").selectOption("document_header");
  await page.getByTestId("add-element-confirm").click();

  await waitForResolve(state, before, (sections) =>
    (sections.document_header ?? []).some((block) => block.type === "field"),
  );
  // The canvas re-renders with the new block and the inspector edits it.
  await expect(page.locator('[data-block-kind="field"]').last()).toBeVisible();
  await expect(page.locator("#block-field")).toBeVisible();
});

test("palette IMAGE/QR/RULE insert blocks that render on the canvas", async ({ page }) => {
  const state = await setup(page);
  await gotoDesignerDocument(page, T_PUTAWAY_DEFAULT);

  // IMAGE targets the existing company-logo block.
  let before = state.resolveRequests.length;
  await page.getByTestId("designer-palette-logo").click();
  await page.getByTestId("add-element-section").selectOption("document_header");
  await page.getByTestId("add-element-confirm").click();
  await waitForResolve(state, before, (sections) =>
    (sections.document_header ?? []).some((block) => block.type === "logo"),
  );
  await expect(page.locator('[data-block-kind="logo"]').last()).toBeVisible();

  // QR renders from the resolved matrix (svg rects), not a second encoder.
  before = state.resolveRequests.length;
  await page.getByTestId("designer-palette-qr").click();
  await page.getByTestId("add-element-section").selectOption("document_header");
  await page.getByTestId("add-element-confirm").click();
  await waitForResolve(state, before, (sections) =>
    (sections.document_header ?? []).some((block) => block.type === "qr"),
  );
  await page.locator("#block-qr-field").selectOption("location_code");
  const qrSvg = page.locator('svg[aria-label^="QR "]');
  await expect(qrSvg).toBeVisible();
  expect(await qrSvg.locator("rect").count()).toBeGreaterThan(1);
  // qr has no font fields in the model (extra=forbid): the inspector must not
  // offer the font/colour panel, only the QR field select.
  await expect(page.locator("#block-qr-field")).toBeVisible();
  await expect(page.locator("#block-colour")).toHaveCount(0);
  await expect(page.getByTestId("designer-visibility")).toBeVisible();

  // RULE renders as a divider line.
  before = state.resolveRequests.length;
  await page.getByTestId("designer-palette-rule").click();
  await page.getByTestId("add-element-section").selectOption("document_header");
  await page.getByTestId("add-element-confirm").click();
  await waitForResolve(state, before, (sections) =>
    (sections.document_header ?? []).some((block) => block.type === "rule"),
  );
  const ruleBox = page.locator('[data-block-kind="rule"]').last();
  await expect(ruleBox).toBeVisible();
  const borderTop = await ruleBox
    .locator("div")
    .first()
    .evaluate((element) => getComputedStyle(element).borderTopStyle);
  expect(borderTop).toBe("solid");
  // rule likewise has no font fields: only its own colour input, no panel.
  await expect(page.locator("#block-rule-colour")).toBeVisible();
  await expect(page.locator("#block-colour")).toHaveCount(0);
  await expect(page.getByTestId("designer-visibility")).toBeVisible();
});

test("colour picker patches colour into resolve and the canvas recomputes it", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesignerDocument(page);

  const textBlock = page.locator('[data-block-kind="text"]').first();
  await textBlock.click();
  await expect(page.locator("#block-colour")).toBeVisible();

  const before = state.resolveRequests.length;
  await page.locator("#block-colour").fill("#ff0000");
  await waitForResolve(state, before, (sections) =>
    (sections.document_header ?? []).some(
      (block) => block.type === "text" && block.colour === "#ff0000",
    ),
  );
  await expect
    .poll(async () =>
      textBlock.locator("div").first().evaluate((element) => getComputedStyle(element).color),
    )
    .toBe("rgb(255, 0, 0)");
});

test("visibility rule pick-list hides the block, chip reselects, preview shows no chips", async ({
  page,
}) => {
  const state = await setup(page);
  await gotoDesignerDocument(page);

  await page.locator('[data-block-kind="text"]').first().click();
  await expect(page.getByTestId("designer-visibility")).toBeVisible();

  const before = state.resolveRequests.length;
  await page.locator("#block-visible-when-field").selectOption("document_number");
  await page.locator("#block-visible-when-op").selectOption("equals");
  await page.locator("#block-visible-when-value").fill("NOPE");
  await waitForResolve(state, before, (sections) =>
    (sections.document_header ?? []).some(
      (block) => block.type === "text" && (block.visible_when as JsonRecord | undefined)?.op === "equals",
    ),
  );

  // The failing rule takes the block out of the flow; a canvas-only chip
  // keeps it selectable without touching the printed layout.
  await expect(page.getByTestId("designer-hidden-chip").first()).toBeVisible();
  await page.getByTestId("designer-hidden-chip").first().click();
  await expect(page.locator("#block-text")).toBeVisible();

  // A passing rule brings the block back into the flow.
  await page.locator("#block-visible-when-value").fill("PO-20261211-042");
  await expect(page.getByTestId("designer-hidden-chip")).toHaveCount(0, { timeout: 10000 });
  await expect(page.locator('[data-block-kind="text"]').first()).toBeVisible();

  // Interaction layer absent outside the canvas: PREVIEW emits no chips.
  await openPreviewTab(page);
  await expect(page.getByTestId("designer-hidden-chip")).toHaveCount(0);
});

test("structure view still lists a block hidden on the canvas", async ({ page }) => {
  const state = await setup(page);
  await gotoDesignerDocument(page);

  await page.locator('[data-block-kind="text"]').first().click();
  const before = state.resolveRequests.length;
  await page.locator("#block-visible-when-field").selectOption("document_number");
  await page.locator("#block-visible-when-op").selectOption("equals");
  await page.locator("#block-visible-when-value").fill("NOPE");
  await waitForResolve(state, before, (sections) =>
    (sections.document_header ?? []).some(
      (block) => block.type === "text" && (block.visible_when as JsonRecord | undefined)?.op === "equals",
    ),
  );
  await expect(page.getByTestId("designer-hidden-chip").first()).toBeVisible();

  await page.getByTestId("designer-view-structure").click();
  const zone = page.getByTestId("designer-zone-document_header");
  await expect(
    zone.getByTestId("designer-block").filter({ hasText: "Purchase Order" }),
  ).toBeVisible();
});

