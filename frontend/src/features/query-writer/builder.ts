import {
  AGGREGATE_OPTIONS,
  OPERATOR_OPTIONS,
  type AggregateFunction,
  type BuilderAggregate,
  type BuilderDefinition,
  type BuilderFilter,
  type BuilderOperator,
  type BuilderSort,
  type QueryViewOut,
} from "./api";

import { t } from "@/lib/labels";

/**
 * Visual builder state and conversion to the backend definition
 * (feature 22, QRY-02). One approved view per query; values stay as
 * strings here and are bound as parameters by the server compiler.
 */

export interface BuilderFilterRow {
  field: string;
  operator: BuilderOperator;
  value: string;
  valuesText: string;
}

export interface BuilderState {
  view: string;
  fields: string[];
  groupBy: string[];
  aggregates: BuilderAggregate[];
  filters: BuilderFilterRow[];
  sort: BuilderSort[];
}

export function emptyBuilderState(view: string): BuilderState {
  return {
    view,
    fields: [],
    groupBy: [],
    aggregates: [],
    filters: [],
    sort: [],
  };
}

export function operatorNeedsValue(operator: BuilderOperator): boolean {
  return operator !== "is_null" && operator !== "is_not_null";
}

export function aggregateAlias(aggregate: BuilderAggregate): string {
  const field = aggregate.field === "*" ? "all" : aggregate.field;
  return `${aggregate.function}_${field}`;
}

export function builderOutputKeys(state: BuilderState): string[] {
  const plain =
    state.groupBy.length > 0
      ? state.groupBy
      : state.aggregates.length > 0
        ? []
        : state.fields;
  return [...plain, ...state.aggregates.map(aggregateAlias)];
}

