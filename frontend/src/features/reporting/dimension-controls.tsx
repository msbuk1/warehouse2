import { useQuery } from "@tanstack/react-query";

import { Select } from "@/components/ui/select";
import {
  dimensionsQueryOptions,
  dimensionValuesQueryOptions,
} from "@/features/ledger/queries";

export interface DimensionControlsProps {
  dimensionId: string;
  /** "" (none) | "group" | "filter" */
  mode: string;
  valueId: string;
  idPrefix: string;
  onDimensionChange: (dimensionId: string) => void;
  onModeChange: (mode: string) => void;
  onValueChange: (valueId: string) => void;
}

/**
 * Dimension selector for the GL reports: registry dimension, then
 * group-by or filter-to-value mode, then the value when filtering.
 * Values come from the same dimensions endpoints the ledger screens use.
 */
export function DimensionControls({
  dimensionId,
  mode,
  valueId,
  idPrefix,
  onDimensionChange,
  onModeChange,
  onValueChange,
}: DimensionControlsProps) {
  const dimensionsQuery = useQuery(
    dimensionsQueryOptions({ pageSize: 100 }),
  );
  const valuesQuery = useQuery(
    dimensionValuesQueryOptions(dimensionId),
  );
  const dimensions = dimensionsQuery.data?.data ?? [];
  const values = valuesQuery.data?.data ?? [];

  return (
    <>
      <div className="filter-field">
        <label htmlFor={`${idPrefix}-dimension`}>DIMENSION</label>
        <Select
          id={`${idPrefix}-dimension`}
          value={dimensionId}
          onChange={(event) => {
            onDimensionChange(event.target.value);
            onModeChange("");
            onValueChange("");
          }}
        >
          <option value="">NONE</option>
          {dimensions.map((dimension) => (
            <option key={dimension.id} value={dimension.id}>
              {dimension.code} · {dimension.name}
            </option>
          ))}
        </Select>
      </div>
      <div className="filter-field">
        <label htmlFor={`${idPrefix}-dimension-mode`}>DIMENSION MODE</label>
        <Select
          id={`${idPrefix}-dimension-mode`}
          value={mode}
          disabled={!dimensionId}
          onChange={(event) => {
            onModeChange(event.target.value);
            onValueChange("");
          }}
        >
          <option value="">—</option>
          <option value="group">GROUP BY</option>
          <option value="filter">FILTER TO VALUE</option>
        </Select>
      </div>
      {mode === "filter" ? (
        <div className="filter-field">
          <label htmlFor={`${idPrefix}-dimension-value`}>DIMENSION VALUE</label>
          <Select
            id={`${idPrefix}-dimension-value`}
            value={valueId}
            disabled={!dimensionId || valuesQuery.isPending}
            onChange={(event) => onValueChange(event.target.value)}
          >
            <option value="">ALL VALUES</option>
            {values.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.code} · {entry.name}
              </option>
            ))}
          </Select>
        </div>
      ) : null}
    </>
  );
}
