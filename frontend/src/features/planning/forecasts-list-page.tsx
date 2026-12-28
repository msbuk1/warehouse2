import { useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { formatQuantity } from "@/features/inventory/format";
import {
  productsQueryOptions,
  warehousesQueryOptions,
} from "@/features/master-data/queries";
import type {
  ForecastImportOut,
  ForecastOut,
  ForecastPeriodType,
} from "./api";
import {
  FORECAST_IMPORT_PERMISSION,
  FORECAST_PAGE_SIZE,
  FORECAST_PERIOD_TYPE_OPTIONS,
  forecastSourceTone,
} from "./constants";
import { apiErrorMessage, importRowErrors, isUnauthenticated } from "./errors";
import { ForecastDialog } from "./forecast-dialog";
import { HorizonBanner } from "./horizon-banner";
import {
  productLabel,
  productPickerColumns,
  warehouseLabel,
  warehousePickerColumns,
} from "./pickers";
import { forecastsQueryOptions, importForecastsAndInvalidate } from "./queries";
import { sentenceCase } from "@/lib/wording";

export interface ForecastsListPageProps {
  canEdit: boolean;
  canImport: boolean;
}

interface AppliedFilters {
  productId: string;
  warehouseId: string;
  periodType: ForecastPeriodType | "";
  periodFrom: string;
  periodTo: string;
}

const EMPTY_FILTERS: AppliedFilters = {
  productId: "",
  warehouseId: "",
  periodType: "",
  periodFrom: "",
  periodTo: "",
};

const TEMPLATE_CSV = [
  "product_code,warehouse_code,period_type,period_start,quantity,confidence,source",
  "FG-001-01,MAIN,MONTH,2027-01-01,100,80,MANUAL",
  "",
].join("\n");

function downloadTemplate() {
  const blob = new Blob([TEMPLATE_CSV], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "forecast-import-template.csv";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/**
 * Demand-forecast worklist (feature 18): one live forecast per product,
 * warehouse and period. Create posts an upsert; edit PATCHes quantity,
 * confidence and source by version. CSV import reports partial results.
 */
export function ForecastsListPage({ canEdit, canImport }: ForecastsListPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [productInput, setProductInput] = useState("");
  const [warehouseInput, setWarehouseInput] = useState("");
  const [periodTypeInput, setPeriodTypeInput] = useState<
    ForecastPeriodType | ""
  >("");
  const [periodFromInput, setPeriodFromInput] = useState("");
  const [periodToInput, setPeriodToInput] = useState("");
  const [applied, setApplied] = useState<AppliedFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [productPickerOpen, setProductPickerOpen] = useState(false);
  const [warehousePickerOpen, setWarehousePickerOpen] = useState(false);
  const [dialogForecast, setDialogForecast] = useState<ForecastOut | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [importResult, setImportResult] = useState<ForecastImportOut | null>(
    null,
  );
  const [importError, setImportError] = useState<string | null>(null);
  const [importRows, setImportRows] = useState<string[]>([]);

  const query = useQuery(
    forecastsQueryOptions({
      page,
      pageSize: FORECAST_PAGE_SIZE,
      productId: applied.productId || undefined,
      warehouseId: applied.warehouseId || undefined,
      periodType: applied.periodType || undefined,
      periodStartFrom: applied.periodFrom || undefined,
      periodStartTo: applied.periodTo || undefined,
    }),
  );
  const productsQuery = useQuery(productsQueryOptions({ pageSize: 100 }));
  const warehousesQuery = useQuery(warehousesQueryOptions({ pageSize: 100 }));
  const productById = useMemo(
    () => new Map((productsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [productsQuery.data?.data],
  );
  const warehouseById = useMemo(
    () =>
      new Map((warehousesQuery.data?.data ?? []).map((row) => [row.id, row])),
    [warehousesQuery.data?.data],
  );
  const selectedProductInput = productById.get(productInput);
  const selectedWarehouseInput = warehouseById.get(warehouseInput);

  const importCsv = useMutation({
    mutationFn: (file: File) => importForecastsAndInvalidate(queryClient, file),
    onSuccess: (result) => {
      setImportResult(result);
      setImportError(null);
      setImportRows([]);
      showToast("Forecasts imported.");
    },
    onError: (error) => {
      setImportResult(null);
      setImportError(
        apiErrorMessage(error, "The forecast import was rejected."),
      );
      setImportRows(importRowErrors(error));
    },
  });

  const openCreate = () => {
    setDialogForecast(null);
    setDialogOpen(true);
  };

  const openEdit = (row: ForecastOut) => {
    setDialogForecast(row);
    setDialogOpen(true);
  };

  const columns: DataTableColumn<ForecastOut>[] = [
    {
      key: "product",
      header: "Product",
      render: (row) => {
        const product = productById.get(row.product_id);
        return product ? (
          <span>
            <span className="sku">{product.sku}</span> · {product.description}
          </span>
        ) : (
          "—"
        );
      },
    },
    {
      key: "warehouse",
      header: "Warehouse",
      render: (row) => {
        const warehouse = warehouseById.get(row.warehouse_id);
        return warehouse ? (
          <span>
            <span className="sku">{warehouse.code}</span> · {warehouse.name}
          </span>
        ) : (
          "—"
        );
      },
    },
    { key: "periodType", header: "Period type", render: (row) => sentenceCase(row.period_type) },
    { key: "periodStart", header: "Period", render: (row) => row.period_start },
    {
      key: "quantity",
      header: "Quantity",
      numeric: true,
      render: (row) => formatQuantity(row.quantity),
    },
    {
      key: "confidence",
      header: "Confidence",
      numeric: true,
      render: (row) => (row.confidence === null ? "—" : `${row.confidence}%`),
    },
    {
      key: "source",
      header: "Source",
      render: (row) => (
        <StatusPill tone={forecastSourceTone(row.source)}>{row.source}</StatusPill>
      ),
    },
    {
      key: "version",
      header: "Ver",
      numeric: true,
      render: (row) => `${row.version}`,
    },
    {
      key: "actions",
      header: "Action",
      render: (row) =>
        canEdit ? (
          <button type="button" className="row-action" onClick={() => openEdit(row)}>
            Edit
          </button>
        ) : null,
    },
  ];

  const filterActive = Object.values(applied).some((value) => value !== "");

  return (
    <>
      <PageHeader
        title="Forecasts"
        subtitle="Demand forecasts by product, warehouse and period"
        breadcrumbs={[{ label: "Planning" }, { label: "Forecasts" }]}
        actions={
          <>
            {canImport ? (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,text/csv"
                  aria-label="Import forecast CSV"
                  hidden
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) {
                      setImportResult(null);
                      setImportError(null);
                      setImportRows([]);
                      importCsv.mutate(file);
                    }
                  }}
                />
                <Button
                  disabled={importCsv.isPending}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {importCsv.isPending ? "Importing…" : "Import CSV"}
                </Button>
                <Button onClick={downloadTemplate}>Download template</Button>
              </>
            ) : canEdit ? (
              <span className="cell-sub" data-testid="forecast-import-read-only">
                Read only · {FORECAST_IMPORT_PERMISSION} required to import
              </span>
            ) : (
              <span className="cell-sub" data-testid="forecast-list-read-only">
                Read only · planning:forecast:edit required to change forecasts
              </span>
            )}
            {canEdit ? (
              <Button variant="primary" onClick={openCreate}>
                New forecast
              </Button>
            ) : null}
          </>
        }
      />
      <HorizonBanner />
      {importResult ? (
        <div className="panel-body" data-testid="forecast-import-result">
          <p className="doc-summary-note">
            Import complete: {importResult.created} created ·{" "}
            {importResult.updated} updated · {importResult.unchanged} unchanged
            {importResult.rejected.length > 0
              ? ` · ${importResult.rejected.length} rejected`
              : ""}
            .
          </p>
          {importResult.rejected.length > 0 ? (
            <ul>
              {importResult.rejected.map((rejected) => (
                <li key={`${rejected.row}-${rejected.message}`}>
                  Row {rejected.row}: {rejected.message}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {importError ? (
        <div className="error-state" role="alert" data-testid="forecast-import-error">
          {importError}
          {importRows.length > 0 ? (
            <ul>
              {importRows.map((rowError) => (
                <li key={rowError}>{rowError}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      <Panel aria-labelledby="forecasts-title">
        <PanelHead
          title="Demand forecasts"
          id="forecasts-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Forecast filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              productId: productInput,
              warehouseId: warehouseInput,
              periodType: periodTypeInput,
              periodFrom: periodFromInput,
              periodTo: periodToInput,
            });
          }}
        >
          <LookupField
            id="forecast-filter-product"
            label="Product"
            value={selectedProductInput ? productLabel(selectedProductInput) : ""}
            placeholder="All products"
            onBrowse={() => setProductPickerOpen(true)}
            onClear={productInput ? () => setProductInput("") : undefined}
            browseLabel="Browse filter products"
            testId="forecast-filter-product-display"
          />
          <LookupField
            id="forecast-filter-warehouse"
            label="Warehouse"
            value={
              selectedWarehouseInput ? warehouseLabel(selectedWarehouseInput) : ""
            }
            placeholder="All warehouses"
            onBrowse={() => setWarehousePickerOpen(true)}
            onClear={warehouseInput ? () => setWarehouseInput("") : undefined}
            browseLabel="Browse filter warehouses"
            testId="forecast-filter-warehouse-display"
          />
          <div className="filter-field">
            <label htmlFor="forecast-filter-period-type">Period type</label>
            <Select
              id="forecast-filter-period-type"
              aria-label="Forecast period type filter"
              value={periodTypeInput}
              onChange={(event) =>
                setPeriodTypeInput(event.target.value as ForecastPeriodType | "")
              }
            >
              {FORECAST_PERIOD_TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="forecast-filter-period-from">Period from</label>
            <Input
              id="forecast-filter-period-from"
              aria-label="Forecast period from"
              type="date"
              value={periodFromInput}
              onChange={(event) => setPeriodFromInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="forecast-filter-period-to">Period to</label>
            <Input
              id="forecast-filter-period-to"
              aria-label="Forecast period to"
              type="date"
              value={periodToInput}
              onChange={(event) => setPeriodToInput(event.target.value)}
            />
          </div>
          <div className="filter-actions">
            <Button type="submit">Apply</Button>
            <Button
              onClick={() => {
                setProductInput("");
                setWarehouseInput("");
                setPeriodTypeInput("");
                setPeriodFromInput("");
                setPeriodToInput("");
                setApplied(EMPTY_FILTERS);
                setPage(1);
              }}
            >
              Reset
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading forecasts</strong>
            Reading the forecast register.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, "The forecast list could not be loaded.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>Retry</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  Sign in
                </Link>
              ) : null}
            </div>
          </PanelBody>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption="Demand forecasts with product, warehouse, period, quantity, confidence, source and version."
            emptyTitle={filterActive ? "No matching forecasts" : "No forecasts"}
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "No forecasts have been recorded yet."
            }
          />
        )}
        {query.data ? (
          <PanelFoot>
            <Pagination
              page={query.data.pagination.page}
              pageSize={query.data.pagination.page_size}
              total={query.data.pagination.total}
              onPageChange={setPage}
              unit="forecasts"
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ForecastDialog
        key={dialogForecast?.id ?? "new-forecast"}
        open={dialogOpen}
        forecast={dialogForecast}
        onClose={() => setDialogOpen(false)}
        onSaved={() => {
          setDialogOpen(false);
        }}
      />
      <EntityPicker
        open={productPickerOpen}
        title="Select product"
        searchLabel="Search products"
        searchPlaceholder="Search SKU or description"
        caption="Products for the forecast filter."
        records={productsQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.sku} ${row.description}`}
        columns={productPickerColumns}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError
            ? apiErrorMessage(productsQuery.error, "The product list could not be loaded.")
            : undefined
        }
        onSelect={(row) => setProductInput(row.id)}
        onClose={() => setProductPickerOpen(false)}
      />
      <EntityPicker
        open={warehousePickerOpen}
        title="Select warehouse"
        searchLabel="Search warehouses"
        searchPlaceholder="Search code or name"
        caption="Warehouses for the forecast filter."
        records={warehousesQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={warehousePickerColumns}
        loading={warehousesQuery.isPending}
        error={
          warehousesQuery.isError
            ? apiErrorMessage(warehousesQuery.error, "The warehouse list could not be loaded.")
            : undefined
        }
        onSelect={(row) => setWarehouseInput(row.id)}
        onClose={() => setWarehousePickerOpen(false)}
      />
    </>
  );
}
