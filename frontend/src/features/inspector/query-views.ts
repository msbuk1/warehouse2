import type { QueryViewOut } from "@/features/query-writer/api";

import { RECORD_TYPES, type RecordRef } from "./record-types";

/** The view the popup starts on: a document's lines, or one row per record. */
export function mainView(record: RecordRef): string {
  return RECORD_TYPES[record.type].mainView;
}

/**
 * The columns of a view that can hold the record's natural key, or none.
 * Reporting views carry no UUID columns (issue 198), so a record is found
 * by its code or document number, never by its ID.
 */
function recordColumns(view: QueryViewOut, record: RecordRef): string[] {
  // Document numbers are shared by every document view, so an order or
  // invoice is matched to its own lines by document_number and to other
  // documents by the column that names it there (sales_order_number and
  // the like). Parties and products match by their code in every view
  // that carries them.
  const byType: Record<RecordRef["type"], string[]> = {
    customer: ["customer_code", "party_code"],
    supplier: ["supplier_code", "party_code"],
    product: ["product_code"],
    sales_order:
      view.name === "reporting_sales_order_lines"
        ? ["document_number"]
        : ["sales_order_number"],
    purchase_order:
      view.name === "reporting_purchase_order_lines"
        ? ["document_number"]
        : ["purchase_order_number"],
    sales_invoice:
      view.name === "reporting_allocations"
        ? ["invoice_document_number", "credit_note_number"]
        : view.name === "reporting_sales_invoice_lines"
          ? ["document_number"]
          : [],
  };
  return byType[record.type].filter((name) =>
    view.columns.some((column) => column.name === name),
  );
}

/** The views to offer: those that hold the record's natural key, or all without a record. */
export function viewsFor(views: QueryViewOut[], record: RecordRef | null): QueryViewOut[] {
  if (!record) {
    return views;
  }
  const main = mainView(record);
  return views
    .filter((view) => recordColumns(view, record).length > 0)
    .sort((a, b) => Number(b.name === main) - Number(a.name === main));
}

/** One view, narrowed to the record by its natural key (:record_id holds the code). */
export function startingSql(view: QueryViewOut, record: RecordRef | null): string {
  const columns = record ? recordColumns(view, record) : [];
  const conditions = columns.map((column) => `${column} = :record_id`).join(" OR ");
  return conditions
    ? `SELECT * FROM ${view.name}\nWHERE ${conditions}`
    : `SELECT * FROM ${view.name}`;
}
