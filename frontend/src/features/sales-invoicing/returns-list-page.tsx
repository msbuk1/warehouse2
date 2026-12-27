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
      header: "RMA #",
      render: (row) => <span className="sku">{row.document_number}</span>,
    },
    { key: "rmaReference", header: "RMA REFERENCE", render: (row) => row.rma_reference },
    {
      key: "salesOrder",
      header: "SALES ORDER",
      render: (row) => orderNumberById.get(row.sales_order_id) ?? "—",
    },
    {
      key: "customer",
      header: "CUSTOMER",
      render: (row) => {
        const customer = customerById.get(row.customer_id);
        return customer ? `${customer.code} · ${customer.name}` : "—";
      },
    },
    { key: "reason", header: "REASON CODE", render: (row) => row.reason_code },
    {
      key: "status",
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={returnStatusTone(row.status)}>
          {returnStatusLabel(row.status)}
        </StatusPill>
      ),
    },
    {
      key: "stock",
      header: "STOCK",
      render: (row) =>
        row.stock_document_id ? (
          <span data-testid={`return-stock-done-${row.id}`}>STOCK ✓</span>
        ) : (
          <span>STOCK …</span>
        ),
    },
    {
      key: "credit",
      header: "CREDIT",
      render: (row) =>
        row.credit_note_id ? (
          <span data-testid={`return-credit-done-${row.id}`}>CREDIT ✓</span>
        ) : (
          <span>CREDIT …</span>
        ),
    },
    {
      key: "actions",
      header: "ACTIONS",
      render: (row) => (
        <Link
          className="row-link"
          to="/sales/sales-returns/$salesReturnId"
          params={{ salesReturnId: row.id }}
          aria-label={`Open ${row.document_number}`}
        >
          [ OPEN ]
        </Link>
      ),
    },
  ];

  const filterActive = applied.search !== "" || applied.status !== "";

  return (
    <>
      <PageHeader
        title="SALES RETURNS"
        subtitle="ORDER TO CASH · RMAS WITH STOCK AND CREDIT RECORDED SEPARATELY"
        breadcrumbs={[{ label: "SALES" }, { label: "SALES RETURNS" }]}
        actions={
          canCreate ? (
            <Link className="btn btn-primary" to="/sales/sales-returns/new">
              [ NEW RMA ]
            </Link>
          ) : null
        }
      />
      <Panel aria-labelledby="sales-return-list-title">
        <PanelHead
          title="RMA WORKLIST"
          id="sales-return-list-title"
          meta={query.data ? `${query.data.pagination.total} RECORDS` : "LOADING"}
        />
        <form
          className="filter-bar"
          aria-label="Sales return filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({ search: searchInput.trim(), status: statusInput });
          }}
        >
          <div className="filter-field filter-search">
            <label className="sr-only" htmlFor="return-list-search">
              Search sales returns
            </label>
            <span className="search-combo">
              <span className="search-lead" aria-hidden="true">
                <Search />
              </span>
              <Input
                id="return-list-search"
                type="search"
                placeholder="SEARCH RMA NUMBER OR REFERENCE"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
              />
            </span>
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
          <div className="filter-actions">
            <Button type="submit">[ APPLY ]</Button>
            <Button
              onClick={() => {
                setSearchInput("");
                setStatusInput("");
                setApplied({ search: "", status: "" });
                setPage(1);
              }}
            >
              [ RESET ]
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>LOADING SALES RETURNS</strong>
            READING THE RMA WORKLIST.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              [!] {apiErrorMessage(query.error, "THE SALES RETURN LIST COULD NOT BE LOADED.")}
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
            caption="Sales returns with RMA number and reference, sales order, customer, reason code, status and stock and credit completion states."
            emptyTitle={filterActive ? "NO MATCHING RETURNS" : "NO SALES RETURNS"}
            emptyMessage={
              filterActive
                ? "NO MATCHES FOR THE CURRENT FILTERS."
                : "OPEN RMAS APPEAR HERE."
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
              unit="SALES RETURNS"
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
