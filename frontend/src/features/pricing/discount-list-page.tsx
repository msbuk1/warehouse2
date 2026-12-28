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
import {
  deactivateDiscount,
  discountTargetLabel,
  scopeLabel,
  validityLabel,
  type DiscountOut,
} from "./api";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { discountsQueryOptions } from "./queries";

export interface DiscountListPageProps {
  canEdit: boolean;
}

const PAGE_SIZE = 20;

export function DiscountListPage({ canEdit }: DiscountListPageProps) {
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
    useState<DiscountOut | null>(null);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const query = useQuery(
    discountsQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      search: applied.search || undefined,
      isActive: applied.isActive,
    }),
  );

  const deactivate = useMutation({
    mutationFn: (row: DiscountOut) => deactivateDiscount(row.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["pricing", "discounts"],
      });
      void queryClient.invalidateQueries({ queryKey: ["pricing", "discount"] });
      showToast("Discount deactivated. Order lines keep their discounts.");
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "The discount could not be deactivated."),
      );
    },
  });

  const columns: DataTableColumn<DiscountOut>[] = [
    {
      key: "scope",
      header: "Scope",
      render: (row) => scopeLabel(row.scope_type),
    },
    {
      key: "target",
      header: "Target",
      render: (row) => (
        <Link
          className="row-link"
          to="/sales/discounts/$discountId"
          params={{ discountId: row.id }}
        >
          {discountTargetLabel(row)}
        </Link>
      ),
    },
    {
      key: "discountPct",
      header: "Discount %",
      numeric: true,
      render: (row) => `${row.discount_pct}%`,
    },
    {
      key: "validity",
      header: "Validity",
      render: (row) => validityLabel(row.valid_from, row.valid_to),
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
            to="/sales/discounts/$discountId"
            params={{ discountId: row.id }}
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
        title="Discounts"
        subtitle="Percentage discounts · Product / type / category"
        breadcrumbs={[{ label: "Sales" }, { label: "Discounts" }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/sales/discounts/new">
              New discount
            </Link>
          ) : (
            <span className="cell-sub" data-testid="discount-list-read-only">
              Read only · sales:pricing:edit required
            </span>
          )
        }
      />
      <Panel aria-labelledby="discounts-title">
        <PanelHead
          title="Discount master"
          id="discounts-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Discount filters"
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
            <label htmlFor="discount-search">Search</label>
            <Input
              id="discount-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Search target or scope"
            />
          </div>
          <div className="filter-field">
            <label htmlFor="discount-status">Status</label>
            <Select
              id="discount-status"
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
            <strong>Loading discounts</strong>
            Reading the discount master.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, "The discount list could not be loaded.")}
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
            caption="Discounts with scope, target, percentage, validity and active status."
            emptyTitle={filterActive ? "No matching discounts" : "No discounts"}
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "No discounts have been created yet."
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
              unit="discounts"
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title="Deactivate discount"
        description={
          pendingDeactivate
            ? `${scopeLabel(pendingDeactivate.scope_type)} · ${discountTargetLabel(pendingDeactivate)} · ${pendingDeactivate.discount_pct}%. Order lines keep their discounts.`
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
