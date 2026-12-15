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
      header: "PERIOD",
      render: (row) => `${row.period_type} · ${row.period_start}`,
    },
    {
      key: "product",
      header: "PRODUCT",
      render: (row) => <span className="sku">{row.product_code || "—"}</span>,
    },
    {
      key: "warehouse",
      header: "WAREHOUSE",
      render: (row) => <span className="sku">{row.warehouse_code || "—"}</span>,
    },
    {
      key: "forecast",
      header: "FORECAST",
      numeric: true,
      render: (row) => formatQuantity(row.forecast_quantity),
    },
    {
      key: "actual",
      header: "ACTUAL SHIPPED",
      numeric: true,
      render: (row) => formatQuantity(row.actual_quantity),
    },
    {
      key: "accuracy",
      header: "ACCURACY",
      numeric: true,
      render: (row) => (
        <span data-testid={`accuracy-value-${row.product_id}-${row.warehouse_id}-${row.period_start}`}>
          {formatAccuracyPercent(row.accuracy)}
        </span>
      ),
    },
    {
      key: "variance",
      header: "VARIANCE",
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
        title="FORECAST ACCURACY"
        subtitle="FORECAST QUANTITIES AGAINST SHIPPED ACTUALS BY PERIOD"
        breadcrumbs={[{ label: "PLANNING" }, { label: "ACCURACY" }]}
      />
      <HorizonBanner />
      <KpiStrip
        label="Forecast accuracy summary"
        items={[
          {
            index: "01",
            label: "ROWS",
            value: query.isPending ? "—" : `${rows.length}`,
            meta: `${applied.periodType} PERIODS IN VIEW`,
            tone: "primary",
          },
          {
            index: "02",
            label: "AVG ACCURACY",
            value: query.isPending ? "—" : averageAccuracyPercent(accuracies),
            meta: `OVER ${scoredAccuracyCount(accuracies)} SCORED ROWS (ACTUAL > 0)`,
            tone: "info",
          },
          {
            index: "03",
            label: "UNSCORED",
            value: query.isPending
              ? "—"
              : `${rows.length - scoredAccuracyCount(accuracies)}`,
            meta: "ACTUAL 0 ROWS SHOW —",
            tone: "warn",
          },
        ]}
      />
      <Panel aria-labelledby="accuracy-title">
        <PanelHead
          title="ACCURACY BY PERIOD"
          id="accuracy-title"
          meta={query.data ? `${query.data.length} RECORDS` : "LOADING"}
        />
        <form
          className="filter-bar"
          aria-label="Forecast accuracy filters"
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
            <label id="accuracy-period-type-label">PERIOD TYPE</label>
            <SegmentedControl
              label="Accuracy period type"
              options={[
                { value: "MONTH", label: "MONTH" },
                { value: "WEEK", label: "WEEK" },
              ]}
              value={periodTypeInput}
              onChange={(value) =>
                setPeriodTypeInput(value as ForecastPeriodType)
              }
            />
          </div>
          <div className="filter-field">
            <label htmlFor="accuracy-period-from">FROM</label>
            <Input
              id="accuracy-period-from"
              aria-label="Accuracy period from"
              type="date"
              value={periodFromInput}
              onChange={(event) => setPeriodFromInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="accuracy-period-to">TO</label>
            <Input
              id="accuracy-period-to"
              aria-label="Accuracy period to"
              type="date"
              value={periodToInput}
              onChange={(event) => setPeriodToInput(event.target.value)}
            />
          </div>
          <LookupField
            id="accuracy-filter-product"
            label="PRODUCT"
            value={selectedProduct ? productLabel(selectedProduct) : ""}
            placeholder="ALL PRODUCTS"
            onBrowse={() => setProductPickerOpen(true)}
            onClear={productInput ? () => setProductInput("") : undefined}
            browseLabel="Browse accuracy filter products"
            testId="accuracy-filter-product-display"
          />
          <LookupField
            id="accuracy-filter-warehouse"
            label="WAREHOUSE"
            value={
              selectedWarehouse ? warehouseLabel(selectedWarehouse) : ""
            }
            placeholder="ALL WAREHOUSES"
            onBrowse={() => setWarehousePickerOpen(true)}
            onClear={warehouseInput ? () => setWarehouseInput("") : undefined}
            browseLabel="Browse accuracy filter warehouses"
            testId="accuracy-filter-warehouse-display"
          />
          <div className="filter-actions">
            <Button type="submit">[ APPLY ]</Button>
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
              [ RESET ]
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>LOADING ACCURACY</strong>
            COMPARING FORECASTS WITH SHIPPED ACTUALS.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                query.error,
                "THE ACCURACY TABLE COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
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
            caption="Forecast accuracy by period with forecast, actual shipped, accuracy percent and variance."
            emptyTitle={filterActive ? "NO MATCHING ROWS" : "NO ACCURACY ROWS"}
            emptyMessage={
              filterActive
                ? "NO MATCHES FOR THE CURRENT FILTERS."
                : "NO FORECAST PERIODS WITH ACTUALS YET."
            }
          />
        )}
      </Panel>
      <EntityPicker
        open={productPickerOpen}
        title="SELECT PRODUCT"
        searchLabel="Search products"
        searchPlaceholder="SEARCH SKU OR DESCRIPTION"
        caption="Products for the accuracy filter."
        records={productsQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.sku} ${row.description}`}
        columns={productPickerColumns}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError
            ? apiErrorMessage(productsQuery.error, "THE PRODUCT LIST COULD NOT BE LOADED.")
            : undefined
        }
        onSelect={(row) => setProductInput(row.id)}
        onClose={() => setProductPickerOpen(false)}
      />
      <EntityPicker
        open={warehousePickerOpen}
        title="SELECT WAREHOUSE"
        searchLabel="Search warehouses"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Warehouses for the accuracy filter."
        records={warehousesQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={warehousePickerColumns}
        loading={warehousesQuery.isPending}
        error={
          warehousesQuery.isError
            ? apiErrorMessage(warehousesQuery.error, "THE WAREHOUSE LIST COULD NOT BE LOADED.")
            : undefined
        }
        onSelect={(row) => setWarehouseInput(row.id)}
        onClose={() => setWarehousePickerOpen(false)}
      />
    </>
  );
}
