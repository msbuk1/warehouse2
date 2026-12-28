import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { EntityPicker } from "@/components/ui/entity-picker";
import { KpiStrip } from "@/components/ui/kpi";
import { LookupField } from "@/components/ui/lookup-field";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import {
  isVirtualLocationType,
  type LocationRecord,
} from "@/lib/api/warehouse";
import type { ProductRecord } from "@/lib/api/catalog";
import { productsQueryOptions } from "@/features/master-data/queries";
import { locationsQueryOptions } from "@/features/master-data/queries";
import { warehousesQueryOptions } from "@/features/master-data/queries";
import { formatMoneyGBP, sumDecimalStrings } from "@/features/ledger/format";
import type { BalanceOut } from "./api";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { formatQuantity, subtractDecimalStrings } from "./format";
import { balancesQueryOptions, valuationQueryOptions } from "./queries";
import { sentenceCase } from "@/lib/wording";

export interface StockBalancesPageProps {
  canPost: boolean;
  canAdjust: boolean;
  /** Report drill prefill: seed the initial filters (all optional). */
  initialProductId?: string;
  initialWarehouseId?: string;
  initialLocationId?: string;
}

const PAGE_SIZE = 20;

interface AppliedFilters {
  productId: string;
  warehouseId: string;
  locationId: string;
  negativeOnly: boolean;
}

const EMPTY_FILTERS: AppliedFilters = {
  productId: "",
  warehouseId: "",
  locationId: "",
  negativeOnly: false,
};

function productLabel(product: ProductRecord): string {
  return `${product.sku} · ${product.description}`;
}

