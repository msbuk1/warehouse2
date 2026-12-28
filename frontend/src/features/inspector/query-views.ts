import type { QueryViewOut } from "@/features/query-writer/api";

import type { RecordRef } from "./api";

/** The view the popup starts on: a document's lines, or one row per record. */
const MAIN_VIEWS: Record<RecordRef["type"], string> = {
  customer: "reporting_customers",
  supplier: "reporting_suppliers",
  product: "reporting_products",
  sales_order: "reporting_sales_order_lines",
  purchase_order: "reporting_purchase_order_lines",
  sales_invoice: "reporting_sales_invoice_lines",
};

export function mainView(record: RecordRef): string {
  return MAIN_VIEWS[record.type];
}

/** The column of a view that holds the record's ID, if the view has one. */
function recordColumn(view: QueryViewOut, record: RecordRef): string | undefined {
  const names = [`${record.type}_id`];
  if (view.name === "reporting_sales_invoice_lines" && record.type === "sales_invoice") {
    names.push("invoice_id"); // purchase invoice lines use this name too, so not elsewhere
  }
  if (record.type === "customer" || record.type === "supplier") {
    names.push("party_id"); // a customer or a supplier, in the settlements view
  }
  return names.find((name) => view.columns.some((column) => column.name === name));
}

/** The views to offer: those that hold the record's ID, or all without a record. */
export function viewsFor(views: QueryViewOut[], record: RecordRef | null): QueryViewOut[] {
  if (!record) {
    return views;
  }
  const main = mainView(record);
  return views
    .filter((view) => recordColumn(view, record) !== undefined)
    .sort((a, b) => Number(b.name === main) - Number(a.name === main));
}

/** One view, narrowed to the record. Views are never joined for the user. */
export function startingSql(view: QueryViewOut, record: RecordRef | null): string {
  const column = record ? recordColumn(view, record) : undefined;
  return column
    ? `SELECT * FROM ${view.name}\nWHERE ${column} = :record_id`
    : `SELECT * FROM ${view.name}`;
}
