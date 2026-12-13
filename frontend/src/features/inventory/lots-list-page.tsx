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
    return product ? `${product.sku} · ${product.description}` : "UNKNOWN PRODUCT";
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
      ? " · EXPIRED"
      : isExpiringSoon(lot)
        ? ` · ${days}D`
        : "";
    return (
      <span className="row-flags">
        <span>{formatDate(lot.expiry_date)}</span>
        {marker ? <StatusPill tone="warning">{marker.trim()}</StatusPill> : null}
      </span>
    );
  };

  const columns: DataTableColumn<LotRecord>[] = [
    {
      key: "product",
      header: "PRODUCT",
      render: (row) => productLabel(row.product_id),
    },
    {
      key: "lot",
      header: "LOT / SERIAL",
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
      header: "EXPIRY",
      render: expiryCell,
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={lotStatusTone(row.status)}>
          {lotStatusLabel(row.status)}
        </StatusPill>
      ),
    },
    {
      key: "received",
      header: "RECEIVED",
      render: (row) => formatDate(row.received_date),
    },
    {
      key: "totalQty",
      header: "TOTAL QTY",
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
      header: "LOCATION",
      render: (row) => row.location_code,
    },
    {
      key: "inventory",
      header: "INVENTORY QTY",
      numeric: true,
      render: (row) => formatQuantity(row.inventory_on_hand),
    },
    {
      key: "lot",
      header: "LOT QTY",
      numeric: true,
      render: (row) => formatQuantity(row.lot_on_hand),
    },
    {
      key: "difference",
      header: "DIFFERENCE",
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
        title="LOTS"
        subtitle="LOT AND SERIAL BALANCES BY LOCATION · FEFO / FIFO"
        breadcrumbs={[{ label: "INVENTORY" }, { label: "LOTS" }]}
        actions={
          <Link className="btn" to="/inventory/serials">
            [ SERIAL LOOKUP ]
          </Link>
        }
      />
      <KpiStrip
        label="Lot summary"
        items={[
          {
            index: "01",
            label: "LOTS",
            value: activeQuery.isPending
              ? "—"
              : String(visibleTotal),
            meta: "MATCHING CURRENT FILTERS",
            tone: "primary",
          },
          {
            index: "02",
            label: "EXPIRED",
            value: expiredQuery.isPending
              ? "—"
              : String(expiredQuery.data?.pagination.total ?? 0),
            meta: "STATUS EXPIRED · NOT SELLABLE",
            tone: "warn",
          },
          {
            index: "03",
            label: "EXPIRING SOON",
            value: bulkQuery.isPending ? "—" : String(expiringSoonCount),
            meta: `EXPIRY WITHIN ${EXPIRY_WARNING_DAYS} DAYS`,
            tone: "info",
          },
          {
            index: "04",
            label: "RECONCILIATION",
            value: reconciliationQuery.isPending
              ? "—"
              : String(reconciliationQuery.data?.mismatches ?? 0),
            meta:
              reconciliationQuery.data && reconciliationQuery.data.mismatches === 0
                ? "NO MISMATCHES"
                : "LOT VS INVENTORY MISMATCHES",
            tone: "success",
          },
        ]}
      />

      <Panel aria-labelledby="lot-expiry-title">
        <PanelHead
          title="EXPIRY WARNINGS"
          id="lot-expiry-title"
          meta={`EXPIRING WITHIN ${EXPIRY_WARNING_DAYS} DAYS FIRST`}
        />
        <PanelBody>
          <div data-testid="expiry-warning-panel">
            {expiredQuery.isPending || bulkQuery.isPending ? (
              <p className="cell-sub">LOADING EXPIRY WARNINGS.</p>
            ) : expiredLots.length === 0 && expiringSoonLots.length === 0 ? (
              <p className="cell-sub" data-testid="expiry-panel-empty">
                NO EXPIRED OR SOON-TO-EXPIRE LOTS.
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
                      <th scope="col">PRODUCT</th>
                      <th scope="col">LOT / SERIAL</th>
                      <th scope="col">EXPIRY</th>
                      <th scope="col">STATUS</th>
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
          title="LOTS AND SERIALS"
          id="lots-title"
          meta={activeQuery.data ? `${visibleTotal} RECORDS` : "LOADING"}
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
            <label htmlFor="lots-filter-status">STATUS</label>
            <Select
              id="lots-filter-status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(event.target.value as LotStatus | "")
              }
            >
              <option value="">ALL</option>
              {LOT_STATUSES.map((status) => (
                <option key={status.value} value={status.value}>
                  {status.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="lots-filter-number">LOT / SERIAL</label>
            <Input
              id="lots-filter-number"
              value={lotTextInput}
              autoComplete="off"
              placeholder="LOT OR SERIAL NUMBER"
              onChange={(event) => setLotTextInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="lots-filter-expiry">EXPIRY</label>
            <Select
              id="lots-filter-expiry"
              value={expiryInput}
              onChange={(event) =>
                setExpiryInput(event.target.value as ExpiryFilter)
              }
            >
              <option value="">ALL EXPIRY</option>
              <option value="SOON">EXPIRING IN {EXPIRY_WARNING_DAYS} DAYS</option>
              <option value="EXPIRED">EXPIRED</option>
              <option value="NONE">NO EXPIRY DATE</option>
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">[ APPLY ]</Button>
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
              [ RESET ]
            </Button>
          </div>
        </form>
        {clientFiltered ? (
          <p className="cell-sub" data-testid="lots-client-filter-note">
            LOT NUMBER AND EXPIRY FILTERS APPLY OVER THE FIRST {BULK_SIZE} LOTS
            MATCHING PRODUCT AND STATUS — THE API HAS NO SERVER-SIDE SEARCH FOR
            THEM.
          </p>
        ) : null}
        {activeQuery.isPending ? (
          <div className="empty-state">
            <strong>LOADING LOTS</strong>
            READING LOT AND SERIAL RECORDS.
          </div>
        ) : activeQuery.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(activeQuery.error, "THE LOTS COULD NOT BE LOADED.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void activeQuery.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(activeQuery.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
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
            emptyTitle={filterActive ? "NO MATCHING LOTS" : "NO LOTS"}
            emptyMessage={
              filterActive
                ? "NO MATCHES FOR THE CURRENT FILTERS."
                : "NO LOTS HAVE BEEN RECEIVED YET."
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
              unit="LOTS"
            />
          </PanelFoot>
        ) : null}
      </Panel>

      <Panel aria-labelledby="lot-reconciliation-title">
        <PanelHead
          title="LOT RECONCILIATION"
          id="lot-reconciliation-title"
          meta={
            reconciliationQuery.data
              ? `${reconciliationQuery.data.checked} CHECKED · ${reconciliationQuery.data.mismatches} MISMATCHES`
              : "LOADING"
          }
        />
        {reconciliationQuery.isPending ? (
          <div className="empty-state">
            <strong>LOADING RECONCILIATION</strong>
            COMPARING LOT BALANCES TO INVENTORY BALANCES.
          </div>
        ) : reconciliationQuery.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                reconciliationQuery.error,
                "THE RECONCILIATION COULD NOT BE LOADED.",
              )}
            </div>
          </PanelBody>
        ) : (
          <DataTable
            columns={reconciliationColumns}
            rows={reconciliationQuery.data.rows}
            getRowKey={(row) => `${row.product_id}:${row.location_id}`}
            caption="Product and location pairs where the lot balance total disagrees with the inventory balance."
            emptyTitle="NO MISMATCHES"
            emptyMessage="LOT BALANCES AGREE WITH INVENTORY BALANCES."
          />
        )}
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
      {canEdit ? null : (
        <span className="cell-sub" data-testid="lots-read-only">
          READ ONLY · inventory:lot:edit REQUIRED TO CHANGE A LOT STATUS
        </span>
      )}
    </>
  );
}
