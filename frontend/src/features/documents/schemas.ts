import { z } from "zod";

import {
  FORMAT_LABELS,
  isLabelDocumentType,
  isOrderDocumentType,
  PAGE_SECTIONS,
  SECTION_ORDER,
  sectionName,
} from "./constants";
import { t } from "@/lib/labels";
import { codeLabel, plainCase } from "@/lib/wording";

/**
 * Types mirror `backend/app/domains/documents/schemas.py` exactly. Money-free
 * decimal quantities (page sizes, spacer heights) cross the API as strings;
 * the stored layout may carry numbers for spacer heights after a JSON
 * round-trip, so those fields accept `string | number` on read.
 */

export type FontFamily = "sans" | "serif" | "mono";
export type Align = "left" | "center" | "right";
/**
 * Row position of a block within its section row. Distinct from `Align`,
 * which aligns content inside the block. A non-left block is isolated in
 * its own row by both renderers.
 */
export type Position = "left" | "center" | "right";
export type DocumentType =
  | "purchase_order"
  | "sales_order_acknowledgement"
  | "sales_invoice"
  | "putaway_label"
  | "package_label";

export type LayoutSection =
  | "page_header"
  | "document_header"
  | "pre_grid"
  | "grid"
  | "post_grid"
  | "document_footer"
  | "page_footer";

export type BlockType =
  | "logo"
  | "text"
  | "field"
  | "table"
  | "totals"
  | "barcode"
  | "qr"
  | "rule"
  | "spacer"
  | "page_break"
  | "column";

export type TableSource = "lines" | "charges" | "vat_summary";

export interface FontFields {
  font_family: FontFamily;
  size_pt: number;
  bold: boolean;
  italic: boolean;
  align: Align;
  /** Element colour (#RRGGBB); absent/omitted means default black. */
  colour?: string;
}

/** DOC-25 declarative conditional-visibility rule (pick-list, no expressions). */
export interface VisibleWhen {
  field: string;
  op: "is_set" | "is_not_set" | "equals" | "not_equals";
  value?: string | null;
}

export interface LogoBlock {
  type: "logo";
  width_pct: number;
  align: Align;
  position: Position;
  visible_when?: VisibleWhen | null;
}

export interface TextBlock extends FontFields {
  type: "text";
  text: string;
  width_pct: number;
  position: Position;
  visible_when?: VisibleWhen | null;
}

export interface FieldBlock extends FontFields {
  type: "field";
  field: string;
  label: string | null;
  show_label: boolean;
  format: string | null;
  width_pct: number;
  position: Position;
  visible_when?: VisibleWhen | null;
}

export interface TableColumn extends FontFields {
  field: string;
  label: string | null;
  format: string | null;
  width_pct: number;
}

export interface TableBlock {
  type: "table";
  source: TableSource;
  width_pct: number;
  position: Position;
  columns: TableColumn[];
  visible_when?: VisibleWhen | null;
}

export interface TotalsBlock extends FontFields {
  type: "totals";
  rows: string[];
  width_pct: number;
  position: Position;
  visible_when?: VisibleWhen | null;
}

export interface BarcodeBlock extends FontFields {
  type: "barcode";
  field: string;
  human_readable: boolean;
  width_pct: number;
  position: Position;
  visible_when?: VisibleWhen | null;
}

export interface SpacerBlock {
  type: "spacer";
  height_mm: string | number;
  width_pct: number;
  visible_when?: VisibleWhen | null;
}

export interface QrBlock {
  type: "qr";
  field: string;
  width_pct: number;
  position: Position;
  visible_when?: VisibleWhen | null;
}

export interface RuleBlock {
  type: "rule";
  width_pct: number;
  position: Position;
  colour?: string;
  visible_when?: VisibleWhen | null;
}

export interface PageBreakBlock {
  type: "page_break";
}

/** Blocks allowed inside a column: no nested column and no page break. */
export type InnerBlock =
  | LogoBlock
  | TextBlock
  | FieldBlock
  | TableBlock
  | TotalsBlock
  | BarcodeBlock
  | QrBlock
  | RuleBlock
  | SpacerBlock;

export interface ColumnBlock {
  type: "column";
  width_pct: number;
  position: Position;
  blocks: InnerBlock[];
  visible_when?: VisibleWhen | null;
}

export type Block = InnerBlock | PageBreakBlock | ColumnBlock;

/** A draft block carries a client-only stable id, stripped before save. */
export type DraftBlock = Block & { _bid?: string };

