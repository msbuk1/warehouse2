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
import { customersQueryOptions } from "@/features/partners/queries";
import { salesOrdersQueryOptions } from "@/features/sales/queries";
import { t } from "@/lib/labels";
import type { SalesReturnListOut } from "./api";
import {
  RETURN_PAGE_SIZE,
  RETURN_STATUS_FILTER_OPTIONS,
  returnStatusLabel,
  returnStatusTone,
} from "./constants";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { salesReturnsQueryOptions } from "./queries";

export interface ReturnsListPageProps {
  canCreate: boolean;
}

/** Sales returns / RMA worklist with the two completion states. */
export function ReturnsListPage({ canCreate }: ReturnsListPageProps) {
  const [searchInput, setSearchInput] = useState("");
  const [statusInput, setStatusInput] = useState("");
  const [applied, setApplied] = useState({ search: "", status: "" });
  const [page, setPage] = useState(1);

  const query = useQuery(
    salesReturnsQueryOptions({
      page,
      pageSize: RETURN_PAGE_SIZE,
      search: applied.search || undefined,
      status: applied.status || undefined,
    }),
  );
  const ordersQuery = useQuery(salesOrdersQueryOptions({ pageSize: 100 }));
  const orderNumberById = useMemo(
    () =>
      new Map(
        (ordersQuery.data?.data ?? []).map((row) => [row.id, row.document_number]),
      ),
    [ordersQuery.data?.data],
  );
  const customersQuery = useQuery(customersQueryOptions({ pageSize: 100 }));
  const customerById = useMemo(
    () => new Map((customersQuery.data?.data ?? []).map((row) => [row.id, row])),
    [customersQuery.data?.data],
  );

  const columns: DataTableColumn<SalesReturnListOut>[] = [
    {
      key: "documentNumber",
      header: t("sales-invoicing.rma", "RMA #"),
      render: (row) => <span className="sku">{row.document_number}</span>,
    },
    { key: "rmaReference", header: t("sales-invoicing.rma-reference", "RMA reference"), render: (row) => row.rma_reference },
    {
      key: "salesOrder",
      header: t("common.sales-order", "Sales order"),
      render: (row) => orderNumberById.get(row.sales_order_id) ?? "—",
    },
    {
      key: "customer",
      header: t("common.customer", "Customer"),
      render: (row) => {
        const customer = customerById.get(row.customer_id);
        return customer ? `${customer.code} · ${customer.name}` : "—";
      },
    },
    { key: "reason", header: t("sales-invoicing.reason-code-2", "Reason code"), render: (row) => row.reason_code },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone={returnStatusTone(row.status)}>
          {returnStatusLabel(row.status)}
        </StatusPill>
      ),
    },
    {
      key: "stock",
      header: t("sales-invoicing.stock", "Stock"),
      render: (row) =>
        row.stock_document_id ? (
          <span data-testid={`return-stock-done-${row.id}`}>{t("sales-invoicing.stock-2", "Stock ✓")}</span>
        ) : (
          <span>{t("sales-invoicing.stock-3", "Stock …")}</span>
        ),
    },
    {
      key: "credit",
      header: t("common.credit", "Credit"),
      render: (row) =>
        row.credit_note_id ? (
          <span data-testid={`return-credit-done-${row.id}`}>{t("sales-invoicing.credit", "Credit ✓")}</span>
        ) : (
          <span>{t("sales-invoicing.credit-2", "Credit …")}</span>
        ),
    },
    {
      key: "actions",
      header: t("common.actions", "Actions"),
      render: (row) => (
        <Link
          className="row-link"
          to="/sales/sales-returns/$salesReturnId"
          params={{ salesReturnId: row.id }}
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

  const filterActive = applied.search !== "" || applied.status !== "";

  return (
    <>
      <PageHeader
        title={t("sales-invoicing.sales-returns", "Sales returns")}
        subtitle={t(
          "sales-invoicing.order-to-cash-rmas-with-stock-and",
          "Order to cash · RMAs with stock and credit recorded separately",
        )}
        breadcrumbs={[{ label: t("common.sales", "Sales") }, { label: t("sales-invoicing.sales-returns", "Sales returns") }]}
        actions={
          canCreate ? (
            <Link className="btn btn-primary" to="/sales/sales-returns/new">
              {t("sales-invoicing.new-rma", "New RMA")}
            </Link>
          ) : null
        }
      />
      <Panel aria-labelledby="sales-return-list-title">
        <PanelHead
          title={t("sales-invoicing.rma-worklist", "RMA worklist")}
          id="sales-return-list-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("sales-invoicing.sales-return-filters", "Sales return filters")}
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({ search: searchInput.trim(), status: statusInput });
          }}
        >
          <div className="filter-field filter-search">
            <label className="sr-only" htmlFor="return-list-search">
              {t("sales-invoicing.search-sales-returns", "Search sales returns")}
            </label>
            <span className="search-combo">
              <span className="search-lead" aria-hidden="true">
                <Search />
              </span>
              <Input
                id="return-list-search"
                type="search"
                placeholder={t("sales-invoicing.search-rma-number-or-reference", "Search RMA number or reference")}
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
              />
            </span>
          </div>
          <div className="filter-field">
            <label htmlFor="return-list-status">{t("common.status", "Status")}</label>
            <Select
              id="return-list-status"
              aria-label={t("sales-invoicing.return-status", "Return status")}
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
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
            <Button
              onClick={() => {
                setSearchInput("");
                setStatusInput("");
                setApplied({ search: "", status: "" });
                setPage(1);
              }}
            >
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("sales-invoicing.loading-sales-returns", "Loading sales returns")}</strong>
            {t("sales-invoicing.reading-the-rma-worklist", "Reading the RMA worklist.")}
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, t(
                "sales-invoicing.the-sales-return-list-could-not-be",
                "The sales return list could not be loaded.",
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
              "sales-invoicing.sales-returns-with-rma-number-and-reference",
              "Sales returns with RMA number and reference, sales order, customer, reason code, status and stock and credit completion states.",
            )}
            emptyTitle={filterActive ? t("sales-invoicing.no-matching-returns", "No matching returns") : t("sales-invoicing.no-sales-returns", "No sales returns")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t("sales-invoicing.open-rmas-appear-here", "Open RMAs appear here.")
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
              unit={t("sales-invoicing.sales-returns-2", "sales returns")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
