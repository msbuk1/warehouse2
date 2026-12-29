import type { QueryViewOut } from "@/features/query-writer/api";

import { RECORD_TYPES, type RecordRef } from "./record-types";

/** The view the popup starts on: a document's lines, or one row per record. */
export function mainView(record: RecordRef): string {
  return RECORD_TYPES[record.type].mainView;
}

/** The columns of a view that can hold the record's ID, or none. */
function recordColumns(view: QueryViewOut, record: RecordRef): string[] {
  const names = [`${record.type}_id`];
  if (record.type === "sales_invoice") {
    if (view.name === "reporting_sales_invoice_lines") {
      names.push("invoice_id"); // purchase invoice lines use this name too, so not elsewhere
    }
    if (view.name === "reporting_allocations") {
      // An applied credit note is the allocation itself; sales_invoice_id is the
      // invoice it was applied to.
      names.push("allocation_id");
    }
  }
  if (record.type === "customer" || record.type === "supplier") {
    names.push("party_id"); // a customer or a supplier, in the settlements view
  }
  return names.filter((name) => view.columns.some((column) => column.name === name));
}

/** The views to offer: those that hold the record's ID, or all without a record. */
export function viewsFor(views: QueryViewOut[], record: RecordRef | null): QueryViewOut[] {
  if (!record) {
    return views;
  }
  const main = mainView(record);
  return views
    .filter((view) => recordColumns(view, record).length > 0)
    .sort((a, b) => Number(b.name === main) - Number(a.name === main));
}

/** One view, narrowed to the record. Views are never joined for the user. */
export function startingSql(view: QueryViewOut, record: RecordRef | null): string {
  const columns = record ? recordColumns(view, record) : [];
  const conditions = columns.map((column) => `${column} = :record_id`).join(" OR ");
  return conditions
    ? `SELECT * FROM ${view.name}\nWHERE ${conditions}`
    : `SELECT * FROM ${view.name}`;
}
