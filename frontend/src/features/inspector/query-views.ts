import type { QueryViewOut } from "@/features/query-writer/api";

import type { RecordRef } from "./api";

/** The view with one row per record of the type, which the popup starts on. */
export function mainView(record: RecordRef): string {
  return `reporting_${record.type}s`;
}

/** The column of a view that holds the record's ID, if the view has one. */
function recordColumn(view: QueryViewOut, record: RecordRef): string | undefined {
  const names = [`${record.type}_id`];
  if (record.type !== "product") {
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
