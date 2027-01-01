import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { t } from "@/lib/labels";
import {
  AGGREGATE_OPTIONS,
  OPERATOR_OPTIONS,
  viewCubeFor,
  type AggregateFunction,
  type BuilderSort,
  type QueryColumnOut,
  type QueryLimitsOut,
  type QueryViewOut,
} from "./api";
import {
  aggregateAlias,
  builderOutputKeys,
  cleanSort,
  emptyBuilderState,
  operatorNeedsValue,
  sensibleBuilderStep,
  validateBuilderStep,
  type BuilderFilterRow,
  type BuilderState,
} from "./builder";
import { parseRowLimit } from "./use-query-run";

export interface BuilderPanelProps {
  views: QueryViewOut[];
  value: BuilderState;
  onChange: (next: BuilderState) => void;
  /** Row limit shown on step 4; the page owns the value. */
  rowLimit?: string;
  onRowLimitChange?: (value: string) => void;
  limits?: QueryLimitsOut;
}

function columnLabel(column: QueryColumnOut): string {
  return `${column.name} · ${column.category}${column.is_key ? ` · ${t("query-writer.id", "ID")}` : ""}`;
}

/**
 * Single-view visual builder (feature 22, QRY-02): pick a pre-joined
 * reporting cube, then fields or group-by + aggregates, filters and sort.
 * Only columns the server metadata allows for each slot are offered (JSONB
 * and ID/key columns are excluded from builder slots by default; sum/avg
 * only offer numeric columns). Values stay strings and are bound as
 * parameters by the server compiler.
 */
