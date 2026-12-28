import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { deactivatePaymentTerm, type PaymentTermOut } from "./api";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { paymentTermsQueryOptions } from "./queries";

export interface PaymentTermListPageProps {
  canEdit: boolean;
}

const PAGE_SIZE = 20;

export function PaymentTermListPage({ canEdit }: PaymentTermListPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [searchInput, setSearchInput] = useState("");
  const [statusInput, setStatusInput] = useState<"all" | "active" | "inactive">(
    "all",
  );
  const [applied, setApplied] = useState<{
    search: string;
    isActive: boolean | undefined;
  }>({ search: "", isActive: undefined });
  const [page, setPage] = useState(1);
  const [pendingDeactivate, setPendingDeactivate] =
    useState<PaymentTermOut | null>(null);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const query = useQuery(
    paymentTermsQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      search: applied.search || undefined,
      isActive: applied.isActive,
    }),
  );

  const deactivate = useMutation({
    mutationFn: (term: PaymentTermOut) => deactivatePaymentTerm(term.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["partners", "payment-terms"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["partners", "payment-term"],
      });
      showToast("Payment term deactivated. Documents keep their link.");
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "The payment term could not be deactivated."),
      );
    },
  });

  const columns: DataTableColumn<PaymentTermOut>[] = [
    {
      key: "code",
      header: "Code",
      render: (row) => <span className="sku">{row.code}</span>,
    },
    {
      key: "name",
      header: "Name",
      render: (row) => (
        <Link
          className="row-link"
          to="/master-data/payment-terms/$paymentTermId"
          params={{ paymentTermId: row.id }}
        >
          {row.name}
        </Link>
      ),
    },
    {
      key: "days",
      header: "Days",
      numeric: true,
      render: (row) => `${row.days}`,
    },
    {
      key: "validFrom",
      header: "Valid from",
      render: (row) => row.valid_from ?? "—",
    },
    {
      key: "validTo",
      header: "Valid to",
      render: (row) => row.valid_to ?? "—",
    },
    {
      key: "active",
      header: "Status",
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? "Active" : "Inactive"}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: "Action",
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/master-data/payment-terms/$paymentTermId"
            params={{ paymentTermId: row.id }}
          >
            {canEdit ? "Edit" : "View"}
          </Link>
          {canEdit && row.is_active ? (
            <button
              type="button"
              className="row-action"
              onClick={() => {
                setDeactivateError(null);
                setPendingDeactivate(row);
              }}
            >
              Deactivate
            </button>
          ) : null}
        </span>
      ),
    },
  ];

  const filterActive = applied.search !== "" || applied.isActive !== undefined;

  return (
    <>
      <PageHeader
        title="Payment terms"
        subtitle="Terms · Days · Effective dates"
        breadcrumbs={[{ label: "Master data" }, { label: "Payment terms" }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/master-data/payment-terms/new">
              New term
            </Link>
          ) : (
            <span className="cell-sub" data-testid="payment-term-list-read-only">
              Read only · partners:payment-term:edit required
            </span>
          )
        }
      />
      <Panel aria-labelledby="payment-terms-title">
        <PanelHead
          title="Payment term master"
          id="payment-terms-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Payment term filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              search: searchInput.trim(),
              isActive:
                statusInput === "active"
                  ? true
                  : statusInput === "inactive"
                    ? false
                    : undefined,
            });
          }}
        >
          <div className="filter-field filter-search">
            <label htmlFor="payment-term-search">Search</label>
            <Input
              id="payment-term-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Search code or name"
            />
          </div>
          <div className="filter-field">
            <label htmlFor="payment-term-status">Status</label>
            <Select
              id="payment-term-status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(
                  event.target.value as "all" | "active" | "inactive",
                )
              }
            >
              <option value="all">All</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">Apply</Button>
            <Button
              onClick={() => {
                setSearchInput("");
                setStatusInput("all");
                setApplied({ search: "", isActive: undefined });
                setPage(1);
              }}
            >
              Reset
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading payment terms</strong>
            Reading the payment term master.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                "The payment term list could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>Retry</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  Sign in
                </Link>
              ) : null}
            </div>
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption="Payment terms with code, name, days, effective dates and active status."
            emptyTitle={filterActive ? "No matching terms" : "No payment terms"}
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "No payment terms have been created yet."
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
              unit="terms"
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title="Deactivate payment term"
        description={
          pendingDeactivate
            ? `${pendingDeactivate.code} · ${pendingDeactivate.name}. Documents keep their link; new records cannot pick it.`
            : undefined
        }
        confirmLabel="Deactivate"
        busy={deactivate.isPending}
        error={deactivateError}
        onConfirm={() => {
          if (pendingDeactivate) {
            deactivate.mutate(pendingDeactivate);
          }
        }}
        onClose={() => {
          if (!deactivate.isPending) {
            setPendingDeactivate(null);
            setDeactivateError(null);
          }
        }}
      />
    </>
  );
}
