import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Input } from "@/components/ui/input";
import { KpiStrip } from "@/components/ui/kpi";
import { LookupField } from "@/components/ui/lookup-field";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  formatQuantity,
  formatSignedQuantity,
  subtractDecimalStrings,
} from "@/features/inventory/format";
import {
  productsQueryOptions,
  warehousesQueryOptions,
} from "@/features/master-data/queries";
import type { AccuracyOut, ForecastPeriodType } from "./api";
import {
  averageAccuracyPercent,
  formatAccuracyPercent,
  scoredAccuracyCount,
} from "./constants";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { HorizonBanner } from "./horizon-banner";
import {
  productLabel,
  productPickerColumns,
  warehouseLabel,
  warehousePickerColumns,
} from "./pickers";
import { accuracyQueryOptions } from "./queries";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

interface AppliedFilters {
  periodType: ForecastPeriodType;
  periodFrom: string;
  periodTo: string;
  productId: string;
  warehouseId: string;
}

const EMPTY_FILTERS: AppliedFilters = {
  periodType: "MONTH",
  periodFrom: "",
  periodTo: "",
  productId: "",
  warehouseId: "",
};

/**
 * Forecast accuracy vs shipped actuals (feature 18): accuracy is
 * 1 - |actual - forecast| / actual per period, null when actual is 0.
 * Table only — no chart library exists in this shell.
 */
