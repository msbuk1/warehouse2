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
import { formatMoneyGBP } from "@/features/ledger/format";
import { suppliersQueryOptions } from "@/features/partners/queries";
import { t } from "@/lib/labels";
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
      header: t("common.invoice", "Invoice #"),
      render: (row) => <span className="sku">{row.document_number}</span>,
    },
    {
      key: "invoiceReference",
      header: t("purchasing.supplier-ref", "Supplier ref"),
      render: (row) => row.invoice_reference,
    },
    {
      key: "purchaseOrder",
      header: t("purchasing.po", "PO #"),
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
      header: t("common.supplier", "Supplier"),
      render: (row) => {
        const supplier = supplierById.get(row.supplier_id);
        return supplier ? `${supplier.code} · ${supplier.name}` : "—";
      },
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone={invoiceStatusTone(row.status)} done={row.status === "PAID"}>
          {invoiceStatusLabel(row.status)}
        </StatusPill>
      ),
    },
    {
      key: "matchResult",
      header: t("purchasing.match", "Match"),
      render: (row) => (
        <StatusPill tone={matchResultTone(row.match_result)} done={row.match_result === "MATCHED"}>
          {matchResultLabel(row.match_result)}
        </StatusPill>
      ),
    },
    {
      key: "documentDate",
      header: t("common.document-date", "Document date"),
      render: (row) => row.document_date,
    },
    {
      key: "accountingDate",
      header: t("common.accounting-date", "Accounting date"),
      render: (row) => (
        <>
          {row.accounting_date}
          {row.is_late ? (
            <span className="cell-sub" data-testid={`invoice-late-${row.id}`}>
              {t("purchasing.late", "Late")}
            </span>
          ) : null}
        </>
      ),
    },
    {
      key: "grandTotal",
      header: t("common.total", "Total"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.grand_total),
    },
    {
      key: "actions",
      header: t("common.actions", "Actions"),
      render: (row) => (
        <Link
          className="row-action"
          to="/purchasing/purchase-invoices/$purchaseInvoiceId"
          params={{ purchaseInvoiceId: row.id }}
          aria-label={t(
            "common.open-document-number",
            "Open {documentNumber}",
            { documentNumber: row.document_number },
          )}
        >
          {t("common.open", "Open")}
        </Link>
      ),
    },
  ];

  const filterActive = Object.values(applied).some((value) => value !== "");

  return (
    <>
      <PageHeader
        title={t("purchasing.purchase-invoices", "Purchase invoices")}
        subtitle={t(
          "purchasing.purchase-to-pay-supplier-invoices-and-three",
          "Purchase to pay · Supplier invoices and three-way match",
        )}
        breadcrumbs={[{ label: t("purchasing.purchasing", "Purchasing") }, { label: t("purchasing.purchase-invoices", "Purchase invoices") }]}
        actions={
          canCreate ? (
            <Link
              className="btn btn-primary"
              to="/purchasing/purchase-invoices/new"
              search={{ purchaseOrderId: undefined }}
            >
              {t("purchasing.new-invoice", "New invoice")}
            </Link>
          ) : null
        }
      />
      <Panel aria-labelledby="invoice-list-title">
        <PanelHead
          title={t("purchasing.purchase-invoice-worklist", "Purchase invoice worklist")}
          id="invoice-list-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("purchasing.purchase-invoice-filters", "Purchase invoice filters")}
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
              {t("purchasing.search-purchase-invoices", "Search purchase invoices")}
            </label>
            <span className="search-combo">
              <span className="search-lead" aria-hidden="true">
                <Search />
              </span>
              <Input
                id="invoice-list-search"
                type="search"
                placeholder={t("purchasing.search-number-or-supplier-ref", "Search number or supplier ref")}
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
              />
            </span>
          </div>
          <div className="filter-field">
            <label htmlFor="invoice-list-po">{t("common.purchase-order", "Purchase order")}</label>
            <Select
              id="invoice-list-po"
              aria-label={t("common.purchase-order", "Purchase order")}
              value={poInput}
              onChange={(event) => setPoInput(event.target.value)}
            >
              <option value="">{t("purchasing.all-pos", "All POs")}</option>
              {(purchaseOrdersQuery.data?.data ?? []).map((po) => (
                <option key={po.id} value={po.id}>
                  {po.document_number} · {po.supplier_name ?? po.supplier_code ?? "—"}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="invoice-list-status">{t("common.status", "Status")}</label>
            <Select
              id="invoice-list-status"
              aria-label={t("purchasing.invoice-status", "Invoice status")}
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
            <label htmlFor="invoice-list-match">{t("purchasing.match", "Match")}</label>
            <Select
              id="invoice-list-match"
              aria-label={t("purchasing.match-result", "Match result")}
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
            <label htmlFor="invoice-list-late">{t("purchasing.timing", "Timing")}</label>
            <Select
              id="invoice-list-late"
              aria-label={t("purchasing.late-flag", "Late flag")}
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
            <label htmlFor="invoice-list-date-from">{t("common.from", "From")}</label>
            <Input
              id="invoice-list-date-from"
              aria-label={t("purchasing.document-date-from", "Document date from")}
              type="date"
              value={dateFromInput}
              onChange={(event) => setDateFromInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="invoice-list-date-to">{t("common.to", "To")}</label>
            <Input
              id="invoice-list-date-to"
              aria-label={t("purchasing.document-date-to", "Document date to")}
              type="date"
              value={dateToInput}
              onChange={(event) => setDateToInput(event.target.value)}
            />
          </div>
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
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
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("purchasing.loading-purchase-invoices", "Loading purchase invoices")}</strong>
            {t("purchasing.reading-the-invoice-worklist", "Reading the invoice worklist.")}
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, t(
                "purchasing.the-purchase-invoice-list-could-not-be",
                "The purchase invoice list could not be loaded.",
              ))}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
            </div>
          </PanelBody>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption={t(
              "purchasing.purchase-invoices-with-supplier-reference-purchase-order",
              "Purchase invoices with supplier reference, purchase order, supplier, status, match result, document and accounting dates and totals.",
            )}
            emptyTitle={filterActive ? t("purchasing.no-matching-purchase-invoices", "No matching purchase invoices") : t("purchasing.no-purchase-invoices", "No purchase invoices")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t(
                  "purchasing.no-supplier-invoices-have-been-recorded-yet",
                  "No supplier invoices have been recorded yet.",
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
              unit={t("purchasing.purchase-invoices-2", "purchase invoices")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
