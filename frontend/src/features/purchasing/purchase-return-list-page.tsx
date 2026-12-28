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
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { formatQuantity } from "@/features/inventory/format";
import { formatMoneyGBP } from "@/features/ledger/format";
import { suppliersQueryOptions } from "@/features/partners/queries";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { purchaseInvoicesQueryOptions } from "./invoice-queries";
import {
  RETURN_PAGE_SIZE,
  RETURN_STATUS_FILTER_OPTIONS,
  paymentStatusLabel,
  paymentStatusTone,
} from "./payment-constants";
import type { PurchaseReturnListOut } from "./purchase-return-api";
import { purchaseReturnsQueryOptions } from "./purchase-return-queries";

export interface PurchaseReturnListPageProps {
  canCreate: boolean;
}

interface AppliedFilters {
  search: string;
  supplierId: string;
  status: string;
  isLate: string;
  dateFrom: string;
  dateTo: string;
}

const EMPTY_FILTERS: AppliedFilters = {
  search: "",
  supplierId: "",
  status: "",
  isLate: "",
  dateFrom: "",
  dateTo: "",
};

/**
 * Purchase-return worklist (feature 12): posted returns with supplier,
 * source invoice, debit-note number, both dates (late flag prominent)
 * and debit totals. Codes/names/numbers, never GUIDs.
 */
export function PurchaseReturnListPage({ canCreate }: PurchaseReturnListPageProps) {
  const [searchInput, setSearchInput] = useState("");
  const [supplierInput, setSupplierInput] = useState("");
  const [statusInput, setStatusInput] = useState("");
  const [lateInput, setLateInput] = useState("");
  const [dateFromInput, setDateFromInput] = useState("");
  const [dateToInput, setDateToInput] = useState("");
  const [applied, setApplied] = useState<AppliedFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);

  const query = useQuery(
    purchaseReturnsQueryOptions({
      page,
      pageSize: RETURN_PAGE_SIZE,
      supplierId: applied.supplierId || undefined,
      status: applied.status || undefined,
      isLate: applied.isLate === "" ? undefined : applied.isLate === "true",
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
  const invoicesQuery = useQuery({
    ...purchaseInvoicesQueryOptions({ pageSize: 100 }),
    retry: false,
  });
  const invoiceById = useMemo(
    () => new Map((invoicesQuery.data?.data ?? []).map((row) => [row.id, row])),
    [invoicesQuery.data?.data],
  );

  const columns: DataTableColumn<PurchaseReturnListOut>[] = [
    {
      key: "documentNumber",
      header: "Return #",
      render: (row) => <span className="sku">{row.document_number}</span>,
    },
    {
      key: "supplier",
      header: "Supplier",
      render: (row) => {
        const supplier = supplierById.get(row.supplier_id);
        return supplier ? `${supplier.code} · ${supplier.name}` : "—";
      },
    },
    {
      key: "invoice",
      header: "Invoice #",
      render: (row) => {
        const invoice = invoiceById.get(row.purchase_invoice_id);
        return invoice ? (
          <Link
            className="row-link"
            to="/purchasing/purchase-invoices/$purchaseInvoiceId"
            params={{ purchaseInvoiceId: row.purchase_invoice_id }}
          >
            {invoice.document_number}
          </Link>
        ) : (
          "—"
        );
      },
    },
    {
      key: "debitNote",
      header: "Debit note",
      render: (row) => row.debit_note_number ?? "—",
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusPill tone={paymentStatusTone(row.status)}>
          {paymentStatusLabel(row.status)}
        </StatusPill>
      ),
    },
    {
      key: "documentDate",
      header: "Document date",
      render: (row) => row.document_date,
    },
    {
      key: "accountingDate",
      header: "Accounting date",
      render: (row) => (
        <>
          {row.accounting_date}
          {row.is_late ? (
            <span className="cell-sub" data-testid={`return-late-${row.id}`}>
              Late
            </span>
          ) : null}
        </>
      ),
    },
    {
      key: "quantity",
      header: "Qty",
      numeric: true,
      render: (row) => formatQuantity(row.total_quantity),
    },
    {
      key: "grandTotal",
      header: "Debit total",
      numeric: true,
      render: (row) => formatMoneyGBP(row.grand_total),
    },
    {
      key: "actions",
      header: "Actions",
      render: (row) => (
        <Link
          className="row-action"
          to="/purchasing/purchase-returns/$purchaseReturnId"
          params={{ purchaseReturnId: row.id }}
          aria-label={`Open ${row.document_number}`}
        >
          Open
        </Link>
      ),
    },
  ];

  const filterActive = Object.values(applied).some((value) => value !== "");

  return (
    <>
      <PageHeader
        title="Purchase returns"
        subtitle="Purchase to pay · Goods back to supplier with debit notes"
        breadcrumbs={[{ label: "Purchasing" }, { label: "Purchase returns" }]}
        actions={
          canCreate ? (
            <Link
              className="btn btn-primary"
              to="/purchasing/purchase-returns/new"
              search={{ purchaseInvoiceId: undefined }}
            >
              New return
            </Link>
          ) : null
        }
      />
      <Panel aria-labelledby="return-list-title">
        <PanelHead
          title="Purchase return worklist"
          id="return-list-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Purchase return filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              search: searchInput.trim(),
              supplierId: supplierInput,
              status: statusInput,
              isLate: lateInput,
              dateFrom: dateFromInput,
              dateTo: dateToInput,
            });
          }}
        >
          <div className="filter-field filter-search">
            <label className="sr-only" htmlFor="return-list-search">
              Search purchase returns
            </label>
            <span className="search-combo">
              <span className="search-lead" aria-hidden="true">
                <Search />
              </span>
              <Input
                id="return-list-search"
                type="search"
                placeholder="Search return number"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
              />
            </span>
          </div>
          <div className="filter-field">
            <label htmlFor="return-list-supplier">Supplier</label>
            <Select
              id="return-list-supplier"
              aria-label="Supplier"
              value={supplierInput}
              onChange={(event) => setSupplierInput(event.target.value)}
            >
              <option value="">All suppliers</option>
              {(suppliersQuery.data?.data ?? []).map((supplier) => (
                <option key={supplier.id} value={supplier.id}>
                  {supplier.code} · {supplier.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="return-list-status">Status</label>
            <Select
              id="return-list-status"
              aria-label="Return status"
              value={statusInput}
              onChange={(event) => setStatusInput(event.target.value)}
            >
              {RETURN_STATUS_FILTER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="return-list-late">Timing</label>
            <Select
              id="return-list-late"
              aria-label="Late flag"
              value={lateInput}
              onChange={(event) => setLateInput(event.target.value)}
            >
              <option value="">All</option>
              <option value="false">On time</option>
              <option value="true">Late</option>
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="return-list-date-from">From</label>
            <Input
              id="return-list-date-from"
              aria-label="Document date from"
              type="date"
              value={dateFromInput}
              onChange={(event) => setDateFromInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="return-list-date-to">To</label>
            <Input
              id="return-list-date-to"
              aria-label="Document date to"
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
                setSupplierInput("");
                setStatusInput("");
                setLateInput("");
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
            <strong>Loading purchase returns</strong>
            Reading the return worklist.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, "The purchase return list could not be loaded.")}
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
            caption="Purchase returns with supplier, source invoice, debit note, status, document and accounting dates and debit totals."
            emptyTitle={filterActive ? "No matching returns" : "No purchase returns"}
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "No goods have been returned yet."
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
              unit="purchase returns"
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
