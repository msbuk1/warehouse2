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
      showToast("FORECASTS IMPORTED.");
    },
    onError: (error) => {
      setImportResult(null);
      setImportError(
        apiErrorMessage(error, "THE FORECAST IMPORT WAS REJECTED."),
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
      header: "PRODUCT",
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
      header: "WAREHOUSE",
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
    { key: "periodType", header: "PERIOD TYPE", render: (row) => row.period_type },
    { key: "periodStart", header: "PERIOD", render: (row) => row.period_start },
    {
      key: "quantity",
      header: "QUANTITY",
      numeric: true,
      render: (row) => formatQuantity(row.quantity),
    },
    {
      key: "confidence",
      header: "CONFIDENCE",
      numeric: true,
      render: (row) => (row.confidence === null ? "—" : `${row.confidence}%`),
    },
    {
      key: "source",
      header: "SOURCE",
      render: (row) => (
        <StatusPill tone={forecastSourceTone(row.source)}>{row.source}</StatusPill>
      ),
    },
    {
      key: "version",
      header: "VER",
      numeric: true,
      render: (row) => `${row.version}`,
    },
    {
      key: "actions",
      header: "ACTION",
      render: (row) =>
        canEdit ? (
          <button type="button" className="row-action" onClick={() => openEdit(row)}>
            [ EDIT ]
          </button>
        ) : null,
    },
  ];

  const filterActive = Object.values(applied).some((value) => value !== "");

  return (
    <>
      <PageHeader
        title="FORECASTS"
        subtitle="DEMAND FORECASTS BY PRODUCT, WAREHOUSE AND PERIOD"
        breadcrumbs={[{ label: "PLANNING" }, { label: "FORECASTS" }]}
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
                  {importCsv.isPending ? "[ IMPORTING ... ]" : "[ IMPORT CSV ]"}
                </Button>
                <Button onClick={downloadTemplate}>[ DOWNLOAD TEMPLATE ]</Button>
              </>
            ) : canEdit ? (
              <span className="cell-sub" data-testid="forecast-import-read-only">
                READ ONLY · {FORECAST_IMPORT_PERMISSION} REQUIRED TO IMPORT
              </span>
            ) : (
              <span className="cell-sub" data-testid="forecast-list-read-only">
                READ ONLY · planning:forecast:edit REQUIRED TO CHANGE FORECASTS
              </span>
            )}
            {canEdit ? (
              <Button variant="primary" onClick={openCreate}>
                [ NEW FORECAST ]
              </Button>
            ) : null}
          </>
        }
      />
      <HorizonBanner />
      {importResult ? (
        <div className="panel-body" data-testid="forecast-import-result">
          <p className="doc-summary-note">
            IMPORT COMPLETE: {importResult.created} CREATED ·{" "}
            {importResult.updated} UPDATED · {importResult.unchanged} UNCHANGED
            {importResult.rejected.length > 0
              ? ` · ${importResult.rejected.length} REJECTED`
              : ""}
            .
          </p>
          {importResult.rejected.length > 0 ? (
            <ul>
              {importResult.rejected.map((rejected) => (
                <li key={`${rejected.row}-${rejected.message}`}>
                  ROW {rejected.row}: {"[!]"} {rejected.message}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {importError ? (
        <div className="error-state" role="alert" data-testid="forecast-import-error">
          [!] {importError}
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
          title="DEMAND FORECASTS"
          id="forecasts-title"
          meta={query.data ? `${query.data.pagination.total} RECORDS` : "LOADING"}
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
            label="PRODUCT"
            value={selectedProductInput ? productLabel(selectedProductInput) : ""}
            placeholder="ALL PRODUCTS"
            onBrowse={() => setProductPickerOpen(true)}
            onClear={productInput ? () => setProductInput("") : undefined}
            browseLabel="Browse filter products"
            testId="forecast-filter-product-display"
          />
          <LookupField
            id="forecast-filter-warehouse"
            label="WAREHOUSE"
            value={
              selectedWarehouseInput ? warehouseLabel(selectedWarehouseInput) : ""
            }
            placeholder="ALL WAREHOUSES"
            onBrowse={() => setWarehousePickerOpen(true)}
            onClear={warehouseInput ? () => setWarehouseInput("") : undefined}
            browseLabel="Browse filter warehouses"
            testId="forecast-filter-warehouse-display"
          />
          <div className="filter-field">
            <label htmlFor="forecast-filter-period-type">PERIOD TYPE</label>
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
            <label htmlFor="forecast-filter-period-from">PERIOD FROM</label>
            <Input
              id="forecast-filter-period-from"
              aria-label="Forecast period from"
              type="date"
              value={periodFromInput}
              onChange={(event) => setPeriodFromInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="forecast-filter-period-to">PERIOD TO</label>
            <Input
              id="forecast-filter-period-to"
              aria-label="Forecast period to"
              type="date"
              value={periodToInput}
              onChange={(event) => setPeriodToInput(event.target.value)}
            />
          </div>
          <div className="filter-actions">
            <Button type="submit">[ APPLY ]</Button>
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
              [ RESET ]
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>LOADING FORECASTS</strong>
            READING THE FORECAST REGISTER.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(query.error, "THE FORECAST LIST COULD NOT BE LOADED.")}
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
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption="Demand forecasts with product, warehouse, period, quantity, confidence, source and version."
            emptyTitle={filterActive ? "NO MATCHING FORECASTS" : "NO FORECASTS"}
            emptyMessage={
              filterActive
                ? "NO MATCHES FOR THE CURRENT FILTERS."
                : "NO FORECASTS HAVE BEEN RECORDED YET."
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
              unit="FORECASTS"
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
        title="SELECT PRODUCT"
        searchLabel="Search products"
        searchPlaceholder="SEARCH SKU OR DESCRIPTION"
        caption="Products for the forecast filter."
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
        caption="Warehouses for the forecast filter."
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
