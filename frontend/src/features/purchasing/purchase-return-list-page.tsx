import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";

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
      header: "RETURN #",
      render: (row) => <span className="sku">{row.document_number}</span>,
    },
    {
      key: "supplier",
      header: "SUPPLIER",
      render: (row) => {
        const supplier = supplierById.get(row.supplier_id);
        return supplier ? `${supplier.code} · ${supplier.name}` : "—";
      },
    },
    {
      key: "invoice",
      header: "INVOICE #",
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
      header: "DEBIT NOTE",
      render: (row) => row.debit_note_number ?? "—",
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={paymentStatusTone(row.status)}>
          {paymentStatusLabel(row.status)}
        </StatusPill>
      ),
    },
    {
      key: "documentDate",
      header: "DOCUMENT DATE",
      render: (row) => row.document_date,
    },
    {
      key: "accountingDate",
      header: "ACCOUNTING DATE",
      render: (row) => (
        <>
          {row.accounting_date}
          {row.is_late ? (
            <span className="cell-sub" data-testid={`return-late-${row.id}`}>
              [!] LATE
            </span>
          ) : null}
        </>
      ),
    },
    {
      key: "quantity",
      header: "QTY",
      numeric: true,
      render: (row) => formatQuantity(row.total_quantity),
    },
    {
      key: "grandTotal",
      header: "DEBIT TOTAL",
      numeric: true,
      render: (row) => formatMoneyGBP(row.grand_total),
    },
    {
      key: "actions",
      header: "ACTIONS",
      render: (row) => (
        <Link
          className="row-action"
          to="/purchasing/purchase-returns/$purchaseReturnId"
          params={{ purchaseReturnId: row.id }}
          aria-label={`Open ${row.document_number}`}
        >
          [ OPEN ]
        </Link>
      ),
    },
  ];

  const filterActive = Object.values(applied).some((value) => value !== "");

  return (
    <>
      <PageHeader
        title="PURCHASE RETURNS"
        subtitle="PURCHASE TO PAY · GOODS BACK TO SUPPLIER WITH DEBIT NOTES"
        breadcrumbs={[{ label: "PURCHASING" }, { label: "PURCHASE RETURNS" }]}
        actions={
          canCreate ? (
            <Link
              className="btn btn-primary"
              to="/purchasing/purchase-returns/new"
              search={{ purchaseInvoiceId: undefined }}
            >
              [ NEW RETURN ]
            </Link>
          ) : null
        }
      />
      <Panel aria-labelledby="return-list-title">
        <PanelHead
          title="PURCHASE RETURN WORKLIST"
          id="return-list-title"
          meta={query.data ? `${query.data.pagination.total} RECORDS` : "LOADING"}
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
                placeholder="SEARCH RETURN NUMBER"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
              />
            </span>
          </div>
          <div className="filter-field">
            <label htmlFor="return-list-supplier">SUPPLIER</label>
            <Select
              id="return-list-supplier"
              aria-label="Supplier"
              value={supplierInput}
              onChange={(event) => setSupplierInput(event.target.value)}
            >
              <option value="">ALL SUPPLIERS</option>
              {(suppliersQuery.data?.data ?? []).map((supplier) => (
                <option key={supplier.id} value={supplier.id}>
                  {supplier.code} · {supplier.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="return-list-status">STATUS</label>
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
            <label htmlFor="return-list-late">TIMING</label>
            <Select
              id="return-list-late"
              aria-label="Late flag"
              value={lateInput}
              onChange={(event) => setLateInput(event.target.value)}
            >
              <option value="">ALL</option>
              <option value="false">ON TIME</option>
              <option value="true">LATE</option>
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="return-list-date-from">FROM</label>
            <Input
              id="return-list-date-from"
              aria-label="Document date from"
              type="date"
              value={dateFromInput}
              onChange={(event) => setDateFromInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="return-list-date-to">TO</label>
            <Input
              id="return-list-date-to"
              aria-label="Document date to"
              type="date"
              value={dateToInput}
              onChange={(event) => setDateToInput(event.target.value)}
            />
          </div>
          <div className="filter-actions">
            <Button type="submit">[ APPLY ]</Button>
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
              [ RESET ]
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>LOADING PURCHASE RETURNS</strong>
            READING THE RETURN WORKLIST.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(query.error, "THE PURCHASE RETURN LIST COULD NOT BE LOADED.")}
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
            caption="Purchase returns with supplier, source invoice, debit note, status, document and accounting dates and debit totals."
            emptyTitle={filterActive ? "NO MATCHING RETURNS" : "NO PURCHASE RETURNS"}
            emptyMessage={
              filterActive
                ? "NO MATCHES FOR THE CURRENT FILTERS."
                : "NO GOODS HAVE BEEN RETURNED YET."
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
              unit="PURCHASE RETURNS"
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
