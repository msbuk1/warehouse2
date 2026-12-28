import { useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueries, useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Input } from "@/components/ui/input";
import { KpiStrip } from "@/components/ui/kpi";
import { LookupField } from "@/components/ui/lookup-field";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import type { ProductRecord } from "@/lib/api/catalog";
import { formatDate, sumDecimalStrings } from "@/features/ledger/format";
import { productsQueryOptions } from "@/features/master-data/queries";
import type { LotRecord, LotStatus, ReconciliationRowRecord } from "./api";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import {
  EXPIRY_WARNING_DAYS,
  LOT_STATUSES,
  daysUntil,
  formatQuantity,
  formatSignedQuantity,
  isExpiredLot,
  isExpiringSoon,
  lotDisplayNumber,
  lotStatusLabel,
  lotStatusTone,
} from "./format";
import {
  lotQueryOptions,
  lotReconciliationQueryOptions,
  lotsQueryOptions,
} from "./queries";

export interface LotsListPageProps {
  canEdit: boolean;
}

const PAGE_SIZE = 20;
const BULK_SIZE = 100;

type ExpiryFilter = "" | "SOON" | "EXPIRED" | "NONE";

interface AppliedFilters {
  productId: string;
  status: LotStatus | "";
  lotText: string;
  expiry: ExpiryFilter;
}

const EMPTY_FILTERS: AppliedFilters = {
  productId: "",
  status: "",
  lotText: "",
  expiry: "",
};

function matchesExpiry(lot: LotRecord, expiry: ExpiryFilter): boolean {
  if (expiry === "") {
    return true;
  }
  if (expiry === "EXPIRED") {
    return isExpiredLot(lot);
  }
  if (expiry === "SOON") {
    return isExpiringSoon(lot);
  }
  return lot.expiry_date === null;
}

function byExpiryAsc(a: LotRecord, b: LotRecord): number {
  if (a.expiry_date === null && b.expiry_date === null) {
    return 0;
  }
  if (a.expiry_date === null) {
    return 1;
  }
  if (b.expiry_date === null) {
    return -1;
  }
  return a.expiry_date.localeCompare(b.expiry_date);
}

