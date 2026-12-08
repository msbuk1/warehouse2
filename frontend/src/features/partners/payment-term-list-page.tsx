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
      showToast("PAYMENT TERM DEACTIVATED. DOCUMENTS KEEP THEIR LINK.");
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE PAYMENT TERM COULD NOT BE DEACTIVATED."),
      );
    },
  });

  const columns: DataTableColumn<PaymentTermOut>[] = [
    {
      key: "code",
      header: "CODE",
      render: (row) => <span className="sku">{row.code}</span>,
    },
    {
      key: "name",
      header: "NAME",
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
      header: "DAYS",
      numeric: true,
      render: (row) => `${row.days}`,
    },
    {
      key: "validFrom",
      header: "VALID FROM",
      render: (row) => row.valid_from ?? "—",
    },
    {
      key: "validTo",
      header: "VALID TO",
      render: (row) => row.valid_to ?? "—",
    },
    {
      key: "active",
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? "ACTIVE" : "INACTIVE"}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: "ACTION",
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/master-data/payment-terms/$paymentTermId"
            params={{ paymentTermId: row.id }}
          >
            {canEdit ? "[ EDIT ]" : "[ VIEW ]"}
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
              [ DEACTIVATE ]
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
        title="PAYMENT TERMS"
        subtitle="TERMS · DAYS · EFFECTIVE DATES"
        breadcrumbs={[{ label: "MASTER DATA" }, { label: "PAYMENT TERMS" }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/master-data/payment-terms/new">
              [ NEW TERM ]
            </Link>
          ) : (
            <span className="cell-sub" data-testid="payment-term-list-read-only">
              READ ONLY · partners:payment-term:edit REQUIRED
            </span>
          )
        }
      />
      <Panel aria-labelledby="payment-terms-title">
        <PanelHead
          title="PAYMENT TERM MASTER"
          id="payment-terms-title"
          meta={query.data ? `${query.data.pagination.total} RECORDS` : "LOADING"}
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
            <label htmlFor="payment-term-search">SEARCH</label>
            <Input
              id="payment-term-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="SEARCH CODE OR NAME"
            />
          </div>
          <div className="filter-field">
            <label htmlFor="payment-term-status">STATUS</label>
            <Select
              id="payment-term-status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(
                  event.target.value as "all" | "active" | "inactive",
                )
              }
            >
              <option value="all">ALL</option>
              <option value="active">ACTIVE</option>
              <option value="inactive">INACTIVE</option>
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">[ APPLY ]</Button>
            <Button
              onClick={() => {
                setSearchInput("");
                setStatusInput("all");
                setApplied({ search: "", isActive: undefined });
                setPage(1);
              }}
            >
              [ RESET ]
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>LOADING PAYMENT TERMS</strong>
            READING THE PAYMENT TERM MASTER.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                query.error,
                "THE PAYMENT TERM LIST COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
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
            emptyTitle={filterActive ? "NO MATCHING TERMS" : "NO PAYMENT TERMS"}
            emptyMessage={
              filterActive
                ? "NO MATCHES FOR THE CURRENT FILTERS."
                : "NO PAYMENT TERMS HAVE BEEN CREATED YET."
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
              unit="TERMS"
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title="DEACTIVATE PAYMENT TERM"
        description={
          pendingDeactivate
            ? `${pendingDeactivate.code} · ${pendingDeactivate.name}. DOCUMENTS KEEP THEIR LINK; NEW RECORDS CANNOT PICK IT.`
            : undefined
        }
        confirmLabel="[ DEACTIVATE ]"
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