/** A draft inner block (inside a column) with its client-only stable id. */
export type DraftInnerBlock = InnerBlock & { _bid?: string };

export interface LayoutSections {
  page_header: Block[];
  document_header: Block[];
  pre_grid: Block[];
  grid: Block[];
  post_grid: Block[];
  document_footer: Block[];
  page_footer: Block[];
}

export interface TemplateLayout {
  sections: LayoutSections;
}

export interface TemplateOut {
  id: string;
  document_type: DocumentType;
  name: string;
  supplier_id: string | null;
  customer_id: string | null;
  is_active: boolean;
  is_default: boolean;
  page_width_mm: string | number;
  page_height_mm: string | number;
  margin_mm: string | number;
  layout: TemplateLayout;
  version: number;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

export interface TemplateCreateInput {
  document_type: DocumentType;
  name: string;
  supplier_id?: string | null;
  customer_id?: string | null;
  page_width_mm: string;
  page_height_mm: string;
  margin_mm: string;
  layout: TemplateLayout;
  is_default?: boolean;
  is_active?: boolean;
}

export interface TemplateUpdateInput {
  name?: string;
  page_width_mm?: string;
  page_height_mm?: string;
  margin_mm?: string;
  layout?: TemplateLayout;
}

export interface LogoMetaOut {
  id: string;
  sha256: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  uploaded_at: string;
}

export interface CompanyProfileOut {
  id: number;
  company_name: string;
  address_line1: string;
  address_line2: string;
  city: string;
  county: string;
  postcode: string;
  country_code: string;
  company_registration_number: string;
  registered_in: string;
  registered_office: string;
  vat_registration_number: string;
  phone: string;
  email: string;
  accounts_payable_email: string;
  purchase_terms_location: string;
  invoice_terms: string;
  payment_note: string;
  invoice_bank_account_id: string | null;
  logo_id: string | null;
  has_logo: boolean;
  logo: LogoMetaOut | null;
  version: number;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

export interface CompanyProfileUpdateInput {
  company_name?: string;
  address_line1?: string;
  address_line2?: string;
  city?: string;
  county?: string;
  postcode?: string;
  country_code?: string;
  company_registration_number?: string;
  registered_in?: string;
  registered_office?: string;
  vat_registration_number?: string;
  phone?: string;
  email?: string;
  accounts_payable_email?: string;
  purchase_terms_location?: string;
  invoice_terms?: string;
  payment_note?: string;
  invoice_bank_account_id?: string | null;
}

// -- field catalogue ----------------------------------------------------------

export interface FieldCatalogueEntry {
  key: string;
  label: string;
  kind: string;
  group: string;
  scope: string;
  barcode_capable: boolean;
  formats: string[];
  default_format: string;
}

export interface TotalsEntry {
  key: string;
  label: string;
}

export interface DocumentTypeCatalogue {
  document_type: DocumentType;
  fields: FieldCatalogueEntry[];
  totals: TotalsEntry[];
  allowed_table_sources: string[];
  sections: string[];
}

export interface FieldCatalogueOut {
  document_types: DocumentTypeCatalogue[];
}

// -- resolved render data -----------------------------------------------------

export interface ResolvedFontBlock extends FontFields {
  width_pct: number;
}

export interface ResolvedLogoBlock {
  kind: "logo";
  /** DOC-25: present (false) only when the block's rule failed. */
  visible?: boolean;
  width_pct: number;
  align: Align;
  position: Position;
  has_logo: boolean;
  logo_sha256: string | null;
}

export interface ResolvedTextBlock extends ResolvedFontBlock {
  kind: "text";
  visible?: boolean;
  text: string;
  position: Position;
}

export interface ResolvedFieldBlock extends ResolvedFontBlock {
  kind: "field";
  visible?: boolean;
  field: string;
  label: string | null;
  value: string;
  format: string | null;
  position: Position;
}

export interface ResolvedTableColumn extends ResolvedFontBlock {
  field: string;
  label: string;
  format: string | null;
}

export interface ResolvedTableBlock {
  kind: "table";
  visible?: boolean;
  source: TableSource;
  width_pct: number;
  position: Position;
  columns: ResolvedTableColumn[];
  rows: string[][];
}

export interface ResolvedTotalsRow {
  key: string;
  label: string;
  value: string;
}

export interface ResolvedTotalsBlock extends ResolvedFontBlock {
  kind: "totals";
  visible?: boolean;
  position: Position;
  rows: ResolvedTotalsRow[];
}

export interface ResolvedBarcodeBlock extends ResolvedFontBlock {
  kind: "barcode";
  visible?: boolean;
  field: string;
  value: string;
  human_readable: boolean;
  position: Position;
}

export interface ResolvedSpacerBlock {
  kind: "spacer";
  visible?: boolean;
  height_mm: string | number;
  width_pct: number;
}

export interface ResolvedPageBreakBlock {
  kind: "page_break";
}

export type ResolvedInnerBlock =
  | ResolvedLogoBlock
  | ResolvedTextBlock
  | ResolvedFieldBlock
  | ResolvedTableBlock
  | ResolvedTotalsBlock
  | ResolvedBarcodeBlock
  | ResolvedQrBlock
  | ResolvedRuleBlock
  | ResolvedSpacerBlock;

export interface ResolvedColumnBlock {
  kind: "column";
  width_pct: number;
  position: Position;
  blocks: ResolvedInnerBlock[];
  visible?: boolean;
}

/** QR modules come pre-encoded from resolve() — both renderers draw the same matrix. */
export interface ResolvedQrBlock {
  kind: "qr";
  field: string;
  value: string;
  matrix: string[];
  position: Position;
  width_pct: number;
  visible?: boolean;
}

export interface ResolvedRuleBlock {
  kind: "rule";
  width_pct: number;
  position: Position;
  colour?: string;
  visible?: boolean;
}

export type ResolvedBlock = ResolvedInnerBlock | ResolvedPageBreakBlock | ResolvedColumnBlock;

export interface ResolvedDocument {
  document_type: DocumentType;
  template_id: string;
  template_version: number;
  template_name: string;
  page: { width_mm: string; height_mm: string; margin_mm: string };
  sample: boolean;
  company: { has_logo: boolean; logo_sha256: string | null };
  sections: Record<LayoutSection, ResolvedBlock[]>;
}

// -- zod structural validation --------------------------------------------------

const fontFamilySchema = z.enum(["sans", "serif", "mono"]);
const alignSchema = z.enum(["left", "center", "right"]);
const positionSchema = z.enum(["left", "center", "right"]);
const widthSchema = z.number().int().min(5).max(100);
const colourSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const visibleWhenSchema = z.object({
  field: z.string().min(1).max(100),
  op: z.enum(["is_set", "is_not_set", "equals", "not_equals"]),
  value: z.string().max(200).nullish(),
});
const fontFieldsSchema = {
  font_family: fontFamilySchema,
  size_pt: z.number().int().min(6).max(36),
  bold: z.boolean(),
  italic: z.boolean(),
  align: alignSchema,
  width_pct: widthSchema,
  colour: colourSchema.optional(),
};
const visibleWhenField = { visible_when: visibleWhenSchema.nullish() };

export const tableColumnSchema = z.object({
  field: z.string().min(1).max(100),
  label: z.string().max(100).nullable(),
  format: z.string().max(30).nullable(),
  ...fontFieldsSchema,
});

const logoBlockSchema = z.object({
  type: z.literal("logo"),
  width_pct: widthSchema,
  align: alignSchema,
  position: positionSchema,
  ...visibleWhenField,
});
const textBlockSchema = z.object({
  type: z.literal("text"),
  text: z.string().max(2000),
  position: positionSchema,
  ...fontFieldsSchema,
  ...visibleWhenField,
});
const fieldBlockSchema = z.object({
  type: z.literal("field"),
  field: z.string().min(1).max(100),
  label: z.string().max(100).nullable(),
  show_label: z.boolean(),
  format: z.string().max(30).nullable(),
  position: positionSchema,
  ...fontFieldsSchema,
  ...visibleWhenField,
});
// Strict: no position (or any other extra key) on spacer/page_break,
// mirroring the backend extra=forbid schemas.
const tableBlockSchema = z.object({
  type: z.literal("table"),
  source: z.enum(["lines", "charges", "vat_summary"]),
  width_pct: widthSchema,
  position: positionSchema,
  columns: z.array(tableColumnSchema).min(1).max(30),
  ...visibleWhenField,
});
const totalsBlockSchema = z.object({
  type: z.literal("totals"),
  rows: z.array(z.string()).min(1).max(30),
  position: positionSchema,
  ...fontFieldsSchema,
  ...visibleWhenField,
});
const barcodeBlockSchema = z.object({
  type: z.literal("barcode"),
  field: z.string().min(1).max(100),
  human_readable: z.boolean(),
  position: positionSchema,
  ...fontFieldsSchema,
  ...visibleWhenField,
});
const qrBlockSchema = z.object({
  type: z.literal("qr"),
  field: z.string().min(1).max(100),
  width_pct: widthSchema,
  position: positionSchema,
  ...visibleWhenField,
});
const ruleBlockSchema = z.object({
  type: z.literal("rule"),
  width_pct: widthSchema,
  position: positionSchema,
  colour: colourSchema.optional(),
  ...visibleWhenField,
});
const spacerBlockSchema = z.strictObject({
  type: z.literal("spacer"),
  height_mm: z.union([z.string(), z.number()]),
  width_pct: widthSchema,
  ...visibleWhenField,
});
const pageBreakBlockSchema = z.strictObject({ type: z.literal("page_break") });

/** Inner blocks: no nested column and no page break inside a column. */
export const innerBlockSchema = z.discriminatedUnion("type", [
  logoBlockSchema,
  textBlockSchema,
  fieldBlockSchema,
  tableBlockSchema,
  totalsBlockSchema,
  barcodeBlockSchema,
  qrBlockSchema,
  ruleBlockSchema,
  spacerBlockSchema,
]);

const columnBlockSchema = z.object({
  type: z.literal("column"),
  width_pct: widthSchema,
  position: positionSchema,
  blocks: z.array(innerBlockSchema),
  ...visibleWhenField,
});

export const blockSchema = z.discriminatedUnion("type", [
  logoBlockSchema,
  textBlockSchema,
  fieldBlockSchema,
  tableBlockSchema,
  totalsBlockSchema,
  barcodeBlockSchema,
  qrBlockSchema,
  ruleBlockSchema,
  spacerBlockSchema,
  pageBreakBlockSchema,
  columnBlockSchema,
]);

export const layoutSectionsSchema = z.object({
  page_header: z.array(blockSchema),
  document_header: z.array(blockSchema),
  pre_grid: z.array(blockSchema),
  grid: z.array(blockSchema),
  post_grid: z.array(blockSchema),
  document_footer: z.array(blockSchema),
  page_footer: z.array(blockSchema),
});

export const templateLayoutSchema = z.object({
  sections: layoutSectionsSchema,
});

// -- semantic validation (mirrors backend fields.validate_layout) -------------

/** A stored value such as `page_break` as words inside a sentence. */
function words(value: string): string {
  return plainCase(value.replaceAll("_", " ").toUpperCase(), false);
}

export function validateLayout(
  layout: TemplateLayout,
  catalogue: DocumentTypeCatalogue | undefined,
  documentType: DocumentType,
): string[] {
  const errors: string[] = [];
  if (!catalogue) {
    return [t("documents.field-catalogue-is-not-loaded-yet", "Field catalogue is not loaded yet.")];
  }
  const byKeyScope = (scope: string, key: string) =>
    catalogue.fields.find((entry) => entry.scope === scope && entry.key === key);
  const headerCapable = (key: string) =>
    catalogue.fields.find(
      (entry) =>
        entry.key === key && (entry.scope === "header" || entry.scope === "page"),
    );
  const totalsKeys = new Set(catalogue.totals.map((entry) => entry.key));

  const checkFormat = (where: string, entry: FieldCatalogueEntry, format: string | null) => {
    if (format !== null && !entry.formats.includes(format)) {
      errors.push(
        t(
          "documents.where-format-format-labels-is-not-valid-for",
          "{where}: format {formatLabels} is not valid for {kind} field {key} (allowed: {allowed}).",
          { where, formatLabels: FORMAT_LABELS[format] ?? format, kind: entry.kind, key: entry.key, allowed: entry.formats.map((allowed) => FORMAT_LABELS[allowed] ?? allowed).join("; ") },
        ),
      );
    }
  };

  const checkBlock = (block: Block, where: string, section: LayoutSection, insideColumn: boolean) => {
    if (insideColumn && (block.type === "column" || block.type === "page_break")) {
      errors.push(t(
        "documents.where-type-blocks-are-not-allowed-inside",
        "{where}: {type} blocks are not allowed inside a column.",
        { where, type: words(block.type) },
      ));
      return;
    }
    if (
      PAGE_SECTIONS.includes(section) &&
      (block.type === "table" || block.type === "totals" || block.type === "page_break")
    ) {
      errors.push(t(
        "documents.where-type-blocks-are-not-allowed-in",
        "{where}: {type} blocks are not allowed in the {section}.",
        { where, type: words(block.type), section: sectionName(section).toLowerCase() },
      ));
    }
    if ("width_pct" in block && (block.width_pct < 5 || block.width_pct > 100)) {
      errors.push(t(
        "documents.where-width-must-be-between-5-and",
        "{where}: width must be between 5 and 100.",
        { where },
      ));
    }
    if ("visible_when" in block && block.visible_when) {
      const rule = block.visible_when;
      const entry = headerCapable(rule.field);
      if (!entry) {
        errors.push(t(
          "documents.where-visibility-field-field-is-unknown-or",
          "{where}: visibility field {field} is unknown or not a header or page field.",
          { where, field: rule.field },
        ));
      }
      if ((rule.op === "equals" || rule.op === "not_equals") && !rule.value) {
        errors.push(t(
          "documents.where-the-visibility-condition-op-needs-a",
          "{where}: the visibility condition {op} needs a value.",
          { where, op: words(rule.op) },
        ));
      }
    }
    if (block.type === "column") {
      block.blocks.forEach((inner, innerIndex) => {
        checkBlock(inner, t("documents.where-inner-block", "{where}, inner block {number}", { where, number: innerIndex + 1 }), section, true);
      });
      return;
    }
      if (block.type === "field") {
        const entry = headerCapable(block.field);
        if (!entry) {
          errors.push(t(
            "documents.where-unknown-field-field-for-this-document",
            "{where}: unknown field {field} for this document type.",
            { where, field: block.field },
          ));
        } else {
          checkFormat(t("documents.where-format", "{where}, format", { where }), entry, block.format);
        }
      } else if (block.type === "barcode" || block.type === "qr") {
        const entry = catalogue.fields.find((candidate) => candidate.key === block.field);
        const what = block.type === "barcode" ? t("documents.a-barcode", "a barcode") : t("documents.a-qr-code", "a QR code");
        if (!entry || entry.kind !== "text" || !entry.barcode_capable) {
          errors.push(t(
            "documents.where-field-field-cannot-be-used-as",
            "{where}: field {field} cannot be used as {what}.",
            { where, field: block.field, what },
          ));
        }
      } else if (block.type === "table") {
        if (!catalogue.allowed_table_sources.includes(block.source)) {
          errors.push(t(
            "documents.where-table-source-source-is-not-allowed",
            "{where}: table source {source} is not allowed for this document type.",
            { where, source: words(block.source) },
          ));
        }
        if (block.columns.length === 0) {
          errors.push(t(
            "documents.where-a-table-needs-at-least-one",
            "{where}: a table needs at least one column.",
            { where },
          ));
        }
        block.columns.forEach((column, columnIndex) => {
          const colWhere = t("documents.where-column", "{where}, column {number}", { where, number: columnIndex + 1 });
          const entry = byKeyScope(block.source, column.field);
          if (!entry) {
            errors.push(t(
              "documents.col-where-field-field-is-not-a-source",
              "{colWhere}: field {field} is not a {source} field.",
              { colWhere, field: column.field, source: words(block.source) },
            ));
          } else {
            checkFormat(colWhere, entry, column.format);
          }
        });
      } else if (block.type === "totals") {
        if (block.rows.length === 0) {
          errors.push(t(
            "documents.where-a-totals-block-needs-at-least",
            "{where}: a totals block needs at least one row.",
            { where },
          ));
        }
        for (const key of block.rows) {
          if (!totalsKeys.has(key)) {
            errors.push(t(
              "documents.where-unknown-totals-key-key",
              "{where}: unknown totals key {key}.",
              { where, key },
            ));
          }
        }
      }
  };

  for (const section of SECTION_ORDER) {
    const blocks = layout.sections[section] ?? [];
    blocks.forEach((block, index) => {
      checkBlock(block, t("documents.section-block", "{section} block {number}", { section: sectionName(section), number: index + 1 }), section, false);
    });
  }

  if (isLabelDocumentType(documentType)) {
    const sectionHasTableOrTotals = (section: LayoutSection) =>
      layout.sections[section].some(
        (b) =>
          b.type === "table" ||
          b.type === "totals" ||
          (b.type === "column" && b.blocks.some((inner) => inner.type === "table" || inner.type === "totals")),
      );
    for (const section of SECTION_ORDER) {
      if (sectionHasTableOrTotals(section)) {
        errors.push(t(
          "documents.section-labels-have-no-tables-or-totals",
          "{section}: labels have no tables or totals.",
          { section: sectionName(section) },
        ));
        break;
      }
    }
  }

  if (isOrderDocumentType(documentType)) {
    const gridTables = layout.sections.grid.filter((b) => b.type === "table");
    if (gridTables.length !== 1) {
      errors.push(t(
        "documents.grid-order-documents-must-contain-exactly-one",
        "Grid: order documents must contain exactly one table block, for the lines.",
      ));
    } else if (gridTables[0]?.type === "table" && gridTables[0].source !== "lines") {
      errors.push(t(
        "documents.grid-the-grid-table-must-use-source",
        "Grid: the grid table must use source lines.",
      ));
    }
  }

  return errors;
}

// -- defaults, seeds and normalisation ----------------------------------------

export const FONT_DEFAULTS: FontFields = {
  font_family: "sans",
  size_pt: 10,
  bold: false,
  italic: false,
  align: "left",
};

export function emptyLayout(): TemplateLayout {
  return {
    sections: {
      page_header: [],
      document_header: [],
      pre_grid: [],
      grid: [],
      post_grid: [],
      document_footer: [],
      page_footer: [],
    },
  };
}

export function decimalString(value: string | number | undefined): string {
  if (value === undefined) {
    return "0";
  }
  return String(value);
}

export function pageDefaultsFor(documentType: DocumentType): {
  widthMm: string;
  heightMm: string;
  marginMm: string;
} {
  switch (documentType) {
    case "putaway_label":
      return { widthMm: "50", heightMm: "30", marginMm: "5" };
    case "package_label":
      return { widthMm: "102", heightMm: "152", marginMm: "10" };
    default:
      return { widthMm: "210", heightMm: "297", marginMm: "10" };
  }
}

function col(field: string, width: number, extra: Partial<TableColumn> = {}): TableColumn {
  return {
    field,
    label: null,
    format: null,
    width_pct: width,
    ...FONT_DEFAULTS,
    ...extra,
  };
}

function fld(field: string, width = 100, extra: Partial<FieldBlock> = {}): FieldBlock {
  return {
    type: "field",
    field,
    label: null,
    show_label: true,
    format: null,
    width_pct: width,
    position: "left",
    ...FONT_DEFAULTS,
    ...extra,
  };
}

export function defaultLinesColumns(documentType: DocumentType): TableColumn[] {
  if (documentType === "sales_order_acknowledgement" || documentType === "sales_invoice") {
    return [
      col("product_sku", 12),
      col("product_description", 28),
      col("quantity", 10, { align: "right" }),
      col("uom_code", 8),
      col("unit_price", 12, { align: "right" }),
      col("net_amount", 12, { align: "right" }),
    ];
  }
  return [
    col("product_sku", 12),
    col("product_description", 28),
    col("quantity", 10, { align: "right" }),
    col("uom_code", 8),
    col("unit_cost", 12, { align: "right" }),
    col("net_amount", 12, { align: "right" }),
    col("expected_date", 10),
  ];
}

const ORDER_TYPES: readonly DocumentType[] = [
  "purchase_order",
  "sales_order_acknowledgement",
  "sales_invoice",
];

export function seedLayoutFor(documentType: DocumentType): TemplateLayout {
  const layout = emptyLayout();
  if (ORDER_TYPES.includes(documentType)) {
    layout.sections.document_header = [
      fld("document_number", 50, { show_label: false, bold: true, size_pt: 12 }),
      fld(documentType === "sales_invoice" ? "document_date" : "order_date", 50, {
        format: "uk_long",
      }),
    ];
    layout.sections.grid = [
      {
        type: "table",
        source: "lines",
        width_pct: 100,
        position: "left",
        columns: defaultLinesColumns(documentType),
      },
    ];
    layout.sections.post_grid = [
      {
        type: "totals",
        rows:
          documentType === "purchase_order"
            ? ["line_net_total", "line_vat_total", "grand_total"]
            : ["net_total", "vat_total", "grand_total"],
        width_pct: 50,
        position: "right",
        ...FONT_DEFAULTS,
        bold: true,
        align: "right",
      },
    ];
    return layout;
  }
  if (documentType === "putaway_label") {
    layout.sections.document_header = [
      fld("warehouse_name", 100, { show_label: false, bold: true, align: "center" }),
    ];
    layout.sections.document_footer = [
      {
        type: "barcode",
        field: "location_code",
        human_readable: true,
        width_pct: 100,
        position: "left",
        ...FONT_DEFAULTS,
        align: "center",
      },
      fld("location_code", 100, { show_label: false, bold: true, align: "center", size_pt: 12 }),
    ];
    return layout;
  }
  layout.sections.document_header = [
    fld("shipment_number", 50),
    fld("package_number", 50),
  ];
  layout.sections.pre_grid = [
    {
      type: "barcode",
      field: "tracking_number",
      human_readable: true,
      width_pct: 100,
      position: "left",
      ...FONT_DEFAULTS,
      align: "center",
    },
  ];
  return layout;
}

export function newColumnBlock(): ColumnBlock {
  return { type: "column", width_pct: 50, position: "left", blocks: [] };
}

export function defaultBlockFor(
  type: BlockType,
  catalogue: DocumentTypeCatalogue | undefined,
  documentType: DocumentType,
  section: LayoutSection,
): Block {
  const headerFields =
    catalogue?.fields.filter((f) => f.scope === "header" || f.scope === "page") ?? [];
  const pickField = (...preferred: string[]) => {
    for (const key of preferred) {
      if (headerFields.some((f) => f.key === key)) return key;
    }
    return headerFields[0]?.key ?? "document_number";
  };
  switch (type) {
    case "logo":
      return { type: "logo", width_pct: 25, align: "left", position: "left" };
    case "text":
      // Saved in the template, so not a label.
      return { type: "text", text: "Text", width_pct: 100, position: "left", ...FONT_DEFAULTS };
    case "field":
      return fld(pickField("document_number", "company_name", "reference"), 50);
    case "barcode": {
      const capable = catalogue?.fields.find((f) => f.barcode_capable);
      return {
        type: "barcode",
        field: capable?.key ?? pickField("location_code", "tracking_number"),
        human_readable: true,
        width_pct: 100,
        position: "left",
        ...FONT_DEFAULTS,
        align: "center",
      };
    }
    case "table": {
      const source: TableSource = section === "grid" ? "lines" : "charges";
      if (source === "lines") {
        return {
          type: "table",
          source,
          width_pct: 100,
          position: "left",
          columns: defaultLinesColumns(documentType),
        };
      }
      return {
        type: "table",
        source,
        width_pct: 100,
        position: "left",
        columns: [col("definition_name", 60), col("amount", 40, { align: "right" })],
      };
    }
    case "totals":
      return {
        type: "totals",
        rows: catalogue?.totals[0] ? [catalogue.totals[0].key] : ["grand_total"],
        width_pct: 50,
        position: "right",
        ...FONT_DEFAULTS,
        bold: true,
        align: "right",
      };
    case "qr": {
      const capable = catalogue?.fields.find((f) => f.barcode_capable);
      return {
        type: "qr",
        field: capable?.key ?? pickField("location_code", "tracking_number"),
        width_pct: 40,
        position: "left",
      };
    }
    case "rule":
      return { type: "rule", width_pct: 100, position: "left" };
    case "spacer":
      return { type: "spacer", height_mm: "5", width_pct: 100 };
    case "page_break":
      return { type: "page_break" };
    case "column":
      return newColumnBlock();
  }
}

/** Fill backend defaults on a block read from the API (defensive). */
export function normaliseBlock(raw: Block): Block {
  switch (raw.type) {
    case "logo":
      return {
        width_pct: raw.width_pct ?? 100,
        align: raw.align ?? "left",
        position: raw.position ?? "left",
        type: "logo",
        ...(raw.visible_when ? { visible_when: raw.visible_when } : {}),
      };
    case "text":
      return { ...FONT_DEFAULTS, ...raw, position: raw.position ?? "left", width_pct: raw.width_pct ?? 100 };
    case "field":
      return {
        ...FONT_DEFAULTS,
        ...raw,
        position: raw.position ?? "left",
        label: raw.label ?? null,
        show_label: raw.show_label ?? true,
        format: raw.format ?? null,
        width_pct: raw.width_pct ?? 100,
      };
    case "table":
      return {
        ...raw,
        position: raw.position ?? "left",
        width_pct: raw.width_pct ?? 100,
        columns: (raw.columns ?? []).map((column) => ({
          ...FONT_DEFAULTS,
          ...column,
          label: column.label ?? null,
          format: column.format ?? null,
          width_pct: column.width_pct ?? 20,
        })),
      };
    case "totals":
      return {
        ...FONT_DEFAULTS,
        ...raw,
        position: raw.position ?? "left",
        width_pct: raw.width_pct ?? 100,
        rows: raw.rows ?? [],
      };
    case "barcode":
      return {
        ...FONT_DEFAULTS,
        ...raw,
        position: raw.position ?? "left",
        human_readable: raw.human_readable ?? true,
        width_pct: raw.width_pct ?? 100,
      };
    case "qr":
      return {
        type: "qr",
        field: raw.field,
        width_pct: raw.width_pct ?? 100,
        position: raw.position ?? "left",
        ...(raw.visible_when ? { visible_when: raw.visible_when } : {}),
      };
    case "rule":
      return {
        type: "rule",
        width_pct: raw.width_pct ?? 100,
        position: raw.position ?? "left",
        ...(raw.colour ? { colour: raw.colour } : {}),
        ...(raw.visible_when ? { visible_when: raw.visible_when } : {}),
      };
    case "spacer":
      return {
        type: "spacer",
        height_mm: raw.height_mm ?? "5",
        width_pct: raw.width_pct ?? 100,
        ...(raw.visible_when ? { visible_when: raw.visible_when } : {}),
      };
    case "page_break":
      return { type: "page_break" };
    case "column":
      return {
        type: "column",
        width_pct: raw.width_pct ?? 50,
        position: raw.position ?? "left",
        blocks: (raw.blocks ?? []).map((inner) => normaliseBlock(inner) as InnerBlock),
        ...(raw.visible_when ? { visible_when: raw.visible_when } : {}),
      };
  }
}

export function normaliseLayout(layout: TemplateLayout | undefined): LayoutSections {
  const empty = emptyLayout().sections;
  if (!layout?.sections) {
    return empty;
  }
  const out = {} as LayoutSections;
  for (const section of SECTION_ORDER) {
    const blocks = layout.sections[section];
    out[section] = Array.isArray(blocks) ? blocks.map(normaliseBlock) : [];
  }
  return out;
}

/** Remove client-only draft ids before the layout crosses the API. */
export function stripDraftLayout(sections: LayoutSections): TemplateLayout {
  const clean = (block: DraftBlock): Block => {
    const { _bid: _ignored, ...rest } = block;
    void _ignored;
    if (rest.type === "table") {
      const table = rest as TableBlock;
      return {
        ...table,
        columns: table.columns.map((column) => ({ ...column })),
      };
    }
    if (rest.type === "column") {
      const column = rest as ColumnBlock;
      return {
        ...column,
        blocks: column.blocks.map((inner) => clean(inner as DraftBlock)),
      } as ColumnBlock;
    }
    return rest as Block;
  };
  return {
    sections: {
      page_header: sections.page_header.map((b) => clean(b as DraftBlock)),
      document_header: sections.document_header.map((b) => clean(b as DraftBlock)),
      pre_grid: sections.pre_grid.map((b) => clean(b as DraftBlock)),
      grid: sections.grid.map((b) => clean(b as DraftBlock)),
      post_grid: sections.post_grid.map((b) => clean(b as DraftBlock)),
      document_footer: sections.document_footer.map((b) => clean(b as DraftBlock)),
      page_footer: sections.page_footer.map((b) => clean(b as DraftBlock)),
    },
  };
}

export function blockSummary(block: Block): string {
  switch (block.type) {
    case "logo":
      return t("documents.logo-width-pct", "Logo {widthPct}%", { widthPct: block.width_pct });
    case "text":
      return block.text.length > 40 ? `${block.text.slice(0, 40)}...` : block.text || t("documents.text", "Text");
    case "field":
      return block.field;
    case "table":
      return t(
        "documents.source-columns-columns",
        "{source} · {columns} columns",
        { source: codeLabel(block.source), columns: block.columns.length },
      );
    case "totals":
      return t("common.rows-rows", "{rows} rows", { rows: block.rows.length });
    case "barcode":
      return block.field;
    case "qr":
      return t("documents.qr-field", "QR {field}", { field: block.field });
    case "rule":
      return t("documents.rule", "Rule");
    case "spacer":
      return t("documents.height-mm-mm", "{heightMm} mm", { heightMm: decimalString(block.height_mm) });
    case "page_break":
      return t("documents.page-break", "Page break");
    case "column":
      return t(
        "documents.column-width-pct-blocks-blocks",
        "Column {widthPct}% · {blocks} blocks",
        { widthPct: block.width_pct, blocks: block.blocks.length },
      );
  }
}
