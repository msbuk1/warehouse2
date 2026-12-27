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
import { formatMoneyGBP } from "@/features/ledger/format";
import { suppliersQueryOptions } from "@/features/partners/queries";
import type { PurchaseInvoiceListOut } from "./invoice-api";
import {
  INVOICE_LATE_FILTER_OPTIONS,
  INVOICE_STATUS_FILTER_OPTIONS,
  MATCH_RESULT_FILTER_OPTIONS,
  PURCHASE_INVOICE_PAGE_SIZE,
  invoiceStatusLabel,
  invoiceStatusTone,
  matchResultLabel,
  matchResultTone,
} from "./invoice-constants";
import { purchaseInvoicesQueryOptions } from "./invoice-queries";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { purchaseOrdersQueryOptions } from "./queries";

export interface PurchaseInvoiceListPageProps {
  canCreate: boolean;
}

interface AppliedFilters {
  search: string;
  purchaseOrderId: string;
  status: string;
  matchResult: string;
  isLate: string;
  dateFrom: string;
  dateTo: string;
}

const EMPTY_FILTERS: AppliedFilters = {
  search: "",
  purchaseOrderId: "",
  status: "",
  matchResult: "",
  isLate: "",
  dateFrom: "",
  dateTo: "",
};

/**
 * Purchase-invoice worklist (feature 11): recorded supplier invoices with
 * PO reference, supplier/warehouse names, match result, both dates (the
 * late flag prominent) and gross totals. Codes/names/numbers everywhere,
 * never raw GUIDs.
 */