export function LotsListPage({ canEdit }: LotsListPageProps) {
  const navigate = useNavigate();
  const [productInput, setProductInput] = useState("");
  const [productPickerOpen, setProductPickerOpen] = useState(false);
  const [statusInput, setStatusInput] = useState<LotStatus | "">("");
  const [lotTextInput, setLotTextInput] = useState("");
  const [expiryInput, setExpiryInput] = useState<ExpiryFilter>("");
  const [applied, setApplied] = useState<AppliedFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);

  // The lots API filters server-side by product and status only; lot-number
  // search and the expiry window therefore run over one bulk page (max page
  // size 100) in this screen and are labelled as such below.
  const clientFiltered =
    applied.lotText.trim() !== "" || applied.expiry !== "";

  const pageQuery = useQuery(
    lotsQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      productId: applied.productId || undefined,
      status: applied.status || undefined,
    }),
  );
  const bulkQuery = useQuery(
    lotsQueryOptions({
      page: 1,
      pageSize: BULK_SIZE,
      productId: applied.productId || undefined,
      status: applied.status || undefined,
    }),
  );
  const expiredQuery = useQuery(
    lotsQueryOptions({ page: 1, pageSize: BULK_SIZE, status: "EXPIRED" }),
  );
  const reconciliationQuery = useQuery(lotReconciliationQueryOptions());

  const productsQuery = useQuery(productsQueryOptions({ pageSize: 100 }));
  const products = useMemo(
    () => productsQuery.data?.data ?? [],
    [productsQuery.data?.data],
  );
  const productById = useMemo(
    () => new Map(products.map((row) => [row.id, row])),
    [products],
  );
  const productLabel = (productId: string): string => {
    const product = productById.get(productId);
    return product ? `${product.sku} · ${product.description}` : "Unknown product";
  };

  const filteredBulk = useMemo(() => {
    const text = applied.lotText.trim().toLowerCase();
    return (bulkQuery.data?.data ?? []).filter((lot) => {
      const haystack = `${lot.lot_number ?? ""} ${lot.serial_number ?? ""}`.toLowerCase();
      return (
        (text === "" || haystack.includes(text)) &&
        matchesExpiry(lot, applied.expiry)
      );
    });
  }, [bulkQuery.data?.data, applied.lotText, applied.expiry]);

  const visibleLots: LotRecord[] = clientFiltered
    ? filteredBulk.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
    : (pageQuery.data?.data ?? []);
  const visibleTotal = clientFiltered
    ? filteredBulk.length
    : (pageQuery.data?.pagination.total ?? 0);
  const activeQuery = clientFiltered ? bulkQuery : pageQuery;

  // Total quantity per lot: the list payload carries no balances, so each
  // visible lot's detail is fetched (shared cache with the detail screen).
  const lotDetailQueries = useQueries({
    queries: visibleLots.map((lot) => lotQueryOptions(lot.id)),
  });
  const totalByLotId = new Map<string, string>();
  visibleLots.forEach((lot, index) => {
    const balances = lotDetailQueries[index]?.data?.data.balances ?? [];
    totalByLotId.set(
      lot.id,
      sumDecimalStrings(balances.map((balance) => balance.qty)),
    );
  });

  const expiredLots = useMemo(
    () => [...(expiredQuery.data?.data ?? [])].sort(byExpiryAsc).slice(0, 5),
    [expiredQuery.data?.data],
  );
  const expiringSoonLots = useMemo(
    () =>
      (bulkQuery.data?.data ?? [])
        .filter((lot) => isExpiringSoon(lot))
        .sort(byExpiryAsc)
        .slice(0, 5),
    [bulkQuery.data?.data],
  );
  const expiringSoonCount = useMemo(
    () => (bulkQuery.data?.data ?? []).filter((lot) => isExpiringSoon(lot)).length,
    [bulkQuery.data?.data],
  );

  const filterActive =
    applied.productId !== "" ||
    applied.status !== "" ||
    clientFiltered;

  const selectedProduct = productInput
    ? productById.get(productInput)
    : undefined;

  const expiryCell = (lot: LotRecord) => {
    if (!lot.expiry_date) {
      return "—";
    }
    const days = daysUntil(lot.expiry_date);
    const marker = isExpiredLot(lot)
      ? "Expired"
      : isExpiringSoon(lot)
        ? `${days} ${days === 1 ? "day" : "days"} left`
        : "";
    return (
      <span className="row-flags">
        <span>{formatDate(lot.expiry_date)}</span>
        {marker ? <StatusPill tone="warning">{marker}</StatusPill> : null}
      </span>
    );
  };

  const columns: DataTableColumn<LotRecord>[] = [
    {
      key: "product",
      header: "Product",
      render: (row) => productLabel(row.product_id),
    },
    {
      key: "lot",
      header: "Lot / serial",
      render: (row) => (
        <Link
          className="row-link"
          to="/inventory/lots/$lotId"
          params={{ lotId: row.id }}
          aria-label={`View lot ${lotDisplayNumber(row)}`}
        >
          {lotDisplayNumber(row)}
        </Link>
      ),
    },
    {
      key: "expiry",
      header: "Expiry",
      render: expiryCell,
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusPill tone={lotStatusTone(row.status)}>
          {lotStatusLabel(row.status)}
        </StatusPill>
      ),
    },
    {
      key: "received",
      header: "Received",
      render: (row) => formatDate(row.received_date),
    },
    {
      key: "totalQty",
      header: "Total qty",
      numeric: true,
      render: (row) => formatQuantity(totalByLotId.get(row.id)),
    },
  ];

  const reconciliationColumns: DataTableColumn<ReconciliationRowRecord>[] = [
    {
      key: "sku",
      header: "SKU",
      render: (row) => <span className="sku">{row.sku}</span>,
    },
    {
      key: "location",
      header: "Location",
      render: (row) => row.location_code,
    },
    {
      key: "inventory",
      header: "Inventory qty",
      numeric: true,
      render: (row) => formatQuantity(row.inventory_on_hand),
    },
    {
      key: "lot",
      header: "Lot qty",
      numeric: true,
      render: (row) => formatQuantity(row.lot_on_hand),
    },
    {
      key: "difference",
      header: "Difference",
      numeric: true,
      render: (row) => formatSignedQuantity(row.difference),
    },
  ];

  const expiryRow = (lot: LotRecord) => (
    <tr key={lot.id}>
      <td>{productLabel(lot.product_id)}</td>
      <td>
        <Link
          className="row-link"
          to="/inventory/lots/$lotId"
          params={{ lotId: lot.id }}
        >
          {lotDisplayNumber(lot)}
        </Link>
      </td>
      <td>{formatDate(lot.expiry_date)}</td>
      <td>
        <StatusPill tone={lotStatusTone(lot.status)}>
          {lotStatusLabel(lot.status)}
        </StatusPill>
      </td>
    </tr>
  );

  return (
    <>
      <PageHeader
        title="Lots"
        subtitle="Lot and serial balances by location · FEFO / FIFO"
        breadcrumbs={[{ label: "Inventory" }, { label: "Lots" }]}
        actions={
          <Link className="btn" to="/inventory/serials">
            Serial lookup
          </Link>
        }
      />
      <KpiStrip
        label="Lot summary"
        items={[
          {
            index: "01",
            label: "Lots",
            value: activeQuery.isPending
              ? "—"
              : String(visibleTotal),
            meta: "Matching current filters",
            tone: "primary",
          },
          {
            index: "02",
            label: "Expired",
            value: expiredQuery.isPending
              ? "—"
              : String(expiredQuery.data?.pagination.total ?? 0),
            meta: "Status expired · Not sellable",
            tone: "warn",
          },
          {
            index: "03",
            label: "Expiring soon",
            value: bulkQuery.isPending ? "—" : String(expiringSoonCount),
            meta: `Expiry within ${EXPIRY_WARNING_DAYS} days`,
            tone: "info",
          },
          {
            index: "04",
            label: "Reconciliation",
            value: reconciliationQuery.isPending
              ? "—"
              : String(reconciliationQuery.data?.mismatches ?? 0),
            meta:
              reconciliationQuery.data && reconciliationQuery.data.mismatches === 0
                ? "No mismatches"
                : "Lot vs inventory mismatches",
            tone: "success",
          },
        ]}
      />

      <Panel aria-labelledby="lot-expiry-title">
        <PanelHead
          title="Expiry warnings"
          id="lot-expiry-title"
          meta={`Expiring within ${EXPIRY_WARNING_DAYS} days first`}
        />
        <PanelBody>
          <div data-testid="expiry-warning-panel">
            {expiredQuery.isPending || bulkQuery.isPending ? (
              <p className="cell-sub">Loading expiry warnings.</p>
            ) : expiredLots.length === 0 && expiringSoonLots.length === 0 ? (
              <p className="cell-sub" data-testid="expiry-panel-empty">
                No expired or soon-to-expire lots.
              </p>
            ) : (
              <div className="table-scroll">
                <table className="data-table">
                  <caption className="sr-only">
                    Expired lots and lots expiring within {EXPIRY_WARNING_DAYS} days,
                    soonest expiry first.
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Product</th>
                      <th scope="col">Lot / serial</th>
                      <th scope="col">Expiry</th>
                      <th scope="col">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {expiredLots.map(expiryRow)}
                    {expiringSoonLots.map(expiryRow)}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </PanelBody>
      </Panel>

      <Panel aria-labelledby="lots-title">
        <PanelHead
          title="Lots and serials"
          id="lots-title"
          meta={activeQuery.data ? `${visibleTotal} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Lot filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              productId: productInput,
              status: statusInput,
              lotText: lotTextInput,
              expiry: expiryInput,
            });
          }}
        >
          <LookupField
            id="lots-filter-product"
            label="Product"
            value={
              selectedProduct
                ? `${selectedProduct.sku} · ${selectedProduct.description}`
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
            <label htmlFor="lots-filter-status">Status</label>
            <Select
              id="lots-filter-status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(event.target.value as LotStatus | "")
              }
            >
              <option value="">All</option>
              {LOT_STATUSES.map((status) => (
                <option key={status.value} value={status.value}>
                  {status.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="lots-filter-number">Lot / serial</label>
            <Input
              id="lots-filter-number"
              value={lotTextInput}
              autoComplete="off"
              placeholder="Lot or serial number"
              onChange={(event) => setLotTextInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="lots-filter-expiry">Expiry</label>
            <Select
              id="lots-filter-expiry"
              value={expiryInput}
              onChange={(event) =>
                setExpiryInput(event.target.value as ExpiryFilter)
              }
            >
              <option value="">All expiry</option>
              <option value="SOON">Expiring in {EXPIRY_WARNING_DAYS} days</option>
              <option value="EXPIRED">Expired</option>
              <option value="NONE">No expiry date</option>
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">Apply</Button>
            <Button
              onClick={() => {
                setProductInput("");
                setStatusInput("");
                setLotTextInput("");
                setExpiryInput("");
                setApplied(EMPTY_FILTERS);
                setPage(1);
              }}
            >
              Reset
            </Button>
          </div>
        </form>
        {clientFiltered ? (
          <p className="cell-sub" data-testid="lots-client-filter-note">
            Lot number and expiry filters apply over the first {BULK_SIZE} lots
            matching product and status — the API has no server-side search for
            them.
          </p>
        ) : null}
        {activeQuery.isPending ? (
          <div className="empty-state">
            <strong>Loading lots</strong>
            Reading lot and serial records.
          </div>
        ) : activeQuery.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(activeQuery.error, "The lots could not be loaded.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void activeQuery.refetch()}>Retry</Button>
              {isUnauthenticated(activeQuery.error) ? (
                <Link className="btn" to="/login">
                  Sign in
                </Link>
              ) : null}
            </div>
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={visibleLots}
            getRowKey={(row) => row.id}
            caption="Lots and serials with product, lot or serial number, expiry, status, received date and total quantity across locations."
            emptyTitle={filterActive ? "No matching lots" : "No lots"}
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "No lots have been received yet."
            }
            onRowClick={(row) =>
              void navigate({
                to: "/inventory/lots/$lotId",
                params: { lotId: row.id },
              })
            }
          />
        )}
        {activeQuery.data ? (
          <PanelFoot>
            <Pagination
              page={page}
              pageSize={PAGE_SIZE}
              total={visibleTotal}
              onPageChange={setPage}
              unit="lots"
            />
          </PanelFoot>
        ) : null}
      </Panel>

      <Panel aria-labelledby="lot-reconciliation-title">
        <PanelHead
          title="Lot reconciliation"
          id="lot-reconciliation-title"
          meta={
            reconciliationQuery.data
              ? `${reconciliationQuery.data.checked} checked · ${reconciliationQuery.data.mismatches} mismatches`
              : "Loading"
          }
        />
        {reconciliationQuery.isPending ? (
          <div className="empty-state">
            <strong>Loading reconciliation</strong>
            Comparing lot balances to inventory balances.
          </div>
        ) : reconciliationQuery.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                reconciliationQuery.error,
                "The reconciliation could not be loaded.",
              )}
            </div>
          </PanelBody>
        ) : (
          <DataTable
            columns={reconciliationColumns}
            rows={reconciliationQuery.data.rows}
            getRowKey={(row) => `${row.product_id}:${row.location_id}`}
            caption="Product and location pairs where the lot balance total disagrees with the inventory balance."
            emptyTitle="No mismatches"
            emptyMessage="Lot balances agree with inventory balances."
          />
        )}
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
      {canEdit ? null : (
        <span className="cell-sub" data-testid="lots-read-only">
          Read only · inventory:lot:edit required to change a lot status
        </span>
      )}
    </>
  );
}
