import { useId, useMemo, useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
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
        throw new Error("NO MASTER RECORD SELECTED.");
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
      showToast("DIMENSION DEFAULTS SAVED.");
    },
    onError: (error) => {
      setSaved(false);
      setPanelError(
        apiErrorMessage(error, "THE DIMENSION DEFAULTS COULD NOT BE SAVED."),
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
        <h2 id={headingId}>DEFAULT DIMENSIONS</h2>
        <span className="panel-meta">MASTER DEFAULTS</span>
      </div>
      {!ownerId ? (
        <div className="panel-body">
          <div className="empty-state" data-testid="dimension-defaults-save-first">
            <strong>SAVE FIRST</strong>
            DIMENSION DEFAULTS BECOME AVAILABLE ONCE THIS RECORD EXISTS.
          </div>
        </div>
      ) : loadError ? (
        <div className="panel-body">
          <div className="error-state" role="alert">
            [!]{" "}
            {apiErrorMessage(loadError, "THE DIMENSION DEFAULTS COULD NOT BE LOADED.")}
          </div>
          <div className="form-actions">
            <Button
              type="button"
              onClick={() => {
                void dimensionsQuery.refetch();
                void defaultsQuery.refetch();
              }}
            >
              [ RETRY ]
            </Button>
          </div>
        </div>
      ) : loading ? (
        <div className="panel-body">
          <p className="cell-sub">LOADING DIMENSIONS ...</p>
        </div>
      ) : activeDimensions.length === 0 ? (
        <div className="panel-body">
          <div className="empty-state">
            <strong>NO ACTIVE DIMENSIONS</strong>
            ADD A DIMENSION IN FINANCE TO SET DEFAULTS HERE.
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
                [!] {panelError}
              </div>
            </div>
          ) : null}
          {!canEdit ? (
            <div className="panel-body">
              <p className="cell-sub">
                READ ONLY · EDIT PERMISSION REQUIRED TO CHANGE DIMENSION
                DEFAULTS.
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
                      : `REQUIRED: ${dimension.required_for}`
                  }
                >
                  <Select
                    id={selectId}
                    aria-label={`Default ${dimension.name} (${dimension.code})`}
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
                    <option value="">NOT SET</option>
                    {currentInactive ? (
                      <option value={currentInactive.id}>
                        {currentInactive.code} · {currentInactive.name} (INACTIVE)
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
                  {save.isPending ? "[ SAVING ... ]" : "[ SAVE DEFAULTS ]"}
                </Button>
              ) : null}
              {saved ? (
                <span className="cell-sub" data-testid="dimension-defaults-saved">
                  DIMENSION DEFAULTS SAVED.
                </span>
              ) : null}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