export function PurchaseInvoiceListPage({ canCreate }: PurchaseInvoiceListPageProps) {
  const [searchInput, setSearchInput] = useState("");
  const [poInput, setPoInput] = useState("");
  const [statusInput, setStatusInput] = useState("");
  const [matchInput, setMatchInput] = useState("");
  const [lateInput, setLateInput] = useState("");
  const [dateFromInput, setDateFromInput] = useState("");
  const [dateToInput, setDateToInput] = useState("");
  const [applied, setApplied] = useState<AppliedFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);

  const query = useQuery(
    purchaseInvoicesQueryOptions({
      page,
      pageSize: PURCHASE_INVOICE_PAGE_SIZE,
      purchaseOrderId: applied.purchaseOrderId || undefined,
      status: applied.status || undefined,
      matchResult: applied.matchResult || undefined,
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
  const purchaseOrdersQuery = useQuery(purchaseOrdersQueryOptions({ pageSize: 100 }));

  const columns: DataTableColumn<PurchaseInvoiceListOut>[] = [
    {
      key: "documentNumber",
      header: "INVOICE #",
      render: (row) => <span className="sku">{row.document_number}</span>,
    },
    {
      key: "invoiceReference",
      header: "SUPPLIER REF",
      render: (row) => row.invoice_reference,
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
      header: "SUPPLIER",
      render: (row) => {
        const supplier = supplierById.get(row.supplier_id);
        return supplier ? `${supplier.code} · ${supplier.name}` : "—";
      },
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={invoiceStatusTone(row.status)} done={row.status === "PAID"}>
          {invoiceStatusLabel(row.status)}
        </StatusPill>
      ),
    },
    {
      key: "matchResult",
      header: "MATCH",
      render: (row) => (
        <StatusPill tone={matchResultTone(row.match_result)} done={row.match_result === "MATCHED"}>
          {matchResultLabel(row.match_result)}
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
            <span className="cell-sub" data-testid={`invoice-late-${row.id}`}>
              [!] LATE
            </span>
          ) : null}
        </>
      ),
    },
    {
      key: "grandTotal",
      header: "TOTAL",
      numeric: true,
      render: (row) => formatMoneyGBP(row.grand_total),
    },
    {
      key: "actions",
      header: "ACTIONS",
      render: (row) => (
        <Link
          className="row-action"
          to="/purchasing/purchase-invoices/$purchaseInvoiceId"
          params={{ purchaseInvoiceId: row.id }}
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
        title="PURCHASE INVOICES"
        subtitle="PURCHASE TO PAY · SUPPLIER INVOICES AND THREE-WAY MATCH"
        breadcrumbs={[{ label: "PURCHASING" }, { label: "PURCHASE INVOICES" }]}
        actions={
          canCreate ? (
            <Link
              className="btn btn-primary"
              to="/purchasing/purchase-invoices/new"
              search={{ purchaseOrderId: undefined }}
            >
              [ NEW INVOICE ]
            </Link>
          ) : null
        }
      />
      <Panel aria-labelledby="invoice-list-title">
        <PanelHead
          title="PURCHASE INVOICE WORKLIST"
          id="invoice-list-title"
          meta={query.data ? `${query.data.pagination.total} RECORDS` : "LOADING"}
        />
        <form
          className="filter-bar"
          aria-label="Purchase invoice filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              search: searchInput.trim(),
              purchaseOrderId: poInput,
              status: statusInput,
              matchResult: matchInput,
              isLate: lateInput,
              dateFrom: dateFromInput,
              dateTo: dateToInput,
            });
          }}
        >
          <div className="filter-field filter-search">
            <label className="sr-only" htmlFor="invoice-list-search">
              Search purchase invoices
            </label>
            <span className="search-combo">
              <span className="search-lead" aria-hidden="true">
                <Search />
              </span>
              <Input
                id="invoice-list-search"
                type="search"
                placeholder="SEARCH NUMBER OR SUPPLIER REF"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
              />
            </span>
          </div>
          <div className="filter-field">
            <label htmlFor="invoice-list-po">PURCHASE ORDER</label>
            <Select
              id="invoice-list-po"
              aria-label="Purchase order"
              value={poInput}
              onChange={(event) => setPoInput(event.target.value)}
            >
              <option value="">ALL POS</option>
              {(purchaseOrdersQuery.data?.data ?? []).map((po) => (
                <option key={po.id} value={po.id}>
                  {po.document_number} · {po.supplier_name ?? po.supplier_code ?? "—"}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="invoice-list-status">STATUS</label>
            <Select
              id="invoice-list-status"
              aria-label="Invoice status"
              value={statusInput}
              onChange={(event) => setStatusInput(event.target.value)}
            >
              {INVOICE_STATUS_FILTER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="invoice-list-match">MATCH</label>
            <Select
              id="invoice-list-match"
              aria-label="Match result"
              value={matchInput}
              onChange={(event) => setMatchInput(event.target.value)}
            >
              {MATCH_RESULT_FILTER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="invoice-list-late">TIMING</label>
            <Select
              id="invoice-list-late"
              aria-label="Late flag"
              value={lateInput}
              onChange={(event) => setLateInput(event.target.value)}
            >
              {INVOICE_LATE_FILTER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="invoice-list-date-from">FROM</label>
            <Input
              id="invoice-list-date-from"
              aria-label="Document date from"
              type="date"
              value={dateFromInput}
              onChange={(event) => setDateFromInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="invoice-list-date-to">TO</label>
            <Input
              id="invoice-list-date-to"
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
                setPoInput("");
                setStatusInput("");
                setMatchInput("");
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
            <strong>LOADING PURCHASE INVOICES</strong>
            READING THE INVOICE WORKLIST.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(query.error, "THE PURCHASE INVOICE LIST COULD NOT BE LOADED.")}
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
            caption="Purchase invoices with supplier reference, purchase order, supplier, status, match result, document and accounting dates and totals."
            emptyTitle={filterActive ? "NO MATCHING PURCHASE INVOICES" : "NO PURCHASE INVOICES"}
            emptyMessage={
              filterActive
                ? "NO MATCHES FOR THE CURRENT FILTERS."
                : "NO SUPPLIER INVOICES HAVE BEEN RECORDED YET."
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
              unit="PURCHASE INVOICES"
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
