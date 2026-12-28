import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { formatQuantity } from "@/features/inventory/format";
import { formatMoneyGBP } from "@/features/ledger/format";
import { warehousesQueryOptions } from "@/features/master-data/queries";
import { suppliersQueryOptions } from "@/features/partners/queries";
import type { GoodsReceiptListOut } from "./receiving-api";
import {
  GOODS_RECEIPT_PAGE_SIZE,
  GRN_STATUS_FILTER_OPTIONS,
  grnStatusLabel,
  grnStatusTone,
} from "./receiving-constants";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { goodsReceiptsQueryOptions } from "./receiving-queries";
import { purchaseOrdersQueryOptions } from "./queries";

export interface GoodsReceiptListPageProps {
  canCreate: boolean;
}

interface AppliedFilters {
  search: string;
  purchaseOrderId: string;
  status: string;
  dateFrom: string;
  dateTo: string;
}

const EMPTY_FILTERS: AppliedFilters = {
  search: "",
  purchaseOrderId: "",
  status: "",
  dateFrom: "",
  dateTo: "",
};

/**
 * Goods-receipt worklist (feature 10): posted/reversed receipts with PO
 * reference, supplier/warehouse names, quantities and net totals. PO and
 * supplier/warehouse cells always show codes/names, never raw GUIDs.
 */