export function AccuracyPage() {
  const [periodTypeInput, setPeriodTypeInput] =
    useState<ForecastPeriodType>("MONTH");
  const [periodFromInput, setPeriodFromInput] = useState("");
  const [periodToInput, setPeriodToInput] = useState("");
  const [productInput, setProductInput] = useState("");
  const [warehouseInput, setWarehouseInput] = useState("");
  const [applied, setApplied] = useState<AppliedFilters>(EMPTY_FILTERS);
  const [productPickerOpen, setProductPickerOpen] = useState(false);
  const [warehousePickerOpen, setWarehousePickerOpen] = useState(false);

  const query = useQuery(
    accuracyQueryOptions({
      periodType: applied.periodType,
      periodFrom: applied.periodFrom || undefined,
      periodTo: applied.periodTo || undefined,
      productId: applied.productId || undefined,
      warehouseId: applied.warehouseId || undefined,
    }),
  );
  const productsQuery = useQuery(productsQueryOptions({ pageSize: 100 }));
  const warehousesQuery = useQuery(warehousesQueryOptions({ pageSize: 100 }));
  const selectedProduct = (productsQuery.data?.data ?? []).find(
    (row) => row.id === productInput,
  );
  const selectedWarehouse = (warehousesQuery.data?.data ?? []).find(
    (row) => row.id === warehouseInput,
  );

  const rows = useMemo(() => query.data ?? [], [query.data]);
  const accuracies = useMemo(
    () => rows.map((row) => row.accuracy),
    [rows],
  );
  const filterActive =
    applied.periodFrom !== "" ||
    applied.periodTo !== "" ||
    applied.productId !== "" ||
    applied.warehouseId !== "";

  const columns: DataTableColumn<AccuracyOut>[] = [
    {
      key: "period",
      header: t("common.period", "Period"),
      render: (row) => `${sentenceCase(row.period_type)} · ${row.period_start}`,
    },
    {
      key: "product",
      header: t("common.product", "Product"),
      render: (row) => <span className="sku">{row.product_code || "—"}</span>,
    },
    {
      key: "warehouse",
      header: t("common.warehouse", "Warehouse"),
      render: (row) => <span className="sku">{row.warehouse_code || "—"}</span>,
    },
    {
      key: "forecast",
      header: t("planning.forecast", "Forecast"),
      numeric: true,
      render: (row) => formatQuantity(row.forecast_quantity),
    },
    {
      key: "actual",
      header: t("planning.actual-shipped", "Actual shipped"),
      numeric: true,
      render: (row) => formatQuantity(row.actual_quantity),
    },
    {
      key: "accuracy",
      header: t("planning.accuracy", "Accuracy"),
      numeric: true,
      render: (row) => (
        <span data-testid={`accuracy-value-${row.product_id}-${row.warehouse_id}-${row.period_start}`}>
          {formatAccuracyPercent(row.accuracy)}
        </span>
      ),
    },
    {
      key: "variance",
      header: t("common.variance", "Variance"),
      numeric: true,
      render: (row) =>
        formatSignedQuantity(
          subtractDecimalStrings(row.actual_quantity, row.forecast_quantity),
        ),
    },
  ];

  return (
    <>
      <PageHeader
        title={t("planning.forecast-accuracy", "Forecast accuracy")}
        subtitle={t(
          "planning.forecast-quantities-against-shipped-actuals-by-period",
          "Forecast quantities against shipped actuals by period",
        )}
        breadcrumbs={[{ label: t("planning.planning", "Planning") }, { label: t("planning.accuracy", "Accuracy") }]}
      />
      <HorizonBanner />
      <KpiStrip
        label={t("planning.forecast-accuracy-summary", "Forecast accuracy summary")}
        items={[
          {
            index: "01",
            label: t("common.rows-2", "Rows"),
            value: query.isPending ? "—" : `${rows.length}`,
            meta: t(
              "planning.period-type-periods-in-view",
              "{periodType} periods in view",
              { periodType: sentenceCase(applied.periodType) },
            ),
            tone: "primary",
          },
          {
            index: "02",
            label: t("planning.avg-accuracy", "Avg accuracy"),
            value: query.isPending ? "—" : averageAccuracyPercent(accuracies),
            meta: t(
              "planning.over-accuracies-scored-rows-actual-above-0",
              "Over {accuracies} scored rows, actual above 0",
              { accuracies: scoredAccuracyCount(accuracies) },
            ),
            tone: "info",
          },
          {
            index: "03",
            label: t("planning.unscored", "Unscored"),
            value: query.isPending
              ? "—"
              : `${rows.length - scoredAccuracyCount(accuracies)}`,
            meta: t("planning.actual-0-rows-show", "Actual 0 rows show —"),
            tone: "warn",
          },
        ]}
      />
      <Panel aria-labelledby="accuracy-title">
        <PanelHead
          title={t("planning.accuracy-by-period", "Accuracy by period")}
          id="accuracy-title"
          meta={query.data ? t("common.count-records", "{count} records", { count: query.data.length }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("planning.forecast-accuracy-filters", "Forecast accuracy filters")}
          onSubmit={(event) => {
            event.preventDefault();
            setApplied({
              periodType: periodTypeInput,
              periodFrom: periodFromInput,
              periodTo: periodToInput,
              productId: productInput,
              warehouseId: warehouseInput,
            });
          }}
        >
          <div className="filter-field">
            <label id="accuracy-period-type-label">{t("planning.period-type", "Period type")}</label>
            <SegmentedControl
              label={t("planning.accuracy-period-type", "Accuracy period type")}
              options={[
                { value: "MONTH", label: t("planning.month", "Month") },
                { value: "WEEK", label: t("planning.week", "Week") },
              ]}
              value={periodTypeInput}
              onChange={(value) =>
                setPeriodTypeInput(value as ForecastPeriodType)
              }
            />
          </div>
          <div className="filter-field">
            <label htmlFor="accuracy-period-from">{t("common.from", "From")}</label>
            <Input
              id="accuracy-period-from"
              aria-label={t("planning.accuracy-period-from", "Accuracy period from")}
              type="date"
              value={periodFromInput}
              onChange={(event) => setPeriodFromInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="accuracy-period-to">{t("common.to", "To")}</label>
            <Input
              id="accuracy-period-to"
              aria-label={t("planning.accuracy-period-to", "Accuracy period to")}
              type="date"
              value={periodToInput}
              onChange={(event) => setPeriodToInput(event.target.value)}
            />
          </div>
          <LookupField
            id="accuracy-filter-product"
            label={t("common.product", "Product")}
            value={selectedProduct ? productLabel(selectedProduct) : ""}
            placeholder={t("common.all-products", "All products")}
            onBrowse={() => setProductPickerOpen(true)}
            onClear={productInput ? () => setProductInput("") : undefined}
            browseLabel={t("planning.browse-accuracy-filter-products", "Browse accuracy filter products")}
            testId="accuracy-filter-product-display"
          />
          <LookupField
            id="accuracy-filter-warehouse"
            label={t("common.warehouse", "Warehouse")}
            value={
              selectedWarehouse ? warehouseLabel(selectedWarehouse) : ""
            }
            placeholder={t("planning.all-warehouses", "All warehouses")}
            onBrowse={() => setWarehousePickerOpen(true)}
            onClear={warehouseInput ? () => setWarehouseInput("") : undefined}
            browseLabel={t("planning.browse-accuracy-filter-warehouses", "Browse accuracy filter warehouses")}
            testId="accuracy-filter-warehouse-display"
          />
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
            <Button
              onClick={() => {
                setPeriodTypeInput("MONTH");
                setPeriodFromInput("");
                setPeriodToInput("");
                setProductInput("");
                setWarehouseInput("");
                setApplied(EMPTY_FILTERS);
              }}
            >
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("planning.loading-accuracy", "Loading accuracy")}</strong>
            {t(
              "planning.comparing-forecasts-with-shipped-actuals",
              "Comparing forecasts with shipped actuals.",
            )}
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t("planning.the-accuracy-table-could-not-be-loaded", "The accuracy table could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
            </div>
          </PanelBody>
        ) : (
          <DataTable
            columns={columns}
            rows={rows}
            getRowKey={(row) =>
              `${row.period_type}-${row.period_start}-${row.product_id}-${row.warehouse_id}`
            }
            caption={t(
              "planning.forecast-accuracy-by-period-with-forecast-actual",
              "Forecast accuracy by period with forecast, actual shipped, accuracy percent and variance.",
            )}
            emptyTitle={filterActive ? t("planning.no-matching-rows", "No matching rows") : t("planning.no-accuracy-rows", "No accuracy rows")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t("planning.no-forecast-periods-with-actuals-yet", "No forecast periods with actuals yet.")
            }
          />
        )}
      </Panel>
      <EntityPicker
        open={productPickerOpen}
        title={t("common.select-product", "Select product")}
        searchLabel={t("common.search-products", "Search products")}
        searchPlaceholder={t("common.search-sku-or-description", "Search SKU or description")}
        caption={t("planning.products-for-the-accuracy-filter", "Products for the accuracy filter.")}
        records={productsQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.sku} ${row.description}`}
        columns={productPickerColumns}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError
            ? apiErrorMessage(productsQuery.error, t("common.the-product-list-could-not-be-loaded", "The product list could not be loaded."))
            : undefined
        }
        onSelect={(row) => setProductInput(row.id)}
        onClose={() => setProductPickerOpen(false)}
      />
      <EntityPicker
        open={warehousePickerOpen}
        title={t("common.select-warehouse", "Select warehouse")}
        searchLabel={t("planning.search-warehouses", "Search warehouses")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t("planning.warehouses-for-the-accuracy-filter", "Warehouses for the accuracy filter.")}
        records={warehousesQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={warehousePickerColumns}
        loading={warehousesQuery.isPending}
        error={
          warehousesQuery.isError
            ? apiErrorMessage(warehousesQuery.error, t("planning.the-warehouse-list-could-not-be-loaded", "The warehouse list could not be loaded."))
            : undefined
        }
        onSelect={(row) => setWarehouseInput(row.id)}
        onClose={() => setWarehousePickerOpen(false)}
      />
    </>
  );
}
