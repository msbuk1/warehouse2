import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  AGGREGATE_OPTIONS,
  OPERATOR_OPTIONS,
  viewCubeFor,
  type AggregateFunction,
  type BuilderSort,
  type QueryColumnOut,
  type QueryViewOut,
} from "./api";
import {
  aggregateAlias,
  builderOutputKeys,
  cleanSort,
  emptyBuilderState,
  operatorNeedsValue,
  type BuilderFilterRow,
  type BuilderState,
} from "./builder";

export interface BuilderPanelProps {
  views: QueryViewOut[];
  value: BuilderState;
  onChange: (next: BuilderState) => void;
}

function columnLabel(column: QueryColumnOut): string {
  return `${column.name} (${column.category.toUpperCase()}${column.is_key ? " · ID" : ""})`;
}

/**
 * Single-view visual builder (feature 22, QRY-02): pick a pre-joined
 * reporting cube, then fields or group-by + aggregates, filters and sort.
 * Only columns the server metadata allows for each slot are offered (JSONB
 * and ID/key columns are excluded from builder slots by default; sum/avg
 * only offer numeric columns). Values stay strings and are bound as
 * parameters by the server compiler.
 */
export function BuilderPanel({ views, value, onChange }: BuilderPanelProps) {
  const currentView = views.find((item) => item.name === value.view) ?? views[0];
  const currentCube = viewCubeFor(currentView?.name ?? value.view);
  const columns = currentView?.columns ?? [];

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
    aggregateChoices.push({ value: "*", label: "* (ALL ROWS)" });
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

  return (
    <div className="form-grid qw-builder">
      <Field
        label="REPORTING CUBE"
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
        <span className="field-label">ID COLUMNS</span>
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
            <span>SHOW ID COLUMNS</span>
          </label>
        </div>
        <p className="field-hint" id="qw-show-ids-hint">
          IDS ARE FOR RAW SQL JOINS · HIDDEN FROM SELECTORS UNLESS USED BY THIS
          QUERY.
        </p>
      </div>

      <div className="field field--full">
        <span className="field-label">FIELDS</span>
        <div className="field-control">
          <div className="qw-control-row">
            <Select
              aria-label="Add field column"
              data-testid="qw-field-select"
              value={safeFieldPick}
              disabled={value.groupBy.length > 0}
              onChange={(event) => setFieldPick(event.target.value)}
            >
              <option value="">SELECT COLUMN…</option>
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
              [ ADD ]
            </Button>
          </div>
          <div className="qw-chips" data-testid="qw-field-chips">
            {value.fields.length === 0 ? (
              <span className="cell-sub">
                {value.groupBy.length > 0
                  ? "FIELDS COME FROM GROUP BY WHEN GROUPING."
                  : "PLAIN OUTPUT COLUMNS."}
              </span>
            ) : (
              value.fields.map((name) => (
                <span className="qw-chip" key={name} data-testid={`qw-field-chip-${name}`}>
                  {name}
                  <button
                    type="button"
                    className="qw-chip-remove"
                    aria-label={`Remove field ${name}`}
                    onClick={() => removeField(name)}
                  >
                    [ X ]
                  </button>
                </span>
              ))
            )}
          </div>
        </div>
      </div>

      <div className="field field--full">
        <span className="field-label">GROUP BY</span>
        <div className="field-control">
          <div className="qw-control-row">
            <Select
              aria-label="Add group by column"
              data-testid="qw-group-select"
              value={safeGroupPick}
              onChange={(event) => setGroupPick(event.target.value)}
            >
              <option value="">SELECT COLUMN…</option>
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
              [ ADD ]
            </Button>
          </div>
          <div className="qw-chips" data-testid="qw-group-chips">
            {value.groupBy.length === 0 ? (
              <span className="cell-sub">OPTIONAL · ONE ROW PER GROUP.</span>
            ) : (
              value.groupBy.map((name) => (
                <span className="qw-chip" key={name} data-testid={`qw-group-chip-${name}`}>
                  {name}
                  <button
                    type="button"
                    className="qw-chip-remove"
                    aria-label={`Remove group ${name}`}
                    onClick={() => removeGroup(name)}
                  >
                    [ X ]
                  </button>
                </span>
              ))
            )}
          </div>
        </div>
      </div>

      <div className="field field--full">
        <span className="field-label">AGGREGATES</span>
        <div className="field-control">
          <div className="qw-control-row">
            <Select
              aria-label="Aggregate function"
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
              aria-label="Aggregate column"
              data-testid="qw-aggregate-field"
              value={safeAggField}
              onChange={(event) => setAggField(event.target.value)}
            >
              <option value="">SELECT COLUMN…</option>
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
              [ ADD ]
            </Button>
          </div>
          <div className="qw-chips" data-testid="qw-aggregate-chips">
            {value.aggregates.length === 0 ? (
              <span className="cell-sub">
                OPTIONAL · SUM / AVG NEED NUMERIC COLUMNS.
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
                    aria-label={`Remove aggregate ${aggregateAlias(aggregate)}`}
                    onClick={() => removeAggregate(index)}
                  >
                    [ X ]
                  </button>
                </span>
              ))
            )}
          </div>
        </div>
      </div>

      <div className="field field--full">
        <span className="field-label">FILTERS</span>
        <div className="field-control">
          {value.filters.map((row, index) => (
            <div className="qw-filter-row" key={index}>
              <Select
                aria-label={`Filter ${index + 1} column`}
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
                aria-label={`Filter ${index + 1} operator`}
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
                  aria-label={`Filter ${index + 1} value`}
                  data-testid={`qw-filter-value-${index}`}
                  placeholder={row.operator === "in_list" ? "A, B, C" : "VALUE"}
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
                aria-label={`Remove filter ${index + 1}`}
                onClick={() => removeFilter(index)}
              >
                [ REMOVE ]
              </Button>
            </div>
          ))}
          <Button size="sm" data-testid="qw-add-filter" onClick={addFilter}>
            [ ADD FILTER ]
          </Button>
        </div>
      </div>

      <div className="field field--full">
        <span className="field-label">SORT</span>
        <div className="field-control">
          <div className="qw-control-row">
            <Select
              aria-label="Sort column"
              data-testid="qw-sort-key"
              value={safeSortKey}
              disabled={sortableKeys.length === 0}
              onChange={(event) => setSortKey(event.target.value)}
            >
              <option value="">SELECT OUTPUT COLUMN…</option>
              {sortableKeys.map((key) => (
                <option key={key} value={key}>
                  {key}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Sort direction"
              data-testid="qw-sort-direction"
              value={sortDirection}
              onChange={(event) =>
                setSortDirection(event.target.value === "desc" ? "desc" : "asc")
              }
            >
              <option value="asc">ASC</option>
              <option value="desc">DESC</option>
            </Select>
            <Button
              size="sm"
              data-testid="qw-add-sort"
              disabled={!safeSortKey}
              onClick={addSort}
            >
              [ ADD ]
            </Button>
          </div>
          <div className="qw-chips" data-testid="qw-sort-chips">
            {value.sort.length === 0 ? (
              <span className="cell-sub">OPTIONAL · ORDER OF RESULTS.</span>
            ) : (
              value.sort.map((item, index) => (
                <span className="qw-chip" key={item.key}>
                  {item.key} {item.direction.toUpperCase()}
                  <button
                    type="button"
                    className="qw-chip-remove"
                    aria-label={`Remove sort ${item.key}`}
                    onClick={() => removeSort(index)}
                  >
                    [ X ]
                  </button>
                </span>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
