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
import { t, tn } from "@/lib/labels";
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
      ? t(
        "planning.total-for-the-range-in-the-product",
        "Total for the range · In the product unit of measure",
      )
      : tn("planning.total-for-the-range-splits-across-count", periodCount, { one: "Total for the range · Splits across {count} period · In the product unit of measure", other: "Total for the range · Splits across {count} periods · In the product unit of measure" });

  const validate = (): boolean => {
    const nextErrors: Partial<Record<keyof Draft, string>> = {};
    if (!draft.productId) {
      nextErrors.productId = t("planning.product-is-required", "Product is required");
    }
    if (!draft.warehouseId) {
      nextErrors.warehouseId = t("planning.warehouse-is-required", "Warehouse is required");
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
      nextErrors.quantity = t(
        "planning.quantity-must-be-a-number-with-at",
        "Quantity must be a number with at most 4 decimals",
      );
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
        nextErrors.confidence = t("planning.confidence-must-be-0-100-or-blank", "Confidence must be 0-100 or blank");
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
          showToast(t("planning.forecast-updated", "Forecast updated."));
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
          showToast(t("planning.forecast-saved", "Forecast saved."));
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
        showToast(t("planning.forecast-saved", "Forecast saved."));
      }
      onSaved();
      onClose();
    } catch (error) {
      setFormError(
        apiErrorMessage(error, t("planning.the-forecast-could-not-be-saved", "The forecast could not be saved.")),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="dialog-head">
        <div className="dialog-head-main">
          <span className="dialog-eyebrow">{editing ? t("common.edit", "Edit") : t("common.new", "New")}</span>
          <h2 id={titleId} className="dialog-title">
            {editing ? t("planning.edit-forecast", "Edit forecast") : t("planning.new-forecast", "New forecast")}
          </h2>
          <p className="dialog-sub">
            {editing
              ? t(
                "planning.product-warehouse-period-type-and-period-start",
                "Product, warehouse, period type and period start are fixed on edit; period stop, quantity, confidence and source change.",
              )
              : t(
                "planning.saving-creates-or-replaces-the-forecast-for",
                "Saving creates or replaces the forecast for this product, warehouse and period.",
              )}
          </p>
        </div>
        <IconButton
          label={t("planning.close-forecast-dialog", "Close forecast dialog")}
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
            {formError}
          </div>
        ) : null}
        <div className="form-grid">
          <LookupField
            id="forecast-dialog-product"
            label={t("common.product", "Product")}
            required
            value={selectedProduct ? productLabel(selectedProduct) : draft.productId}
            placeholder={t("common.select-product", "Select product")}
            disabled={editing || saving}
            error={errors.productId}
            hint={editing ? t("planning.fixed-on-edit", "Fixed on edit") : undefined}
            onBrowse={() => setProductPickerOpen(true)}
            onClear={
              editing
                ? undefined
                : draft.productId
                  ? () => patch({ productId: "" })
                  : undefined
            }
            browseLabel={t("common.browse-products", "Browse products")}
            testId="forecast-dialog-product-display"
          />
          <LookupField
            id="forecast-dialog-warehouse"
            label={t("common.warehouse", "Warehouse")}
            required
            value={
              selectedWarehouse ? warehouseLabel(selectedWarehouse) : draft.warehouseId
            }
            placeholder={t("common.select-warehouse", "Select warehouse")}
            disabled={editing || saving}
            error={errors.warehouseId}
            hint={editing ? t("planning.fixed-on-edit", "Fixed on edit") : undefined}
            onBrowse={() => setWarehousePickerOpen(true)}
            onClear={
              editing
                ? undefined
                : draft.warehouseId
                  ? () => patch({ warehouseId: "" })
                  : undefined
            }
            browseLabel={t("common.browse-warehouses", "Browse warehouses")}
            testId="forecast-dialog-warehouse-display"
          />
          <Field
            label={t("planning.period-type", "Period type")}
            htmlFor="forecast-dialog-period-type"
            required
            hint={editing ? t("planning.fixed-on-edit", "Fixed on edit") : undefined}
          >
            <Select
              id="forecast-dialog-period-type"
              aria-label={t("planning.forecast-period-type", "Forecast period type")}
              value={draft.periodType}
              disabled={editing || saving}
              onChange={(event) =>
                patch({ periodType: event.target.value as ForecastPeriodType })
              }
            >
              <option value="MONTH">{t("planning.month", "Month")}</option>
              <option value="WEEK">{t("planning.week", "Week")}</option>
            </Select>
          </Field>
          <Field
            label={t("planning.period-start", "Period start")}
            htmlFor="forecast-dialog-period-start"
            required
            error={errors.periodStart}
            hint={
              editing
                ? t("planning.fixed-on-edit", "Fixed on edit")
                : draft.periodType === "MONTH"
                  ? t("planning.month-periods-start-on-day-01", "Month periods start on day 01")
                  : t("planning.week-periods-start-on-a-monday-2", "Week periods start on a monday")
            }
          >
            <Input
              id="forecast-dialog-period-start"
              aria-label={t("planning.forecast-period-start", "Forecast period start")}
              type="date"
              value={draft.periodStart}
              disabled={editing || saving}
              onChange={(event) => patch({ periodStart: event.target.value })}
            />
          </Field>
          <Field
            label={t("planning.period-stop", "Period stop")}
            htmlFor="forecast-dialog-period-stop"
            error={errors.periodStop}
            hint={t("planning.empty-same-as-start-date", "Empty = same as start date")}
          >
            <Input
              id="forecast-dialog-period-stop"
              aria-label={t("planning.forecast-period-stop", "Forecast period stop")}
              type="date"
              value={draft.periodStop}
              disabled={saving}
              onChange={(event) => patch({ periodStop: event.target.value })}
            />
          </Field>
          <Field
            label={t("planning.total-quantity", "Total quantity")}
            htmlFor="forecast-dialog-quantity"
            required
            error={errors.quantity}
            hint={quantityHint}
          >
            <Input
              id="forecast-dialog-quantity"
              aria-label={t("planning.forecast-quantity", "Forecast quantity")}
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
            label={t("planning.confidence", "Confidence %")}
            htmlFor="forecast-dialog-confidence"
            error={errors.confidence}
            hint={t("planning.optional-0-100", "Optional · 0-100")}
          >
            <Input
              id="forecast-dialog-confidence"
              aria-label={t("planning.forecast-confidence", "Forecast confidence")}
              inputMode="numeric"
              style={{ textAlign: "right" }}
              autoComplete="off"
              placeholder={t("planning.blank-none", "Blank = none")}
              value={draft.confidence}
              disabled={saving}
              onChange={(event) => patch({ confidence: event.target.value })}
            />
          </Field>
          <Field label={t("common.source", "Source")} htmlFor="forecast-dialog-source" required>
            <Select
              id="forecast-dialog-source"
              aria-label={t("planning.forecast-source", "Forecast source")}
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
          {t("common.action-cancel", "Cancel")}
        </Button>
        <Button variant="primary" disabled={saving} onClick={() => void save()}>
          {saving ? t("common.action-saving", "Saving…") : t("planning.save-forecast", "Save forecast")}
        </Button>
      </div>
      <EntityPicker
        open={productPickerOpen}
        title={t("common.select-product", "Select product")}
        searchLabel={t("common.search-products", "Search products")}
        searchPlaceholder={t("common.search-sku-or-description", "Search SKU or description")}
        caption={t("planning.products-for-a-demand-forecast", "Products for a demand forecast.")}
        records={products}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.sku} ${row.description}`}
        columns={productPickerColumns}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError
            ? apiErrorMessage(productsQuery.error, t("common.the-product-list-could-not-be-loaded", "The product list could not be loaded."))
            : undefined
        }
        onSelect={(row) => patch({ productId: row.id })}
        onClose={() => setProductPickerOpen(false)}
      />
      <EntityPicker
        open={warehousePickerOpen}
        title={t("common.select-warehouse", "Select warehouse")}
        searchLabel={t("planning.search-warehouses", "Search warehouses")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t("planning.warehouses-for-a-demand-forecast", "Warehouses for a demand forecast.")}
        records={warehouses}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={warehousePickerColumns}
        loading={warehousesQuery.isPending}
        error={
          warehousesQuery.isError
            ? apiErrorMessage(warehousesQuery.error, t("planning.the-warehouse-list-could-not-be-loaded", "The warehouse list could not be loaded."))
            : undefined
        }
        onSelect={(row) => patch({ warehouseId: row.id })}
        onClose={() => setWarehousePickerOpen(false)}
      />
    </>
  );
}
