import type {
  Align,
  BlockType,
  DocumentType,
  FontFamily,
  LayoutSection,
  Position,
} from "./schemas";

export const DESIGN_PERMISSION = "documents:design:edit";
export const PO_VIEW_PERMISSION = "purchasing:order:view";
export const LOCATION_VIEW_PERMISSION = "warehouse:location:view";

export const DOCUMENT_TYPES: readonly DocumentType[] = [
  "purchase_order",
  "sales_order_acknowledgement",
  "sales_invoice",
  "putaway_label",
  "package_label",
];

export const DOCUMENT_TYPE_LABELS: Record<DocumentType, string> = {
  purchase_order: "Purchase order",
  sales_order_acknowledgement: "Sales order acknowledgement",
  sales_invoice: "Sales invoice",
  putaway_label: "Putaway label",
  package_label: "Package label",
};

export const SECTION_ORDER: readonly LayoutSection[] = [
  "page_header",
  "document_header",
  "pre_grid",
  "grid",
  "post_grid",
  "document_footer",
  "page_footer",
];

export const SECTION_LABELS: Record<LayoutSection, string> = {
  page_header: "Page header — repeats",
  document_header: "Document header",
  pre_grid: "Pre-grid",
  grid: "Grid",
  post_grid: "Post-grid",
  document_footer: "Document footer",
  page_footer: "Page footer — repeats",
};

export const PAGE_SECTIONS: readonly LayoutSection[] = [
  "page_header",
  "page_footer",
];

export const ORDER_DOCUMENT_TYPES: readonly DocumentType[] = [
  "purchase_order",
  "sales_order_acknowledgement",
  "sales_invoice",
];

export const LABEL_DOCUMENT_TYPES: readonly DocumentType[] = [
  "putaway_label",
  "package_label",
];

export interface PagePreset {
  value: string;
  label: string;
  widthMm: string;
  heightMm: string;
}

export const PAGE_PRESETS: readonly PagePreset[] = [
  { value: "a4-portrait", label: "A4 portrait 210 × 297", widthMm: "210", heightMm: "297" },
  { value: "a4-landscape", label: "A4 landscape 297 × 210", widthMm: "297", heightMm: "210" },
  { value: "shipping", label: "Shipping 102 × 152", widthMm: "102", heightMm: "152" },
  { value: "shelf", label: "Shelf 50 × 30", widthMm: "50", heightMm: "30" },
];

export const CUSTOM_PAGE_PRESET = "custom";

export const MARGIN_PRESETS: readonly string[] = ["3", "5", "10", "12", "20"];

export const FONT_FAMILIES: readonly FontFamily[] = ["sans", "serif", "mono"];

export const FONT_FAMILY_LABELS: Record<FontFamily, string> = {
  sans: "Sans",
  serif: "Serif",
  mono: "Mono",
};

export const ALIGNS: readonly Align[] = ["left", "center", "right"];

export const POSITIONS: readonly Position[] = ["left", "center", "right"];

export const WIDTH_PRESETS: readonly number[] = [25, 33, 50, 75, 100];

export const BLOCK_TYPE_LABELS: Record<BlockType, string> = {
  logo: "Logo",
  text: "Text",
  field: "Field",
  table: "Table",
  totals: "Totals",
  barcode: "Barcode",
  qr: "QR",
  rule: "Rule",
  spacer: "Spacer",
  page_break: "Page break",
  column: "Column",
};

/** Slice 4 palette: exactly the build-order element list (IMAGE = logo). */
export const PALETTE_TYPES: readonly BlockType[] = [
  "field",
  "text",
  "logo",
  "table",
  "totals",
  "barcode",
  "qr",
  "rule",
];

/** The section by name alone, for use beside a block number. */
export function sectionName(section: LayoutSection): string {
  return SECTION_LABELS[section].split(" — ")[0] ?? section;
}

/** Output formats by stored value (backend fields.FORMATS_BY_KIND). */
export const FORMAT_LABELS: Record<string, string> = {
  plain: "Plain",
  gbp_2dp: "GBP, 2 decimal places",
  plain_2dp: "2 decimal places",
  plain_0dp: "No decimal places",
  trimmed: "Trimmed",
  fixed_0: "No decimal places",
  fixed_1: "1 decimal place",
  fixed_2: "2 decimal places",
  fixed_3: "3 decimal places",
  uk_short: "UK short",
  uk_long: "UK long",
  iso: "ISO",
  pct_1dp: "Percent, 1 decimal place",
  pct_2dp: "Percent, 2 decimal places",
  pct_trimmed: "Percent, trimmed",
};

export const PALETTE_LABELS: Partial<Record<BlockType, string>> = {
  field: "Field",
  text: "Text",
  logo: "Image",
  table: "Table",
  totals: "Totals",
  barcode: "Barcode",
  qr: "QR",
  rule: "Rule",
};

/** Block types the picker may offer per section (backend layout rules). */
export function allowedBlockTypesFor(
  section: LayoutSection,
  documentType: DocumentType,
): BlockType[] {
  if (PAGE_SECTIONS.includes(section)) {
    return ["logo", "text", "field", "barcode", "qr", "rule", "spacer"];
  }
  const isLabel = LABEL_DOCUMENT_TYPES.includes(documentType);
  const isOrder = ORDER_DOCUMENT_TYPES.includes(documentType);
  if (section === "grid" && isOrder) {
    return ["table"];
  }
  const base: BlockType[] = [
    "logo",
    "text",
    "field",
    "barcode",
    "qr",
    "rule",
    "spacer",
    "page_break",
  ];
  if (isOrder) {
    return [...base, "table", "totals"];
  }
  void isLabel;
  return base;
}

export function isOrderDocumentType(documentType: DocumentType): boolean {
  return ORDER_DOCUMENT_TYPES.includes(documentType);
}

export function isLabelDocumentType(documentType: DocumentType): boolean {
  return LABEL_DOCUMENT_TYPES.includes(documentType);
}
