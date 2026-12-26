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
  purchase_order: "PURCHASE ORDER",
  sales_order_acknowledgement: "SALES ORDER ACKNOWLEDGEMENT",
  sales_invoice: "SALES INVOICE",
  putaway_label: "PUTAWAY LABEL",
  package_label: "PACKAGE LABEL",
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
  page_header: "PAGE HEADER — REPEATS",
  document_header: "DOCUMENT HEADER",
  pre_grid: "PRE-GRID",
  grid: "GRID",
  post_grid: "POST-GRID",
  document_footer: "DOCUMENT FOOTER",
  page_footer: "PAGE FOOTER — REPEATS",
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
  { value: "a4-portrait", label: "A4 PORTRAIT 210 × 297", widthMm: "210", heightMm: "297" },
  { value: "a4-landscape", label: "A4 LANDSCAPE 297 × 210", widthMm: "297", heightMm: "210" },
  { value: "shipping", label: "SHIPPING 102 × 152", widthMm: "102", heightMm: "152" },
  { value: "shelf", label: "SHELF 50 × 30", widthMm: "50", heightMm: "30" },
];

export const CUSTOM_PAGE_PRESET = "custom";

export const MARGIN_PRESETS: readonly string[] = ["3", "5", "10", "12", "20"];

export const FONT_FAMILIES: readonly FontFamily[] = ["sans", "serif", "mono"];

export const FONT_FAMILY_LABELS: Record<FontFamily, string> = {
  sans: "SANS",
  serif: "SERIF",
  mono: "MONO",
};

export const ALIGNS: readonly Align[] = ["left", "center", "right"];

export const POSITIONS: readonly Position[] = ["left", "center", "right"];

export const WIDTH_PRESETS: readonly number[] = [25, 33, 50, 75, 100];

export const BLOCK_TYPE_LABELS: Record<BlockType, string> = {
  logo: "LOGO",
  text: "TEXT",
  field: "FIELD",
  table: "TABLE",
  totals: "TOTALS",
  barcode: "BARCODE",
  qr: "QR",
  rule: "RULE",
  spacer: "SPACER",
  page_break: "PAGE BREAK",
  column: "COLUMN",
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

export const PALETTE_LABELS: Partial<Record<BlockType, string>> = {
  field: "FIELD",
  text: "TEXT",
  logo: "IMAGE",
  table: "TABLE",
  totals: "TOTALS",
  barcode: "BARCODE",
  qr: "QR",
  rule: "RULE",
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
