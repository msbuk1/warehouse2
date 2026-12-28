import { useId, useMemo, useState } from "react";
import { X } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Field } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import {
  isValidUnsignedDecimal,
  normalizeDecimalText,
} from "@/features/ledger/format";
import { productsQueryOptions, warehousesQueryOptions } from "@/features/master-data/queries";
import type { ForecastOut, ForecastPeriodType, ForecastSource } from "./api";
import {
  FORECAST_SOURCE_OPTIONS,
  periodStartError,
  periodStopError,
} from "./constants";
import { apiErrorMessage } from "./errors";
import {
  productLabel,
  productPickerColumns,
  warehouseLabel,
  warehousePickerColumns,
} from "./pickers";
import {
  forecastRangeAndInvalidate,
  updateForecastAndInvalidate,
  upsertForecastAndInvalidate,
} from "./queries";

/**
 * Number of periods a forecast range covers: MONTH counts month starts from
 * start to stop inclusive; WEEK counts (days / 7) + 1. Null when either date
 * is missing, misaligned or the stop is before the start.
 */
function rangePeriodCount(
  periodType: ForecastPeriodType,
  startDate: string,
  stopDate: string,
): number | null {
  if (
    periodStartError(periodType, startDate) !== null ||
    periodStopError(periodType, stopDate, startDate) !== null
  ) {
    return null;
  }
  const [startYear = 0, startMonth = 0, startDay = 0] = startDate
    .split("-")
    .map(Number);
  const [stopYear = 0, stopMonth = 0, stopDay = 0] = stopDate
    .split("-")
    .map(Number);
  if (periodType === "MONTH") {
    return (stopYear - startYear) * 12 + (stopMonth - startMonth) + 1;
  }
  const days = Math.round(
    (Date.UTC(stopYear, stopMonth - 1, stopDay) -
      Date.UTC(startYear, startMonth - 1, startDay)) /
      86_400_000,
  );
  return Math.round(days / 7) + 1;
}

export interface ForecastDialogProps {
  open: boolean;
  /** Null opens a create (upsert); a row opens an edit (PATCH by version, or a range when the stop extends it). */
  forecast: ForecastOut | null;
  onClose: () => void;
  onSaved: () => void;
}

interface Draft {
  productId: string;
  warehouseId: string;
  periodType: ForecastPeriodType;
  periodStart: string;
  periodStop: string;
  quantity: string;
  confidence: string;
  source: ForecastSource;
}

export function ForecastDialog({ open, onClose, ...props }: ForecastDialogProps) {
  const titleId = useId();
  return (
    <Dialog open={open} onClose={onClose} aria-labelledby={titleId}>
      {open ? (
        <ForecastDialogBody {...props} titleId={titleId} onClose={onClose} />
      ) : null}
    </Dialog>
  );
}

