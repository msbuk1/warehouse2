import { useQuery } from "@tanstack/react-query";

import { Select } from "@/components/ui/select";
import {
  dimensionsQueryOptions,
  dimensionValuesQueryOptions,
} from "@/features/ledger/queries";
import { t } from "@/lib/labels";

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
        <label htmlFor={`${idPrefix}-dimension`}>{t("reporting.dimension", "Dimension")}</label>
        <Select
          id={`${idPrefix}-dimension`}
          value={dimensionId}
          onChange={(event) => {
            onDimensionChange(event.target.value);
            onModeChange("");
            onValueChange("");
          }}
        >
          <option value="">{t("common.none", "None")}</option>
          {dimensions.map((dimension) => (
            <option key={dimension.id} value={dimension.id}>
              {dimension.code} · {dimension.name}
            </option>
          ))}
        </Select>
      </div>
      <div className="filter-field">
        <label htmlFor={`${idPrefix}-dimension-mode`}>{t("reporting.dimension-mode", "Dimension mode")}</label>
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
          <option value="group">{t("reporting.group-by", "Group by")}</option>
          <option value="filter">{t("reporting.filter-to-value", "Filter to value")}</option>
        </Select>
      </div>
      {mode === "filter" ? (
        <div className="filter-field">
          <label htmlFor={`${idPrefix}-dimension-value`}>{t("reporting.dimension-value", "Dimension value")}</label>
          <Select
            id={`${idPrefix}-dimension-value`}
            value={valueId}
            disabled={!dimensionId || valuesQuery.isPending}
            onChange={(event) => onValueChange(event.target.value)}
          >
            <option value="">{t("reporting.all-values", "All values")}</option>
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
