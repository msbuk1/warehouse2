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
import { t } from "@/lib/labels";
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
      header: t("inventory.timestamp", "Timestamp"),
      render: (row) => formatTimestamp(row.created_at),
    },
    {
      key: "type",
      header: t("common.type", "Type"),
      render: (row) => (
        <StatusPill tone={TYPE_TONES[row.movement_type]}>
          {row.movement_type}
        </StatusPill>
      ),
    },
    {
      key: "product",
      header: t("common.product", "Product"),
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
      header: t("common.location", "Location"),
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
      header: t("common.qty", "Qty"),
      numeric: true,
      render: (row) => formatSignedQuantity(row.quantity_delta),
    },
    {
      key: "unitCost",
      header: t("common.unit-cost", "Unit cost"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.unit_cost),
    },
    {
      key: "document",
      header: t("common.document", "Document"),
      render: (row) => (
        <Link
          className="row-action"
          to="/inventory/documents/$documentId"
          params={{ documentId: row.stock_document_id }}
          aria-label={t(
            "inventory.view-stock-document-value",
            "View stock document {value}",
            { value: row.stock_document_id },
          )}
        >
          {t("common.view", "View")}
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
        title={t("inventory.movements", "Movements")}
        subtitle={t(
          "inventory.append-only-stock-log-every-quantity-change",
          "Append-only stock log · Every quantity change",
        )}
        breadcrumbs={[{ label: t("common.inventory", "Inventory") }, { label: t("inventory.movements", "Movements") }]}
        actions={
          canPost || canAdjust ? (
            <Link className="btn btn-primary" to="/inventory/movements/new">
              {t("inventory.new-movement", "New movement")}
            </Link>
          ) : (
            <span className="cell-sub" data-testid="stock-log-read-only">
              {t(
                "inventory.read-only-inventory-stock-post-or-inventory",
                "Read only · inventory:stock:post or inventory:stock:adjust required",
              )}
            </span>
          )
        }
      />
      <Panel aria-labelledby="stock-log-title">
        <PanelHead
          title={t("inventory.stock-log", "Stock log")}
          id="stock-log-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("inventory.stock-log-filters", "Stock log filters")}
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
            <label htmlFor="stock-log-type">{t("common.type", "Type")}</label>
            <Select
              id="stock-log-type"
              value={typeInput}
              onChange={(event) =>
                setTypeInput(event.target.value as StockLogMovementType | "")
              }
            >
              <option value="">{t("common.all", "All")}</option>
              <option value="IN">{t("inventory.in", "In")}</option>
              <option value="OUT">{t("inventory.out", "Out")}</option>
              <option value="MOVE">{t("inventory.move", "Move")}</option>
              <option value="ADJUST">{t("inventory.adjust", "Adjust")}</option>
            </Select>
          </div>
          <LookupField
            id="stock-log-product"
            label={t("common.product", "Product")}
            value={
              selectedProduct
                ? `${selectedProduct.sku} · ${selectedProduct.description}`
                : productInput && productsQuery.isPending
                  ? "Loading…"
                  : ""
            }
            placeholder={t("common.all-products", "All products")}
            onBrowse={() => setProductPickerOpen(true)}
            onClear={() => setProductInput("")}
            className="filter-field"
          />
          <div className="filter-field">
            <label htmlFor="stock-log-location">{t("common.location", "Location")}</label>
            <Select
              id="stock-log-location"
              value={locationInput}
              onChange={(event) => setLocationInput(event.target.value)}
            >
              <option value="">{t("common.all", "All")}</option>
              {locations.map((location) => (
                <option key={location.id} value={location.id}>
                  {location.code}
                  {location.name ? ` · ${location.name}` : ""}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="stock-log-from">{t("common.from", "From")}</label>
            <Input
              id="stock-log-from"
              type="date"
              value={fromInput}
              onChange={(event) => setFromInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="stock-log-to">{t("common.to", "To")}</label>
            <Input
              id="stock-log-to"
              type="date"
              value={toInput}
              onChange={(event) => setToInput(event.target.value)}
            />
          </div>
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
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
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("inventory.loading-movements", "Loading movements")}</strong>
            {t("inventory.reading-the-append-only-stock-log", "Reading the append-only stock log.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, t("inventory.the-stock-log-could-not-be-loaded", "The stock log could not be loaded."))}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
            </div>
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption={t(
              "inventory.stock-log-rows-with-timestamp-movement-type",
              "Stock log rows with timestamp, movement type, product, location, signed quantity delta, unit cost and the posting document.",
            )}
            emptyTitle={filterActive ? t("inventory.no-matching-movements", "No matching movements") : t("inventory.no-movements", "No movements")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t(
                  "inventory.no-stock-movements-have-been-posted-yet",
                  "No stock movements have been posted yet.",
                )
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
              unit={t("inventory.log-rows", "log rows")}
            />
          </PanelFoot>
        ) : null}
      </Panel>

      <EntityPicker
        open={productPickerOpen}
        title={t("common.select-product", "Select product")}
        searchLabel={t("common.search-products", "Search products")}
        searchPlaceholder={t("common.search-sku-or-description", "Search SKU or description")}
        caption={t("inventory.all-products-that-can-be-filtered-on", "All products that can be filtered on.")}
        records={products}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.sku} ${row.description}`}
        columns={[
          {
            key: "sku",
            header: t("common.sku", "SKU"),
            render: (row: ProductRecord) => <span className="sku">{row.sku}</span>,
          },
          {
            key: "description",
            header: t("common.description", "Description"),
            render: (row: ProductRecord) => row.description,
          },
        ]}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError ? t("common.the-product-list-could-not-be-loaded", "The product list could not be loaded.") : undefined
        }
        addedKeys={productInput ? [productInput] : []}
        emptyMessage={t("common.no-products", "No products")}
        onSelect={(row) => setProductInput(row.id)}
        onClose={() => setProductPickerOpen(false)}
      />
    </>
  );
}