export function GoodsReceiptListPage({ canCreate }: GoodsReceiptListPageProps) {
  const [searchInput, setSearchInput] = useState("");
  const [poInput, setPoInput] = useState("");
  const [statusInput, setStatusInput] = useState("");
  const [dateFromInput, setDateFromInput] = useState("");
  const [dateToInput, setDateToInput] = useState("");
  const [applied, setApplied] = useState<AppliedFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);

  const query = useQuery(
    goodsReceiptsQueryOptions({
      page,
      pageSize: GOODS_RECEIPT_PAGE_SIZE,
      purchaseOrderId: applied.purchaseOrderId || undefined,
      status: applied.status ? Number(applied.status) : undefined,
      search: applied.search || undefined,
      dateFrom: applied.dateFrom || undefined,
      dateTo: applied.dateTo || undefined,
    }),
  );
  const suppliersQuery = useQuery(suppliersQueryOptions({ pageSize: 100 }));
  const supplierById = useMemo(
    () => new Map((suppliersQuery.data?.data ?? []).map((row) => [row.id, row])),
    [suppliersQuery.data?.data],
  );
  const warehousesQuery = useQuery(warehousesQueryOptions({ pageSize: 100 }));
  const warehouseById = useMemo(
    () => new Map((warehousesQuery.data?.data ?? []).map((row) => [row.id, row])),
    [warehousesQuery.data?.data],
  );
  const purchaseOrdersQuery = useQuery(
    purchaseOrdersQueryOptions({ pageSize: 100 }),
  );

  const columns: DataTableColumn<GoodsReceiptListOut>[] = [
    {
      key: "documentNumber",
      header: "GRN #",
      render: (row) => <span className="sku">{row.document_number}</span>,
    },
    {
      key: "purchaseOrder",
      header: "PO #",
      render: (row) =>
        row.purchase_order_number ? (
          <Link
            className="row-link"
            to="/purchasing/purchase-orders/$purchaseOrderId"
            params={{ purchaseOrderId: row.purchase_order_id }}
          >
            {row.purchase_order_number}
          </Link>
        ) : (
          "—"
        ),
    },
    {
      key: "supplier",
      header: "Supplier",
      render: (row) => {
        const supplier = row.supplier_id
          ? supplierById.get(row.supplier_id)
          : undefined;
        return supplier ? `${supplier.code} · ${supplier.name}` : "—";
      },
    },
    {
      key: "warehouse",
      header: "Warehouse",
      render: (row) => {
        const warehouse = row.warehouse_id
          ? warehouseById.get(row.warehouse_id)
          : undefined;
        return warehouse ? warehouse.code : "—";
      },
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusPill tone={grnStatusTone(row.status)}>{grnStatusLabel(row.status)}</StatusPill>
      ),
    },
    {
      key: "receiptDate",
      header: "Receipt date",
      render: (row) => row.receipt_date,
    },
    {
      key: "reference",
      header: "Reference",
      render: (row) => row.reference ?? "—",
    },
    {
      key: "totalQuantity",
      header: "Total qty",
      numeric: true,
      render: (row) => formatQuantity(row.total_quantity),
    },
    {
      key: "netTotal",
      header: "Net total",
      numeric: true,
      render: (row) => formatMoneyGBP(row.receipt_net_total),
    },
    {
      key: "actions",
      header: "Actions",
      render: (row) => (
        <Link
          className="row-action"
          to="/purchasing/goods-receipts/$goodsReceiptId"
          params={{ goodsReceiptId: row.id }}
          aria-label={`Open ${row.document_number}`}
        >
          Open
        </Link>
      ),
    },
  ];

  const filterActive =
    applied.search !== "" ||
    applied.purchaseOrderId !== "" ||
    applied.status !== "" ||
    applied.dateFrom !== "" ||
    applied.dateTo !== "";

  return (
    <>
      <PageHeader
        title="Goods receipts"
        subtitle="Purchase to pay · Posted receipts and reversals"
        breadcrumbs={[{ label: "Purchasing" }, { label: "Goods receipts" }]}
        actions={
          canCreate ? (
            <Link
              className="btn btn-primary"
              to="/purchasing/goods-receipts/new"
              search={{ purchaseOrderId: undefined }}
            >
              New receipt
            </Link>
          ) : null
        }
      />
      <Panel aria-labelledby="grn-list-title">
        <PanelHead
          title="Goods receipt worklist"
          id="grn-list-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Goods receipt filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              search: searchInput.trim(),
              purchaseOrderId: poInput,
              status: statusInput,
              dateFrom: dateFromInput,
              dateTo: dateToInput,
            });
          }}
        >
          <div className="filter-field filter-search">
            <label className="sr-only" htmlFor="grn-list-search">
              Search goods receipts
            </label>
            <span className="search-combo">
              <span className="search-lead" aria-hidden="true">
                <Search />
              </span>
              <Input
                id="grn-list-search"
                type="search"
                placeholder="Search GRN number"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
              />
            </span>
          </div>
          <div className="filter-field">
            <label htmlFor="grn-list-po">Purchase order</label>
            <Select
              id="grn-list-po"
              aria-label="Purchase order"
              value={poInput}
              onChange={(event) => setPoInput(event.target.value)}
            >
              <option value="">All POs</option>
              {(purchaseOrdersQuery.data?.data ?? []).map((po) => (
                <option key={po.id} value={po.id}>
                  {po.document_number} · {po.supplier_name ?? po.supplier_code ?? "—"}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <span className="mini-label" id="grn-list-status-label">
              Status
            </span>
            <SegmentedControl
              label="Goods receipt status"
              options={GRN_STATUS_FILTER_OPTIONS}
              value={statusInput}
              onChange={setStatusInput}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="grn-list-date-from">From</label>
            <Input
              id="grn-list-date-from"
              aria-label="Receipt date from"
              type="date"
              value={dateFromInput}
              onChange={(event) => setDateFromInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="grn-list-date-to">To</label>
            <Input
              id="grn-list-date-to"
              aria-label="Receipt date to"
              type="date"
              value={dateToInput}
              onChange={(event) => setDateToInput(event.target.value)}
            />
          </div>
          <div className="filter-actions">
            <Button type="submit">Apply</Button>
            <Button
              onClick={() => {
                setSearchInput("");
                setPoInput("");
                setStatusInput("");
                setDateFromInput("");
                setDateToInput("");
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
            <strong>Loading goods receipts</strong>
            Reading the receipt worklist.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, "The goods receipt list could not be loaded.")}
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
            caption="Goods receipts with purchase order, supplier, warehouse, status, receipt date, total quantity and net total."
            emptyTitle={filterActive ? "No matching goods receipts" : "No goods receipts"}
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "No goods have been received yet."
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
              unit="goods receipts"
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