function ForecastDialogBody({
  forecast,
  onClose,
  onSaved,
  titleId,
}: Omit<ForecastDialogProps, "open"> & { titleId: string }) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = forecast !== null;
  const [draft, setDraft] = useState<Draft>(() => ({
    productId: forecast?.product_id ?? "",
    warehouseId: forecast?.warehouse_id ?? "",
    periodType: forecast?.period_type ?? "MONTH",
    periodStart: forecast?.period_start ?? "",
    periodStop: forecast?.period_start ?? "",
    quantity: forecast?.quantity ?? "",
    confidence:
      forecast?.confidence === null || forecast?.confidence === undefined
        ? ""
        : String(forecast.confidence),
    source: forecast?.source ?? "MANUAL",
  }));
  const [errors, setErrors] = useState<Partial<Record<keyof Draft, string>>>(
    {},
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [productPickerOpen, setProductPickerOpen] = useState(false);
  const [warehousePickerOpen, setWarehousePickerOpen] = useState(false);

  const productsQuery = useQuery(productsQueryOptions({ pageSize: 100 }));
  const warehousesQuery = useQuery(warehousesQueryOptions({ pageSize: 100 }));
  const products = useMemo(
    () => productsQuery.data?.data ?? [],
    [productsQuery.data?.data],
  );
  const warehouses = useMemo(
    () => warehousesQuery.data?.data ?? [],
    [warehousesQuery.data?.data],
  );
  const selectedProduct = useMemo(
    () => products.find((row) => row.id === draft.productId),
    [products, draft.productId],
  );
  const selectedWarehouse = useMemo(
    () => warehouses.find((row) => row.id === draft.warehouseId),
    [warehouses, draft.warehouseId],
  );

  const patch = (next: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...next }));
    setErrors((current) => {
      const cleared = { ...current };
      for (const key of Object.keys(next) as Array<keyof Draft>) {
        delete cleared[key];
      }
      if ("periodStart" in next || "periodStop" in next) {
        delete cleared.periodStart;
        delete cleared.periodStop;
      }
      return cleared;
    });
    setFormError(null);
  };

  const periodStart = draft.periodStart.trim();
  // An empty stop means the same date as the start: a single-period forecast.
  const effectiveStop = draft.periodStop.trim() || periodStart;
  const periodCount = rangePeriodCount(draft.periodType, periodStart, effectiveStop);
  const quantityHint =
    periodCount === null
      ? "TOTAL FOR THE RANGE · IN THE PRODUCT UNIT OF MEASURE"
      : `TOTAL FOR THE RANGE · SPLITS ACROSS ${periodCount} ${
          periodCount === 1 ? "PERIOD" : "PERIODS"
        } · IN THE PRODUCT UNIT OF MEASURE`;

  const validate = (): boolean => {
    const nextErrors: Partial<Record<keyof Draft, string>> = {};
    if (!draft.productId) {
      nextErrors.productId = "PRODUCT IS REQUIRED";
    }
    if (!draft.warehouseId) {
      nextErrors.warehouseId = "WAREHOUSE IS REQUIRED";
    }
    const periodError = periodStartError(draft.periodType, draft.periodStart);
    if (periodError) {
      nextErrors.periodStart = periodError;
    }
    const stopError = periodStopError(
      draft.periodType,
      effectiveStop,
      draft.periodStart,
    );
    if (stopError) {
      nextErrors.periodStop = stopError;
    }
    const quantity = normalizeDecimalText(draft.quantity);
    if (!isValidUnsignedDecimal(quantity, 4)) {
      nextErrors.quantity = "QUANTITY MUST BE A NUMBER WITH AT MOST 4 DECIMALS";
    }
    const confidence = draft.confidence.trim();
    if (confidence !== "") {
      const parsed = Number(confidence);
      if (
        !/^\d+$/.test(confidence) ||
        !Number.isInteger(parsed) ||
        parsed < 0 ||
        parsed > 100
      ) {
        nextErrors.confidence = "CONFIDENCE MUST BE 0-100 OR BLANK";
      }
    }
    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const save = async () => {
    if (saving || !validate()) {
      return;
    }
    setSaving(true);
    setFormError(null);
    const quantity = normalizeDecimalText(draft.quantity);
    const confidenceText = draft.confidence.trim();
    const confidence =
      confidenceText === "" ? null : Number(confidenceText);
    try {
      if (effectiveStop === periodStart) {
        if (editing && forecast) {
          await updateForecastAndInvalidate(
            queryClient,
            forecast.id,
            { quantity, confidence, source: draft.source },
            forecast.version,
          );
          showToast("FORECAST UPDATED.");
        } else {
          await upsertForecastAndInvalidate(queryClient, {
            product_id: draft.productId,
            warehouse_id: draft.warehouseId,
            period_type: draft.periodType,
            period_start: periodStart,
            quantity,
            confidence,
            source: draft.source,
          });
          showToast("FORECAST SAVED.");
        }
      } else {
        await forecastRangeAndInvalidate(queryClient, {
          product_id: draft.productId,
          warehouse_id: draft.warehouseId,
          period_type: draft.periodType,
          period_start: periodStart,
          period_stop: effectiveStop,
          quantity,
          confidence,
          source: draft.source,
        });
        showToast("FORECAST SAVED.");
      }
      onSaved();
      onClose();
    } catch (error) {
      setFormError(
        apiErrorMessage(error, "THE FORECAST COULD NOT BE SAVED."),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="dialog-head">
        <div className="dialog-head-main">
          <span className="dialog-eyebrow">{editing ? "EDIT" : "NEW"}</span>
          <h2 id={titleId} className="dialog-title">
            {editing ? "EDIT FORECAST" : "NEW FORECAST"}
          </h2>
          <p className="dialog-sub">
            {editing
              ? "PRODUCT, WAREHOUSE, PERIOD TYPE AND PERIOD START ARE FIXED ON EDIT; PERIOD STOP, QUANTITY, CONFIDENCE AND SOURCE CHANGE."
              : "SAVING CREATES OR REPLACES THE FORECAST FOR THIS PRODUCT, WAREHOUSE AND PERIOD."}
          </p>
        </div>
        <IconButton
          label="Close forecast dialog"
          size="sm"
          onClick={onClose}
          disabled={saving}
        >
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div className="dialog-body">
        {formError ? (
          <div className="error-state" role="alert" data-testid="forecast-dialog-error">
            [!] {formError}
          </div>
        ) : null}
        <div className="form-grid">
          <LookupField
            id="forecast-dialog-product"
            label="PRODUCT"
            required
            value={selectedProduct ? productLabel(selectedProduct) : draft.productId}
            placeholder="SELECT PRODUCT"
            disabled={editing || saving}
            error={errors.productId}
            hint={editing ? "FIXED ON EDIT" : undefined}
            onBrowse={() => setProductPickerOpen(true)}
            onClear={
              editing
                ? undefined
                : draft.productId
                  ? () => patch({ productId: "" })
                  : undefined
            }
            browseLabel="Browse products"
            testId="forecast-dialog-product-display"
          />
          <LookupField
            id="forecast-dialog-warehouse"
            label="WAREHOUSE"
            required
            value={
              selectedWarehouse ? warehouseLabel(selectedWarehouse) : draft.warehouseId
            }
            placeholder="SELECT WAREHOUSE"
            disabled={editing || saving}
            error={errors.warehouseId}
            hint={editing ? "FIXED ON EDIT" : undefined}
            onBrowse={() => setWarehousePickerOpen(true)}
            onClear={
              editing
                ? undefined
                : draft.warehouseId
                  ? () => patch({ warehouseId: "" })
                  : undefined
            }
            browseLabel="Browse warehouses"
            testId="forecast-dialog-warehouse-display"
          />
          <Field
            label="PERIOD TYPE"
            htmlFor="forecast-dialog-period-type"
            required
            hint={editing ? "FIXED ON EDIT" : undefined}
          >
            <Select
              id="forecast-dialog-period-type"
              aria-label="Forecast period type"
              value={draft.periodType}
              disabled={editing || saving}
              onChange={(event) =>
                patch({ periodType: event.target.value as ForecastPeriodType })
              }
            >
              <option value="MONTH">MONTH</option>
              <option value="WEEK">WEEK</option>
            </Select>
          </Field>
          <Field
            label="PERIOD START"
            htmlFor="forecast-dialog-period-start"
            required
            error={errors.periodStart}
            hint={
              editing
                ? "FIXED ON EDIT"
                : draft.periodType === "MONTH"
                  ? "MONTH PERIODS START ON DAY 01"
                  : "WEEK PERIODS START ON A MONDAY"
            }
          >
            <Input
              id="forecast-dialog-period-start"
              aria-label="Forecast period start"
              type="date"
              value={draft.periodStart}
              disabled={editing || saving}
              onChange={(event) => patch({ periodStart: event.target.value })}
            />
          </Field>
          <Field
            label="PERIOD STOP"
            htmlFor="forecast-dialog-period-stop"
            error={errors.periodStop}
            hint="EMPTY = SAME AS START DATE"
          >
            <Input
              id="forecast-dialog-period-stop"
              aria-label="Forecast period stop"
              type="date"
              value={draft.periodStop}
              disabled={saving}
              onChange={(event) => patch({ periodStop: event.target.value })}
            />
          </Field>
          <Field
            label="TOTAL QUANTITY"
            htmlFor="forecast-dialog-quantity"
            required
            error={errors.quantity}
            hint={quantityHint}
          >
            <Input
              id="forecast-dialog-quantity"
              aria-label="Forecast quantity"
              inputMode="decimal"
              style={{ textAlign: "right" }}
              autoComplete="off"
              placeholder="0"
              value={draft.quantity}
              disabled={saving}
              onChange={(event) => patch({ quantity: event.target.value })}
            />
          </Field>
          <Field
            label="CONFIDENCE %"
            htmlFor="forecast-dialog-confidence"
            error={errors.confidence}
            hint="OPTIONAL · 0-100"
          >
            <Input
              id="forecast-dialog-confidence"
              aria-label="Forecast confidence"
              inputMode="numeric"
              style={{ textAlign: "right" }}
              autoComplete="off"
              placeholder="BLANK = NONE"
              value={draft.confidence}
              disabled={saving}
              onChange={(event) => patch({ confidence: event.target.value })}
            />
          </Field>
          <Field label="SOURCE" htmlFor="forecast-dialog-source" required>
            <Select
              id="forecast-dialog-source"
              aria-label="Forecast source"
              value={draft.source}
              disabled={saving}
              onChange={(event) =>
                patch({ source: event.target.value as ForecastSource })
              }
            >
              {FORECAST_SOURCE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </div>
      <div className="dialog-foot">
        <Button onClick={onClose} disabled={saving}>
          [ CANCEL ]
        </Button>
        <Button variant="primary" disabled={saving} onClick={() => void save()}>
          {saving ? "[ SAVING ... ]" : "[ SAVE FORECAST ]"}
        </Button>
      </div>
      <EntityPicker
        open={productPickerOpen}
        title="SELECT PRODUCT"
        searchLabel="Search products"
        searchPlaceholder="SEARCH SKU OR DESCRIPTION"
        caption="Products for a demand forecast."
        records={products}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.sku} ${row.description}`}
        columns={productPickerColumns}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError
            ? apiErrorMessage(productsQuery.error, "THE PRODUCT LIST COULD NOT BE LOADED.")
            : undefined
        }
        onSelect={(row) => patch({ productId: row.id })}
        onClose={() => setProductPickerOpen(false)}
      />
      <EntityPicker
        open={warehousePickerOpen}
        title="SELECT WAREHOUSE"
        searchLabel="Search warehouses"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Warehouses for a demand forecast."
        records={warehouses}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={warehousePickerColumns}
        loading={warehousesQuery.isPending}
        error={
          warehousesQuery.isError
            ? apiErrorMessage(warehousesQuery.error, "THE WAREHOUSE LIST COULD NOT BE LOADED.")
            : undefined
        }
        onSelect={(row) => patch({ warehouseId: row.id })}
        onClose={() => setWarehousePickerOpen(false)}
      />
    </>
  );
}
