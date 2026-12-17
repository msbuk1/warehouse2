import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import type { ProductRecord } from "@/lib/api/catalog";
import {
  locationsQueryOptions,
  productsQueryOptions,
} from "@/features/master-data/queries";
import { formatMoneyGBP } from "@/features/ledger/format";
import type { StockLogMovementType, StockLogOut } from "./api";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { formatSignedQuantity, formatTimestamp } from "./format";
import { stockLogQueryOptions } from "./queries";

export interface StockLogPageProps {
  canPost: boolean;
  canAdjust: boolean;
}

const PAGE_SIZE = 20;

const TYPE_TONES: Record<StockLogMovementType, StatusPillTone> = {
  IN: "success",
  OUT: "warning",
  MOVE: "default",
  ADJUST: "muted",
};

interface AppliedFilters {
  movementType: StockLogMovementType | "";
  productId: string;
  locationId: string;
  dateFrom: string;
  dateTo: string;
}

const EMPTY_FILTERS: AppliedFilters = {
  movementType: "",
  productId: "",
  locationId: "",
  dateFrom: "",
  dateTo: "",
};

export function StockLogPage({ canPost, canAdjust }: StockLogPageProps) {
  const [typeInput, setTypeInput] = useState<StockLogMovementType | "">("");
  const [productInput, setProductInput] = useState("");
  const [productPickerOpen, setProductPickerOpen] = useState(false);
  const [locationInput, setLocationInput] = useState("");
  const [fromInput, setFromInput] = useState("");
  const [toInput, setToInput] = useState("");
  const [applied, setApplied] = useState<AppliedFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);

  const query = useQuery(
    stockLogQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      movementType: applied.movementType,
      productId: applied.productId || undefined,
      locationId: applied.locationId || undefined,
      dateFrom: applied.dateFrom || undefined,
      dateTo: applied.dateTo || undefined,
    }),
  );

  const productsQuery = useQuery(productsQueryOptions({ pageSize: 100 }));
  const products = useMemo(
    () => productsQuery.data?.data ?? [],
    [productsQuery.data?.data],
  );
  const productById = useMemo(
    () => new Map(products.map((row) => [row.id, row])),
    [products],
  );
  const locationsQuery = useQuery(locationsQueryOptions({ pageSize: 100 }));
  const locations = useMemo(
    () => locationsQuery.data?.data ?? [],
    [locationsQuery.data?.data],
  );
  const locationById = useMemo(
    () => new Map(locations.map((row) => [row.id, row])),
    [locations],
  );

  const columns: DataTableColumn<StockLogOut>[] = [
    {
      key: "timestamp",
      header: "TIMESTAMP",
      render: (row) => formatTimestamp(row.created_at),
    },
    {
      key: "type",
      header: "TYPE",
      render: (row) => (
        <StatusPill tone={TYPE_TONES[row.movement_type]}>
          {row.movement_type}
        </StatusPill>
      ),
    },
    {
      key: "product",
      header: "PRODUCT",
      render: (row) => {
        const product = productById.get(row.product_id);
        return product
          ? `${product.sku} · ${product.description}`
          : productsQuery.isPending
            ? "…"
            : "—";
      },
    },
    {
      key: "location",
      header: "LOCATION",
      render: (row) => {
        const location = locationById.get(row.location_id);
        return location
          ? `${location.code}${location.name ? ` · ${location.name}` : ""}`
          : locationsQuery.isPending
            ? "…"
            : "—";
      },
    },
    {
      key: "quantity",
      header: "QTY",
      numeric: true,
      render: (row) => formatSignedQuantity(row.quantity_delta),
    },
    {
      key: "unitCost",
      header: "UNIT COST",
      numeric: true,
      render: (row) => formatMoneyGBP(row.unit_cost),
    },
    {
      key: "document",
      header: "DOCUMENT",
      render: (row) => (
        <Link
          className="row-action"
          to="/inventory/documents/$documentId"
          params={{ documentId: row.stock_document_id }}
          aria-label={`View stock document ${row.stock_document_id}`}
        >
          [ VIEW ]
        </Link>
      ),
    },
  ];

  const filterActive =
    applied.movementType !== "" ||
    applied.productId !== "" ||
    applied.locationId !== "" ||
    applied.dateFrom !== "" ||
    applied.dateTo !== "";

  const selectedProduct = productInput
    ? productById.get(productInput)
    : undefined;

  return (
    <>
      <PageHeader
        title="MOVEMENTS"
        subtitle="APPEND-ONLY STOCK LOG · EVERY QUANTITY CHANGE"
        breadcrumbs={[{ label: "INVENTORY" }, { label: "MOVEMENTS" }]}
        actions={
          canPost || canAdjust ? (
            <Link className="btn btn-primary" to="/inventory/movements/new">
              [ NEW MOVEMENT ]
            </Link>
          ) : (
            <span className="cell-sub" data-testid="stock-log-read-only">
              READ ONLY · inventory:stock:post OR inventory:stock:adjust REQUIRED
            </span>
          )
        }
      />
      <Panel aria-labelledby="stock-log-title">
        <PanelHead
          title="STOCK LOG"
          id="stock-log-title"
          meta={query.data ? `${query.data.pagination.total} RECORDS` : "LOADING"}
        />
        <form
          className="filter-bar"
          aria-label="Stock log filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              movementType: typeInput,
              productId: productInput,
              locationId: locationInput,
              dateFrom: fromInput,
              dateTo: toInput,
            });
          }}
        >
          <div className="filter-field">
            <label htmlFor="stock-log-type">TYPE</label>
            <Select
              id="stock-log-type"
              value={typeInput}
              onChange={(event) =>
                setTypeInput(event.target.value as StockLogMovementType | "")
              }
            >
              <option value="">ALL</option>
              <option value="IN">IN</option>
              <option value="OUT">OUT</option>
              <option value="MOVE">MOVE</option>
              <option value="ADJUST">ADJUST</option>
            </Select>
          </div>
          <LookupField
            id="stock-log-product"
            label="PRODUCT"
            value={
              selectedProduct
                ? `${selectedProduct.sku} · ${selectedProduct.description}`
                : productInput && productsQuery.isPending
                  ? "LOADING ..."
                  : ""
            }
            placeholder="ALL PRODUCTS"
            onBrowse={() => setProductPickerOpen(true)}
            onClear={() => setProductInput("")}
            className="filter-field"
          />
          <div className="filter-field">
            <label htmlFor="stock-log-location">LOCATION</label>
            <Select
              id="stock-log-location"
              value={locationInput}
              onChange={(event) => setLocationInput(event.target.value)}
            >
              <option value="">ALL</option>
              {locations.map((location) => (
                <option key={location.id} value={location.id}>
                  {location.code}
                  {location.name ? ` · ${location.name}` : ""}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="stock-log-from">FROM</label>
            <Input
              id="stock-log-from"
              type="date"
              value={fromInput}
              onChange={(event) => setFromInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="stock-log-to">TO</label>
            <Input
              id="stock-log-to"
              type="date"
              value={toInput}
              onChange={(event) => setToInput(event.target.value)}
            />
          </div>
          <div className="filter-actions">
            <Button type="submit">[ APPLY ]</Button>
            <Button
              onClick={() => {
                setTypeInput("");
                setProductInput("");
                setLocationInput("");
                setFromInput("");
                setToInput("");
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
            <strong>LOADING MOVEMENTS</strong>
            READING THE APPEND-ONLY STOCK LOG.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(query.error, "THE STOCK LOG COULD NOT BE LOADED.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
            </div>
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption="Stock log rows with timestamp, movement type, product, location, signed quantity delta, unit cost and the posting document."
            emptyTitle={filterActive ? "NO MATCHING MOVEMENTS" : "NO MOVEMENTS"}
            emptyMessage={
              filterActive
                ? "NO MATCHES FOR THE CURRENT FILTERS."
                : "NO STOCK MOVEMENTS HAVE BEEN POSTED YET."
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
              unit="LOG ROWS"
            />
          </PanelFoot>
        ) : null}
      </Panel>

      <EntityPicker
        open={productPickerOpen}
        title="SELECT PRODUCT"
        searchLabel="Search products"
        searchPlaceholder="SEARCH SKU OR DESCRIPTION"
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
            header: "DESCRIPTION",
            render: (row: ProductRecord) => row.description,
          },
        ]}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError ? "THE PRODUCT LIST COULD NOT BE LOADED." : undefined
        }
        addedKeys={productInput ? [productInput] : []}
        emptyMessage="NO PRODUCTS"
        onSelect={(row) => setProductInput(row.id)}
        onClose={() => setProductPickerOpen(false)}
      />
    </>
  );
}