export function BuilderPanel({
  views,
  value,
  onChange: onChangeProp,
  rowLimit = "",
  onRowLimitChange,
  limits,
}: BuilderPanelProps) {
  const currentView = views.find((item) => item.name === value.view) ?? views[0];
  const currentCube = viewCubeFor(currentView?.name ?? value.view);
  const columns = currentView?.columns ?? [];

  // Wizard step state is local to this panel (issue 189): the saved-query
  // format and the builder state itself do not change. A loaded query
  // opens at the sensible step for its current choices.
  const [initialStep] = useState(() => sensibleBuilderStep(value, currentView));
  const [step, setStep] = useState(initialStep);
  const [maxStep, setMaxStep] = useState(initialStep);
  const [stepError, setStepError] = useState<string | null>(null);

  // Any edit clears the last step warning; Continue checks the step again.
  const onChange = (next: BuilderState) => {
    setStepError(null);
    onChangeProp(next);
  };

  const [showIds, setShowIds] = useState(false);
  const [fieldPick, setFieldPick] = useState("");
  const [groupPick, setGroupPick] = useState("");
  const [aggFunction, setAggFunction] = useState<AggregateFunction>("sum");
  const [aggField, setAggField] = useState("");
  const [sortKey, setSortKey] = useState("");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("asc");

  // Key columns already referenced by the query (a loaded saved query, or
  // one edited while IDs were shown) stay selectable while the toggle is
  // off so existing state remains editable. Unreferenced key columns are
  // hidden from every builder selector.
  const referencedColumnNames = new Set<string>();
  for (const name of value.fields) referencedColumnNames.add(name);
  for (const name of value.groupBy) referencedColumnNames.add(name);
  for (const row of value.filters) referencedColumnNames.add(row.field);
  for (const aggregate of value.aggregates) {
    if (aggregate.field !== "*") referencedColumnNames.add(aggregate.field);
  }
  const keyColumnIncluded = (column: QueryColumnOut) =>
    showIds || referencedColumnNames.has(column.name);
  const selectable = [
    ...columns.filter(
      (column) => !column.is_key && column.category !== "jsonb",
    ),
    ...columns.filter(
      (column) =>
        column.is_key &&
        column.category !== "jsonb" &&
        keyColumnIncluded(column),
    ),
  ];
  const numeric = selectable.filter((column) => column.category === "numeric");
  const outputKeys = builderOutputKeys(value);

  const columnByName = new Map(
    columns.map((column) => [column.name, column]),
  );
  const keyOutputKeys = new Set<string>();
  for (const key of outputKeys) {
    const column = columnByName.get(key);
    if (column?.is_key) {
      keyOutputKeys.add(key);
      continue;
    }
    if (
      value.aggregates.some(
        (aggregate) =>
          aggregateAlias(aggregate) === key &&
          aggregate.field !== "*" &&
          columnByName.get(aggregate.field)?.is_key === true,
      )
    ) {
      keyOutputKeys.add(key);
    }
  }
  const referencedKeyOutputKeys = new Set<string>();
  for (const key of keyOutputKeys) {
    const column = columnByName.get(key);
    if (
      (column?.is_key && referencedColumnNames.has(column.name)) ||
      value.aggregates.some(
        (aggregate) =>
          aggregateAlias(aggregate) === key &&
          aggregate.field !== "*" &&
          referencedColumnNames.has(aggregate.field),
      ) ||
      value.sort.some((item) => item.key === key)
    ) {
      referencedKeyOutputKeys.add(key);
    }
  }
  const sortableKeys = outputKeys.filter(
    (key) =>
      showIds ||
      !keyOutputKeys.has(key) ||
      referencedKeyOutputKeys.has(key),
  );

  const safeFieldPick = selectable.some((c) => c.name === fieldPick) ? fieldPick : "";
  const safeGroupPick = selectable.some((c) => c.name === groupPick) ? groupPick : "";
  const safeSortKey = sortableKeys.includes(sortKey) ? sortKey : "";

  const aggregateChoices: { value: string; label: string }[] = [];
  if (aggFunction === "count") {
    aggregateChoices.push({ value: "*", label: t("query-writer.all-rows", "* · all rows") });
  }
  const aggregateColumns =
    aggFunction === "sum" || aggFunction === "avg" ? numeric : selectable;
  for (const column of aggregateColumns) {
    aggregateChoices.push({ value: column.name, label: columnLabel(column) });
  }
  const safeAggField = aggregateChoices.some((c) => c.value === aggField) ? aggField : "";

  const changeView = (view: string) => {
    setFieldPick("");
    setGroupPick("");
    setAggField("");
    setSortKey("");
    onChange(emptyBuilderState(view));
  };

  const addField = () => {
    if (!safeFieldPick || value.groupBy.length > 0) {
      return;
    }
    if (value.fields.includes(safeFieldPick)) {
      return;
    }
    onChange(
      cleanSort({ ...value, fields: [...value.fields, safeFieldPick] }),
    );
    setFieldPick("");
  };

  const removeField = (name: string) => {
    onChange(
      cleanSort({ ...value, fields: value.fields.filter((f) => f !== name) }),
    );
  };

  const addGroup = () => {
    if (!safeGroupPick || value.groupBy.includes(safeGroupPick)) {
      return;
    }
    onChange(
      cleanSort({
        ...value,
        groupBy: [...value.groupBy, safeGroupPick],
        fields: value.fields.filter((f) => f !== safeGroupPick),
      }),
    );
    setGroupPick("");
  };

  const removeGroup = (name: string) => {
    onChange(
      cleanSort({ ...value, groupBy: value.groupBy.filter((g) => g !== name) }),
    );
  };

  const addAggregate = () => {
    if (!safeAggField) {
      return;
    }
    const duplicate = value.aggregates.some(
      (agg) => agg.function === aggFunction && agg.field === safeAggField,
    );
    if (duplicate) {
      return;
    }
    onChange(
      cleanSort({
        ...value,
        // Aggregates without a group-by replace plain fields (the server
        // rejects plain fields alongside aggregates unless grouped).
        fields: value.groupBy.length > 0 ? value.fields : [],
        aggregates: [
          ...value.aggregates,
          { function: aggFunction, field: safeAggField },
        ],
      }),
    );
    setAggField("");
  };

  const removeAggregate = (index: number) => {
    onChange(
      cleanSort({
        ...value,
        aggregates: value.aggregates.filter((_, i) => i !== index),
      }),
    );
  };

  const addFilter = () => {
    const first = selectable[0]?.name;
    if (!first) {
      return;
    }
    onChange({
      ...value,
      filters: [
        ...value.filters,
        { field: first, operator: "eq", value: "", valuesText: "" },
      ],
    });
  };

  const updateFilter = (index: number, patch: Partial<BuilderFilterRow>) => {
    onChange({
      ...value,
      filters: value.filters.map((row, i) =>
        i === index ? { ...row, ...patch } : row,
      ),
    });
  };

  const removeFilter = (index: number) => {
    onChange({ ...value, filters: value.filters.filter((_, i) => i !== index) });
  };

  const addSort = () => {
    if (!safeSortKey || value.sort.some((item) => item.key === safeSortKey)) {
      return;
    }
    const next: BuilderSort = { key: safeSortKey, direction: sortDirection };
    onChange({ ...value, sort: [...value.sort, next] });
    setSortKey("");
  };

  const removeSort = (index: number) => {
    onChange({ ...value, sort: value.sort.filter((_, i) => i !== index) });
  };

  const goToStep = (target: number) => {
    if (target < 1 || target > maxStep) {
      return;
    }
    setStepError(null);
    setStep(target);
  };

  const goBack = () => {
    setStepError(null);
    setStep((current) => Math.max(1, current - 1));
  };

  const continueStep = () => {
    let issue = validateBuilderStep(value, step, currentView);
    if (!issue && step === 4 && limits && onRowLimitChange) {
      const parsed = parseRowLimit(rowLimit, limits.max_limit);
      if (typeof parsed === "string") {
        issue = parsed;
      }
    }
    if (issue) {
      setStepError(issue);
      return;
    }
    setStepError(null);
    setStep((current) => Math.min(5, current + 1));
    setMaxStep((highest) => Math.max(highest, step + 1));
  };

  const stepDefs = [
    { n: 1, label: t("query-writer.step-cube", "Cube") },
    { n: 2, label: t("query-writer.step-fields", "Fields and totals") },
    { n: 3, label: t("query-writer.step-filters", "Filters") },
    { n: 4, label: t("query-writer.step-sort", "Sort and limit") },
    { n: 5, label: t("query-writer.step-run", "Run and save") },
  ];
  const joinOrDash = (items: string[]) =>
    items.length > 0 ? items.join(", ") : "—";
  const summaryText = t(
    "query-writer.builder-summary",
    "Cube {cube} · Fields {fields} · Group by {groupBy} · Totals {aggregates} · Filters {filters} · Sort {sort}",
    {
      cube: currentCube.title,
      fields: joinOrDash(value.fields),
      groupBy: joinOrDash(value.groupBy),
      aggregates: joinOrDash(value.aggregates.map(aggregateAlias)),
      filters: String(value.filters.length),
      sort: joinOrDash(value.sort.map((item) => item.key)),
    },
  );
  const reviewIssue =
    step === 5 ? validateBuilderStep(value, 5, currentView) : null;

  return (
    <>
      <nav aria-label={t("query-writer.builder-steps", "Builder steps")}>
        <ol className="qw-control-row">
          {stepDefs.map((def) => (
            <li key={def.n}>
              <Button
                size="sm"
                data-testid={`qw-step-button-${def.n}`}
                aria-current={step === def.n ? "step" : undefined}
                disabled={def.n > maxStep}
                onClick={() => goToStep(def.n)}
              >
                {def.n}. {def.label}
                {step === def.n ? (
                  <span className="sr-only">
                    {" "}
                    {t("query-writer.current-step", "current step")}
                  </span>
                ) : null}
              </Button>
            </li>
          ))}
        </ol>
      </nav>
      <p className="field-hint" data-testid="qw-builder-summary">
        {summaryText}
      </p>
    <div className="form-grid qw-builder">
      {step === 1 ? (
        <>
      <Field
        label={t("query-writer.reporting-cube", "Reporting cube")}
        htmlFor="qw-builder-view"
        className="field--full"
        hint={`${currentCube.grain} · ${currentCube.description}`}
      >
        <Select
          id="qw-builder-view"
          data-testid="qw-view-select"
          value={value.view}
          onChange={(event) => changeView(event.target.value)}
        >
          {views.map((view) => {
            const cube = viewCubeFor(view.name);
            return (
              <option key={view.name} value={view.name}>
                {cube.title} — {view.name}
              </option>
            );
          })}
        </Select>
      </Field>

      <div className="field field--full qw-ids-row">
        <span className="field-label">{t("query-writer.id-columns", "ID columns")}</span>
        <div className="field-control">
          <label className="check-control" htmlFor="qw-show-ids">
            <input
              id="qw-show-ids"
              type="checkbox"
              data-testid="qw-show-ids"
              aria-describedby="qw-show-ids-hint"
              checked={showIds}
              onChange={(event) => setShowIds(event.target.checked)}
            />
            <span>{t("query-writer.show-id-columns", "Show ID columns")}</span>
          </label>
        </div>
        <p className="field-hint" id="qw-show-ids-hint">
          {t(
            "query-writer.ids-are-for-raw-sql-joins-hidden",
            "IDs are for raw SQL joins · Hidden from selectors unless used by this query.",
          )}
        </p>
      </div>
        </>
      ) : null}

      {step === 2 ? (
        <>
          <p className="field-hint">
            {t(
              "query-writer.step-fields-help",
              "Choose plain fields, or group the report and add totals. Grouped reports show grouped columns and totals only.",
            )}
          </p>
      <div className="field field--full">
        <span className="field-label">{t("common.fields", "Fields")}</span>
        <div className="field-control">
          <div className="qw-control-row">
            <Select
              aria-label={t("query-writer.add-field-column", "Add field column")}
              data-testid="qw-field-select"
              value={safeFieldPick}
              disabled={value.groupBy.length > 0}
              onChange={(event) => setFieldPick(event.target.value)}
            >
              <option value="">{t("query-writer.select-column", "Select column…")}</option>
              {selectable.map((column) => (
                <option key={column.name} value={column.name}>
                  {columnLabel(column)}
                </option>
              ))}
            </Select>
            <Button
              size="sm"
              data-testid="qw-add-field"
              disabled={!safeFieldPick || value.groupBy.length > 0}
              onClick={addField}
            >
              {t("query-writer.action-add", "Add")}
            </Button>
          </div>
          <div className="qw-chips" data-testid="qw-field-chips">
            {value.fields.length === 0 ? (
              <span className="cell-sub">
                {value.groupBy.length > 0
                  ? t(
                    "query-writer.fields-come-from-group-by-when-grouping",
                    "Fields come from Group by when grouping.",
                  )
                  : t("query-writer.plain-output-columns", "Plain output columns.")}
              </span>
            ) : (
              value.fields.map((name) => (
                <span className="qw-chip" key={name} data-testid={`qw-field-chip-${name}`}>
                  {name}
                  <button
                    type="button"
                    className="qw-chip-remove"
                    aria-label={t("query-writer.remove-field-name", "Remove field {name}", { name })}
                    onClick={() => removeField(name)}
                  >
                    ×
                  </button>
                </span>
              ))
            )}
          </div>
        </div>
      </div>

      <div className="field field--full">
        <span className="field-label">{t("query-writer.group-by", "Group by")}</span>
        <div className="field-control">
          <div className="qw-control-row">
            <Select
              aria-label={t("query-writer.add-group-by-column", "Add group by column")}
              data-testid="qw-group-select"
              value={safeGroupPick}
              onChange={(event) => setGroupPick(event.target.value)}
            >
              <option value="">{t("query-writer.select-column", "Select column…")}</option>
              {selectable.map((column) => (
                <option key={column.name} value={column.name}>
                  {columnLabel(column)}
                </option>
              ))}
            </Select>
            <Button
              size="sm"
              data-testid="qw-add-group"
              disabled={!safeGroupPick}
              onClick={addGroup}
            >
              {t("query-writer.action-add", "Add")}
            </Button>
          </div>
          <div className="qw-chips" data-testid="qw-group-chips">
            {value.groupBy.length === 0 ? (
              <span className="cell-sub">{t("query-writer.optional-one-row-per-group", "Optional · One row per group.")}</span>
            ) : (
              value.groupBy.map((name) => (
                <span className="qw-chip" key={name} data-testid={`qw-group-chip-${name}`}>
                  {name}
                  <button
                    type="button"
                    className="qw-chip-remove"
                    aria-label={t("query-writer.remove-group-name", "Remove group {name}", { name })}
                    onClick={() => removeGroup(name)}
                  >
                    ×
                  </button>
                </span>
              ))
            )}
          </div>
        </div>
      </div>

      <div className="field field--full">
        <span className="field-label">{t("query-writer.aggregates", "Aggregates")}</span>
        <div className="field-control">
          <div className="qw-control-row">
            <Select
              aria-label={t("query-writer.aggregate-function", "Aggregate function")}
              data-testid="qw-aggregate-function"
              value={aggFunction}
              onChange={(event) => {
                const next = event.target.value as AggregateFunction;
                setAggFunction(next);
                if (
                  (next === "sum" || next === "avg") &&
                  !numeric.some((column) => column.name === aggField)
                ) {
                  setAggField("");
                }
              }}
            >
              {AGGREGATE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
            <Select
              aria-label={t("query-writer.aggregate-column", "Aggregate column")}
              data-testid="qw-aggregate-field"
              value={safeAggField}
              onChange={(event) => setAggField(event.target.value)}
            >
              <option value="">{t("query-writer.select-column", "Select column…")}</option>
              {aggregateChoices.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {choice.label}
                </option>
              ))}
            </Select>
            <Button
              size="sm"
              data-testid="qw-add-aggregate"
              disabled={!safeAggField}
              onClick={addAggregate}
            >
              {t("query-writer.action-add", "Add")}
            </Button>
          </div>
          <div className="qw-chips" data-testid="qw-aggregate-chips">
            {value.aggregates.length === 0 ? (
              <span className="cell-sub">
                {t(
                  "query-writer.optional-sum-and-average-need-numeric-columns",
                  "Optional · Sum and average need numeric columns.",
                )}
              </span>
            ) : (
              value.aggregates.map((aggregate, index) => (
                <span
                  className="qw-chip"
                  key={`${aggregate.function}-${aggregate.field}`}
                  data-testid={`qw-aggregate-chip-${aggregateAlias(aggregate)}`}
                >
                  {aggregateAlias(aggregate)}
                  <button
                    type="button"
                    className="qw-chip-remove"
                    aria-label={t(
                      "query-writer.remove-aggregate-aggregate",
                      "Remove aggregate {aggregate}",
                      { aggregate: aggregateAlias(aggregate) },
                    )}
                    onClick={() => removeAggregate(index)}
                  >
                    ×
                  </button>
                </span>
              ))
            )}
          </div>
        </div>
      </div>

        </>
      ) : null}

      {step === 3 ? (
        <>
      <div className="field field--full">
        <span className="field-label">{t("query-writer.filters", "Filters")}</span>
        <div className="field-control">
          {value.filters.map((row, index) => (
            <div className="qw-filter-row" key={index}>
              <Select
                aria-label={t("query-writer.filter-index-column", "Filter {index} column", { index: index + 1 })}
                data-testid={`qw-filter-field-${index}`}
                value={row.field}
                onChange={(event) =>
                  updateFilter(index, { field: event.target.value })
                }
              >
                {selectable.map((column) => (
                  <option key={column.name} value={column.name}>
                    {columnLabel(column)}
                  </option>
                ))}
              </Select>
              <Select
                aria-label={t("query-writer.filter-index-operator", "Filter {index} operator", { index: index + 1 })}
                data-testid={`qw-filter-op-${index}`}
                value={row.operator}
                onChange={(event) =>
                  updateFilter(index, {
                    operator: event.target.value as BuilderFilterRow["operator"],
                  })
                }
              >
                {OPERATOR_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
              {operatorNeedsValue(row.operator) ? (
                <Input
                  aria-label={t("query-writer.filter-index-value", "Filter {index} value", { index: index + 1 })}
                  data-testid={`qw-filter-value-${index}`}
                  placeholder={row.operator === "in_list" ? "A, B, C" : t("common.value", "Value")}
                  value={row.operator === "in_list" ? row.valuesText : row.value}
                  onChange={(event) =>
                    updateFilter(
                      index,
                      row.operator === "in_list"
                        ? { valuesText: event.target.value }
                        : { value: event.target.value },
                    )
                  }
                />
              ) : null}
              <Button
                size="sm"
                variant="text"
                data-testid={`qw-filter-remove-${index}`}
                aria-label={t("query-writer.remove-filter-index", "Remove filter {index}", { index: index + 1 })}
                onClick={() => removeFilter(index)}
              >
                {t("common.action-remove", "Remove")}
              </Button>
            </div>
          ))}
          <Button size="sm" data-testid="qw-add-filter" onClick={addFilter}>
            {t("query-writer.add-filter", "Add filter")}
          </Button>
        </div>
      </div>

        </>
      ) : null}

      {step === 4 ? (
        <>
      <div className="field field--full">
        <span className="field-label">{t("query-writer.sort", "Sort")}</span>
        <div className="field-control">
          <div className="qw-control-row">
            <Select
              aria-label={t("query-writer.sort-column", "Sort column")}
              data-testid="qw-sort-key"
              value={safeSortKey}
              disabled={sortableKeys.length === 0}
              onChange={(event) => setSortKey(event.target.value)}
            >
              <option value="">{t("query-writer.select-output-column", "Select output column…")}</option>
              {sortableKeys.map((key) => (
                <option key={key} value={key}>
                  {key}
                </option>
              ))}
            </Select>
            <Select
              aria-label={t("query-writer.sort-direction", "Sort direction")}
              data-testid="qw-sort-direction"
              value={sortDirection}
              onChange={(event) =>
                setSortDirection(event.target.value === "desc" ? "desc" : "asc")
              }
            >
              <option value="asc">{t("query-writer.ascending", "Ascending")}</option>
              <option value="desc">{t("query-writer.descending", "Descending")}</option>
            </Select>
            <Button
              size="sm"
              data-testid="qw-add-sort"
              disabled={!safeSortKey}
              onClick={addSort}
            >
              {t("query-writer.action-add", "Add")}
            </Button>
          </div>
          <div className="qw-chips" data-testid="qw-sort-chips">
            {value.sort.length === 0 ? (
              <span className="cell-sub">{t("query-writer.optional-order-of-results", "Optional · Order of results.")}</span>
            ) : (
              value.sort.map((item, index) => (
                <span className="qw-chip" key={item.key}>
                  {item.key} {item.direction === "asc" ? t("query-writer.ascending-2", "ascending") : t("query-writer.descending-2", "descending")}
                  <button
                    type="button"
                    className="qw-chip-remove"
                    aria-label={t("query-writer.remove-sort-key", "Remove sort {key}", { key: item.key })}
                    onClick={() => removeSort(index)}
                  >
                    ×
                  </button>
                </span>
              ))
            )}
          </div>
        </div>
      </div>
      {limits && onRowLimitChange ? (
        <Field
          label={t("query-writer.row-limit", "Row limit")}
          htmlFor="qw-row-limit"
          hint={t(
            "query-writer.optional-default-default-limit-max-max-limit-timeout-timeout",
            "Optional · Default {defaultLimit} · Max {maxLimit} · Timeout {timeoutMs} s",
            { defaultLimit: limits.default_limit, maxLimit: limits.max_limit, timeoutMs: Math.round(limits.timeout_ms / 1000) },
          )}
        >
          <Input
            id="qw-row-limit"
            data-testid="qw-row-limit"
            inputMode="numeric"
            placeholder={String(limits.default_limit)}
            value={rowLimit}
            onChange={(event) => onRowLimitChange(event.target.value)}
          />
        </Field>
      ) : null}
        </>
      ) : null}

      {step === 5 ? (
        <div className="field field--full" data-testid="qw-builder-review">
          <span className="field-label">
            {t("query-writer.review-your-report", "Review your report")}
          </span>
          <div className="field-control">
            <p>{summaryText}</p>
            <p className="field-hint">
              {reviewIssue ??
                t(
                  "query-writer.review-ready",
                  "Ready to run. Use Run at the top of the page to see results, Save query to keep this report, and Export to CSV after a run.",
                )}
            </p>
          </div>
        </div>
      ) : null}
    </div>
    {stepError ? (
      <div className="error-state" role="alert" data-testid="qw-step-error">
        {stepError}
      </div>
    ) : null}
    <div className="qw-control-row">
      <Button data-testid="qw-step-back" disabled={step === 1} onClick={goBack}>
        {t("query-writer.action-back", "Back")}
      </Button>
      {step < 5 ? (
        <Button data-testid="qw-step-continue" onClick={continueStep}>
          {t("query-writer.action-continue", "Continue")}
        </Button>
      ) : null}
    </div>
    </>
  );
}