export function splitList(text: string): string[] {
  return text
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function cleanSort(state: BuilderState): BuilderState {
  const keys = builderOutputKeys(state);
  return {
    ...state,
    sort: state.sort.filter((item) => keys.includes(item.key)),
  };
}

export function toBuilderDefinition(
  state: BuilderState,
  limit: number | null,
): BuilderDefinition {
  const filters: BuilderFilter[] = state.filters.map((row) => {
    if (row.operator === "is_null" || row.operator === "is_not_null") {
      return { field: row.field, operator: row.operator };
    }
    if (row.operator === "in_list") {
      return {
        field: row.field,
        operator: row.operator,
        values: splitList(row.valuesText),
      };
    }
    return { field: row.field, operator: row.operator, value: row.value };
  });
  const keys = builderOutputKeys(state);
  return {
    view: state.view,
    fields: state.groupBy.length > 0 ? [] : state.fields,
    filters,
    group_by: state.groupBy,
    aggregates: state.aggregates,
    sort: state.sort.filter((item) => keys.includes(item.key)),
    limit,
  };
}

function filterIssue(state: BuilderState): string | null {
  for (const row of state.filters) {
    if (!row.field) {
      return t("query-writer.a-filter-needs-a-column", "A filter needs a column.");
    }
    if (row.operator === "in_list") {
      if (splitList(row.valuesText).length === 0) {
        return t(
          "query-writer.filter-on-field-needs-at-least-one",
          "Filter on {field} needs at least one value.",
          { field: row.field },
        );
      }
    } else if (operatorNeedsValue(row.operator) && row.value.trim() === "") {
      return t(
        "query-writer.filter-on-field-needs-a-value",
        "Filter on {field} needs a value.",
        { field: row.field },
      );
    }
  }
  return null;
}

/** Step 3 check: every filter row names a column and, where needed, a value. */
export function validateBuilderFilters(state: BuilderState): string | null {
  return filterIssue(state);
}

/**
 * Step 2 check in plain words: a grouped report cannot also carry a plain
 * field the group does not name, totals without grouping cannot sit next
 * to plain fields, and Sum/Average need a numeric column. The column
 * checks need the selected view's metadata; without it only the shape
 * checks run. The server compiler stays the authority at Run (QRY-02).
 */
export function builderFieldsIssue(
  state: BuilderState,
  view?: QueryViewOut,
): string | null {
  const hasOutput =
    state.fields.length > 0 ||
    state.groupBy.length > 0 ||
    state.aggregates.length > 0;
  if (!hasOutput) {
    return t(
      "query-writer.add-at-least-one-field-group-by",
      "Add at least one field, group by or aggregate.",
    );
  }
  if (state.groupBy.length > 0) {
    const plain = state.fields.find((field) => !state.groupBy.includes(field));
    if (plain) {
      return t(
        "query-writer.grouped-report-plain-field",
        "Grouped report: {field} is a plain field. Only grouped columns and totals can show together. Remove {field} from Fields or add it to Group by.",
        { field: plain },
      );
    }
  } else if (state.aggregates.length > 0 && state.fields.length > 0) {
    return t(
      "query-writer.plain-fields-and-totals-need-grouping",
      "Plain fields cannot show next to totals without grouping. Remove the plain fields or choose a Group by column first.",
    );
  }
  if (view) {
    const columnByName = new Map(
      view.columns.map((column) => [column.name, column]),
    );
    for (const aggregate of state.aggregates) {
      if (aggregate.field === "*") {
        continue;
      }
      const column = columnByName.get(aggregate.field);
      if (!column) {
        return t(
          "query-writer.column-is-not-in-this-cube",
          "Column {field} is not in this cube. Remove that total and choose a column from this cube.",
          { field: aggregate.field },
        );
      }
      if (
        (aggregate.function === "sum" || aggregate.function === "avg") &&
        column.category !== "numeric"
      ) {
        const label =
          AGGREGATE_OPTIONS.find((option) => option.value === aggregate.function)
            ?.label ?? aggregate.function;
        return t(
          "query-writer.total-needs-a-number-column",
          "{function} needs a number column. {field} holds {category} values, so a total cannot use it.",
          { function: label, field: aggregate.field, category: column.category },
        );
      }
    }
  }
  return null;
}

/** Step 4 check: sort keys must still be part of the report output. */
export function validateBuilderSort(state: BuilderState): string | null {
  const keys = builderOutputKeys(state);
  const stale = state.sort.find((item) => !keys.includes(item.key));
  if (stale) {
    return t(
      "query-writer.sort-column-not-in-output",
      "Sort column {key} is not in the report output. Remove that sort or show the column first.",
      { key: stale.key },
    );
  }
  return null;
}

/** The plain-word check for one wizard step (1 cube … 5 run and save). */
export function validateBuilderStep(
  state: BuilderState,
  step: number,
  view?: QueryViewOut,
): string | null {
  if (step === 1) {
    if (!state.view || (view && view.name !== state.view)) {
      return t(
        "query-writer.choose-a-reporting-cube-so-the-report",
        "Choose a reporting cube so the report knows which data to use.",
      );
    }
    return null;
  }
  if (step === 2) {
    return builderFieldsIssue(state, view);
  }
  if (step === 3) {
    return filterIssue(state);
  }
  if (step === 4) {
    return validateBuilderSort(state);
  }
  return validateBuilderState(state, view);
}

/** Where a freshly shown builder opens: cube first, then the step to fix. */
export function sensibleBuilderStep(
  state: BuilderState,
  view?: QueryViewOut,
): number {
  if (!state.view) {
    return 1;
  }
  const hasOutput =
    state.fields.length > 0 ||
    state.groupBy.length > 0 ||
    state.aggregates.length > 0;
  if (!hasOutput) {
    return 1;
  }
  if (builderFieldsIssue(state, view)) {
    return 2;
  }
  if (filterIssue(state)) {
    return 3;
  }
  if (validateBuilderSort(state)) {
    return 4;
  }
  return 2;
}

/** Client-side checks mirroring the server compiler's basic rules. */
export function validateBuilderState(
  state: BuilderState,
  view?: QueryViewOut,
): string | null {
  if (!state.view) {
    return t("query-writer.choose-a-reporting-cube", "Choose a reporting cube.");
  }
  const fieldsIssue = builderFieldsIssue(state, view);
  if (fieldsIssue) {
    return fieldsIssue;
  }
  return filterIssue(state);
}

function asStringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

/** Rebuild builder state from a saved definition, defensively. */
export function fromBuilderDefinition(
  definition: Record<string, unknown> | null | undefined,
  views: QueryViewOut[],
  fallbackView: string,
): BuilderState {
  const rawView = typeof definition?.view === "string" ? definition.view : "";
  const view = views.some((item) => item.name === rawView) ? rawView : fallbackView;
  const fields = asStringList(definition?.fields);
  const groupBy = asStringList(definition?.group_by);

  const aggregates: BuilderAggregate[] = [];
  if (Array.isArray(definition?.aggregates)) {
    for (const item of definition.aggregates) {
      if (!item || typeof item !== "object") {
        continue;
      }
      const record = item as Record<string, unknown>;
      if (typeof record.field !== "string" || typeof record.function !== "string") {
        continue;
      }
      const known = AGGREGATE_OPTIONS.some((option) => option.value === record.function);
      if (!known) {
        continue;
      }
      aggregates.push({
        field: record.field,
        function: record.function as AggregateFunction,
      });
    }
  }

  const filters: BuilderFilterRow[] = [];
  if (Array.isArray(definition?.filters)) {
    for (const item of definition.filters) {
      if (!item || typeof item !== "object") {
        continue;
      }
      const record = item as Record<string, unknown>;
      if (typeof record.field !== "string" || typeof record.operator !== "string") {
        continue;
      }
      const operator = OPERATOR_OPTIONS.some((option) => option.value === record.operator)
        ? (record.operator as BuilderOperator)
        : "eq";
      const rawValue = record.value;
      const value =
        typeof rawValue === "string" ||
        typeof rawValue === "number" ||
        typeof rawValue === "boolean"
          ? String(rawValue)
          : "";
      const valuesText = Array.isArray(record.values)
        ? record.values.map((entry) => String(entry)).join(", ")
        : "";
      filters.push({ field: record.field, operator, value, valuesText });
    }
  }

  const sort: BuilderSort[] = [];
  if (Array.isArray(definition?.sort)) {
    for (const item of definition.sort) {
      if (!item || typeof item !== "object") {
        continue;
      }
      const record = item as Record<string, unknown>;
      if (typeof record.key !== "string") {
        continue;
      }
      sort.push({
        key: record.key,
        direction: record.direction === "desc" ? "desc" : "asc",
      });
    }
  }

  return { view, fields, groupBy, aggregates, filters, sort };
}
