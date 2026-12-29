import { useId, useMemo, useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { t } from "@/lib/labels";
import { requiredForLabel } from "./constants";
import type { DimensionOut, DimensionOwnerType } from "./api";
import { apiErrorMessage } from "./errors";
import {
  dimensionDefaultsQueryOptions,
  dimensionsQueryOptions,
  dimensionValuesQueryOptions,
  saveDimensionDefaultsAndInvalidate,
} from "./queries";

export interface DimensionDefaultsPanelProps {
  ownerType: DimensionOwnerType;
  /** The master record this panel is mounted on (edit screens). */
  ownerId?: string;
  /** The owning domain's edit permission; gates the SAVE action. */
  canEdit: boolean;
  /** Section ordinal in the host form, e.g. "07". */
  ordinal?: string;
}

/**
 * Master-record dimension defaults (DIM-05): one picker per active
 * dimension, saved with a single PUT. A blank picker clears that
 * dimension's default (value_id null). Like the posting-accounts panel,
 * a create screen (no owner id yet) shows the SAVE FIRST hint instead of
 * fetching.
 */
export function DimensionDefaultsPanel({
  ownerType,
  ownerId,
  canEdit,
  ordinal,
}: DimensionDefaultsPanelProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const headingId = useId();
  const [panelError, setPanelError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [selections, setSelections] = useState<Record<string, string>>({});

  const dimensionsQuery = useQuery({
    ...dimensionsQueryOptions(),
    enabled: Boolean(ownerId),
  });
  const defaultsQuery = useQuery({
    ...dimensionDefaultsQueryOptions(ownerType, ownerId ?? ""),
    enabled: Boolean(ownerId),
  });

  const activeDimensions: DimensionOut[] = useMemo(
    () =>
      (dimensionsQuery.data?.data ?? []).filter((row) => row.is_active),
    [dimensionsQuery.data?.data],
  );

  const valuesQueries = useQueries({
    queries: activeDimensions.map((dimension) =>
      dimensionValuesQueryOptions(dimension.id),
    ),
  });
  const valuesByDimension = useMemo(() => {
    const map = new Map<string, { id: string; code: string; name: string; is_active: boolean }[]>();
    activeDimensions.forEach((dimension, index) => {
      map.set(
        dimension.id,
        (valuesQueries[index]?.data?.data ?? []).map((row) => ({
          id: row.id,
          code: row.code,
          name: row.name,
          is_active: row.is_active,
        })),
      );
    });
    return map;
  }, [activeDimensions, valuesQueries]);

  // Initialise the pickers from the saved defaults (and re-sync after a save
  // refetch) without clobbering edits the user is in the middle of making:
  // adjust state during render when the loaded defaults change (the React
  // "adjusting state when a value changes" pattern).
  const defaultsFingerprint = defaultsQuery.data
    ? JSON.stringify(defaultsQuery.data.defaults)
    : null;
  const [syncedDefaults, setSyncedDefaults] = useState<string | null>(null);
  if (defaultsFingerprint !== null && syncedDefaults !== defaultsFingerprint) {
    const next: Record<string, string> = {};
    for (const entry of defaultsQuery.data?.defaults ?? []) {
      next[entry.dimension_id] = entry.value_id ?? "";
    }
    setSelections(next);
    setSyncedDefaults(defaultsFingerprint);
  }

  const save = useMutation({
    mutationFn: () => {
      if (!ownerId) {
        throw new Error(t("ledger.no-master-record-selected", "No master record selected."));
      }
      return saveDimensionDefaultsAndInvalidate(queryClient, {
        owner_type: ownerType,
        owner_id: ownerId,
        defaults: activeDimensions.map((dimension) => ({
          dimension_id: dimension.id,
          value_id: selections[dimension.id] || null,
        })),
      });
    },
    onSuccess: () => {
      setPanelError(null);
      setSaved(true);
      showToast(t("ledger.dimension-defaults-saved", "Dimension defaults saved."));
    },
    onError: (error) => {
      setSaved(false);
      setPanelError(
        apiErrorMessage(error, t(
          "ledger.the-dimension-defaults-could-not-be-saved",
          "The dimension defaults could not be saved.",
        )),
      );
    },
  });

  const loadError = dimensionsQuery.isError
    ? dimensionsQuery.error
    : defaultsQuery.isError
      ? defaultsQuery.error
      : null;
  const loading =
    Boolean(ownerId) &&
    !loadError &&
    (dimensionsQuery.isPending || defaultsQuery.isPending);

  return (
    <section
      className="form-section"
      aria-labelledby={headingId}
      data-testid="dimension-defaults-panel"
    >
      <div className="form-section-head">
        {ordinal ? <span className="ordinal">{ordinal}</span> : null}
        <h2 id={headingId}>{t("ledger.default-dimensions", "Default dimensions")}</h2>
        <span className="panel-meta">{t("ledger.master-defaults", "Master defaults")}</span>
      </div>
      {!ownerId ? (
        <div className="panel-body">
          <div className="empty-state" data-testid="dimension-defaults-save-first">
            <strong>{t("ledger.save-first", "Save first")}</strong>
            {t(
              "ledger.dimension-defaults-become-available-once-this-record",
              "Dimension defaults become available once this record exists.",
            )}
          </div>
        </div>
      ) : loadError ? (
        <div className="panel-body">
          <div className="error-state" role="alert">
            {apiErrorMessage(loadError, t(
              "ledger.the-dimension-defaults-could-not-be-loaded",
              "The dimension defaults could not be loaded.",
            ))}
          </div>
          <div className="form-actions">
            <Button
              type="button"
              onClick={() => {
                void dimensionsQuery.refetch();
                void defaultsQuery.refetch();
              }}
            >
              {t("common.action-retry", "Retry")}
            </Button>
          </div>
        </div>
      ) : loading ? (
        <div className="panel-body">
          <p className="cell-sub">{t("ledger.loading-dimensions-2", "Loading dimensions…")}</p>
        </div>
      ) : activeDimensions.length === 0 ? (
        <div className="panel-body">
          <div className="empty-state">
            <strong>{t("ledger.no-active-dimensions", "No active dimensions")}</strong>
            {t(
              "ledger.add-a-dimension-in-finance-to-set",
              "Add a dimension in finance to set defaults here.",
            )}
          </div>
        </div>
      ) : (
        <>
          {panelError ? (
            <div className="panel-body">
              <div
                className="error-state"
                role="alert"
                data-testid="dimension-defaults-error"
              >
                {panelError}
              </div>
            </div>
          ) : null}
          {!canEdit ? (
            <div className="panel-body">
              <p className="cell-sub">
                {t(
                  "ledger.read-only-edit-permission-required-to-change",
                  "Read only · Edit permission required to change dimension defaults.",
                )}
              </p>
            </div>
          ) : null}
          <div className="form-grid">
            {activeDimensions.map((dimension) => {
              const values = valuesByDimension.get(dimension.id) ?? [];
              const activeValues = values.filter((row) => row.is_active);
              const current = selections[dimension.id] ?? "";
              const currentInactive = current
                ? values.find((row) => row.id === current && !row.is_active)
                : undefined;
              const selectId = `dimension-default-${ownerType}-${dimension.code}`;
              return (
                <Field
                  key={dimension.id}
                  label={`${dimension.code} — ${dimension.name}`}
                  htmlFor={selectId}
                  hint={
                    dimension.required_for === "NONE"
                      ? undefined
                      : t(
                        "ledger.required-for-required-for",
                        "Required for: {requiredFor}",
                        { requiredFor: requiredForLabel(dimension.required_for).toLowerCase() },
                      )
                  }
                >
                  <Select
                    id={selectId}
                    aria-label={t(
                      "ledger.default-dimension-dimension2",
                      "Default {dimension} ({dimension2})",
                      { dimension: dimension.name, dimension2: dimension.code },
                    )}
                    disabled={!canEdit || save.isPending}
                    value={current}
                    onChange={(event) => {
                      setSaved(false);
                      setSelections((existing) => ({
                        ...existing,
                        [dimension.id]: event.target.value,
                      }));
                    }}
                  >
                    <option value="">{t("common.not-set", "Not set")}</option>
                    {currentInactive ? (
                      <option value={currentInactive.id}>
                        {currentInactive.code} · {t(
                          "ledger.current-inactive-inactive",
                          "{currentInactive} (inactive)",
                          { currentInactive: currentInactive.name },
                        )}
                      </option>
                    ) : null}
                    {activeValues.map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.code} · {row.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              );
            })}
          </div>
          <div className="panel-body">
            <div className="form-actions">
              {canEdit ? (
                <Button
                  type="button"
                  variant="primary"
                  disabled={save.isPending}
                  onClick={() => {
                    setPanelError(null);
                    setSaved(false);
                    save.mutate();
                  }}
                >
                  {save.isPending ? t("common.action-saving", "Saving…") : t("ledger.save-defaults", "Save defaults")}
                </Button>
              ) : null}
              {saved ? (
                <span className="cell-sub" data-testid="dimension-defaults-saved">
                  {t("ledger.dimension-defaults-saved", "Dimension defaults saved.")}
                </span>
              ) : null}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