export function StockBalancesPage({
  canPost,
  canAdjust,
  initialProductId,
  initialWarehouseId,
  initialLocationId,
}: StockBalancesPageProps) {
  const [productInput, setProductInput] = useState(() => initialProductId ?? "");
  const [productPickerOpen, setProductPickerOpen] = useState(false);
  const [warehouseInput, setWarehouseInput] = useState(
    () => initialWarehouseId ?? "",
  );
  const [locationInput, setLocationInput] = useState(
    () => initialLocationId ?? "",
  );
  const [negativeInput, setNegativeInput] = useState(false);
  const [applied, setApplied] = useState<AppliedFilters>(() => ({
    productId: initialProductId ?? "",
    warehouseId: initialWarehouseId ?? "",
    locationId: initialLocationId ?? "",
    negativeOnly: false,
  }));
  const [page, setPage] = useState(1);

  const query = useQuery(
    balancesQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      productId: applied.productId || undefined,
      warehouseId: applied.warehouseId || undefined,
      locationId: applied.locationId || undefined,
      negativeOnly: applied.negativeOnly || undefined,
    }),
  );
  const valuation = useQuery(valuationQueryOptions(applied.warehouseId));

  const warehousesQuery = useQuery(warehousesQueryOptions({ pageSize: 100 }));
  const warehouses = useMemo(
    () => warehousesQuery.data?.data ?? [],
    [warehousesQuery.data?.data],
  );
  const locationsQuery = useQuery(locationsQueryOptions({ pageSize: 100 }));
  const allLocations = useMemo(
    () => locationsQuery.data?.data ?? [],
    [locationsQuery.data?.data],
  );
  const scopedLocations = useMemo(() => {
    if (!warehouseInput) {
      return allLocations;
    }
    return allLocations.filter((row) => row.warehouse_id === warehouseInput);
  }, [allLocations, warehouseInput]);

  const productsQuery = useQuery(productsQueryOptions({ pageSize: 100 }));
  const products = useMemo(
    () => productsQuery.data?.data ?? [],
    [productsQuery.data?.data],
  );
  const productById = useMemo(
    () => new Map(products.map((row) => [row.id, row])),
    [products],
  );

  const negativeRows = useMemo(
    () => (valuation.data?.rows ?? []).filter((row) => row.negative_quantity),
    [valuation.data?.rows],
  );
  const onHandTotal = useMemo(
    () => sumDecimalStrings((valuation.data?.rows ?? []).map((row) => row.on_hand)),
    [valuation.data?.rows],
  );

  const columns: DataTableColumn<BalanceOut>[] = [
    {
      key: "sku",
      header: "SKU",
      render: (row) => <span className="sku">{row.sku}</span>,
    },
    {
      key: "product",
      header: "Product",
      render: (row) => row.product_name,
    },
    {
      key: "warehouse",
      header: "Warehouse",
      render: (row) => {
        const warehouse = warehouses.find((item) => item.id === row.warehouse_id);
        return warehouse
          ? `${row.warehouse_code} · ${warehouse.name}`
          : row.warehouse_code;
      },
    },
    {
      key: "location",
      header: "Location",
      render: (row: BalanceOut) => {
        const location: LocationRecord | undefined = allLocations.find(
          (item) => item.id === row.location_id,
        );
        const virtual = isVirtualLocationType(row.location_type);
        return (
          <span className="row-flags">
            <span>
              {row.location_code}
              {location?.name ? ` · ${location.name}` : ""}
            </span>
            {virtual ? (
              <StatusPill tone="warning">
                {sentenceCase(row.location_type)}
              </StatusPill>
            ) : null}
          </span>
        );
      },
    },
    {
      key: "onHand",
      header: "On hand",
      numeric: true,
      render: (row) => formatQuantity(row.on_hand),
    },
    {
      key: "allocated",
      header: "Allocated",
      numeric: true,
      render: (row) => formatQuantity(row.allocated),
    },
    {
      key: "available",
      header: "Available",
      numeric: true,
      render: (row) =>
        formatQuantity(subtractDecimalStrings(row.on_hand, row.allocated)),
    },
  ];

  const filterActive =
    applied.productId !== "" ||
    applied.warehouseId !== "" ||
    applied.locationId !== "" ||
    applied.negativeOnly;

  const selectedProduct = productInput
    ? productById.get(productInput)
    : undefined;

  return (
    <>
      <PageHeader
        title="Stock"
        subtitle="On hand · Allocated · Available · Valued at WAC"
        breadcrumbs={[{ label: "Inventory" }, { label: "Stock" }]}
        actions={
          canPost || canAdjust ? (
            <Link className="btn btn-primary" to="/inventory/movements/new">
              New movement
            </Link>
          ) : (
            <span className="cell-sub" data-testid="stock-read-only">
              Read only · inventory:stock:post or inventory:stock:adjust required
            </span>
          )
        }
      />
      <KpiStrip
        label="Stock valuation summary"
        items={[
          {
            index: "01",
            label: "Stock value",
            value: valuation.isPending
              ? "Loading"
              : formatMoneyGBP(valuation.data?.total),
            meta: applied.warehouseId ? "Selected warehouse · At WAC" : "All warehouses · At WAC",
            tone: "primary",
          },
          {
            index: "02",
            label: "Negative stock",
            value: valuation.isPending
              ? "—"
              : String(negativeRows.length).padStart(2, "0"),
            meta:
              negativeRows.length > 0
                ? "Rows below zero · Included in value"
                : "No rows below zero",
            tone: "warn",
          },
          {
            index: "03",
            label: "Valued rows",
            value: valuation.isPending
              ? "—"
              : String(valuation.data?.rows.length ?? 0),
            meta: "Product × location rows",
            tone: "info",
          },
          {
            index: "04",
            label: "On hand",
            value: valuation.isPending ? "—" : formatQuantity(onHandTotal),
            meta: "Total quantity across rows",
            tone: "success",
          },
        ]}
      />
      {negativeRows.length > 0 ? (
        <div className="error-state" role="alert" data-testid="stock-negative-callout">
          {negativeRows.length} negative-stock{" "}
          {negativeRows.length === 1 ? "row" : "rows"} included in the valuation.
        </div>
      ) : null}
      <Panel aria-labelledby="stock-balances-title">
        <PanelHead
          title="Stock on hand"
          id="stock-balances-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Stock balance filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              productId: productInput,
              warehouseId: warehouseInput,
              locationId: locationInput,
              negativeOnly: negativeInput,
            });
          }}
        >
          <LookupField
            id="stock-filter-product"
            label="Product"
            value={
              selectedProduct
                ? productLabel(selectedProduct)
                : productInput && productsQuery.isPending
                  ? "Loading…"
                  : ""
            }
            placeholder="All products"
            onBrowse={() => setProductPickerOpen(true)}
            onClear={() => setProductInput("")}
            className="filter-field"
          />
          <div className="filter-field">
            <label htmlFor="stock-filter-warehouse">Warehouse</label>
            <Select
              id="stock-filter-warehouse"
              value={warehouseInput}
              onChange={(event) => {
                setWarehouseInput(event.target.value);
                setLocationInput("");
              }}
            >
              <option value="">All</option>
              {warehouses.map((warehouse) => (
                <option key={warehouse.id} value={warehouse.id}>
                  {warehouse.code} · {warehouse.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="stock-filter-location">Location</label>
            <Select
              id="stock-filter-location"
              value={locationInput}
              onChange={(event) => setLocationInput(event.target.value)}
            >
              <option value="">All</option>
              {scopedLocations.map((location) => (
                <option key={location.id} value={location.id}>
                  {location.code}
                  {location.name ? ` · ${location.name}` : ""}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <span className="mini-label" id="stock-filter-negative-label">
              Negative only
            </span>
            <label
              className="check-control"
              htmlFor="stock-filter-negative"
              aria-labelledby="stock-filter-negative-label"
            >
              <input
                id="stock-filter-negative"
                type="checkbox"
                checked={negativeInput}
                onChange={(event) => setNegativeInput(event.target.checked)}
              />
              <span>{negativeInput ? "On" : "Off"}</span>
            </label>
          </div>
          <div className="filter-actions">
            <Button type="submit">Apply</Button>
            <Button
              onClick={() => {
                setProductInput("");
                setWarehouseInput("");
                setLocationInput("");
                setNegativeInput(false);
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
            <strong>Loading stock</strong>
            Reading stock balances and the valuation.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, "The stock balances could not be loaded.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>Retry</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  Sign in
                </Link>
              ) : null}
            </div>
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) =>
              `${row.product_id}:${row.warehouse_id}:${row.location_id}`
            }
            caption="Stock balances with SKU, product, warehouse, location, on hand, allocated and available quantities."
            emptyTitle={filterActive ? "No matching stock" : "No stock"}
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "No stock has been posted yet."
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
              unit="balance rows"
            />
          </PanelFoot>
        ) : null}
      </Panel>

      <EntityPicker
        open={productPickerOpen}
        title="Select product"
        searchLabel="Search products"
        searchPlaceholder="Search SKU or description"
        caption="All products that can be filtered on."
        records={products}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.sku} ${row.description}`}
        columns={[
          {
            key: "sku",
            header: "SKU",
            render: (row: ProductRecord) => <span className="sku">{row.sku}</span>,
          },
          {
            key: "description",
            header: "Description",
            render: (row: ProductRecord) => row.description,
          },
        ]}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError ? "The product list could not be loaded." : undefined
        }
        addedKeys={productInput ? [productInput] : []}
        emptyMessage="No products"
        onSelect={(row) => setProductInput(row.id)}
        onClose={() => setProductPickerOpen(false)}
      />
    </>
  );
}
