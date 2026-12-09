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
      showToast("DISCOUNT DEACTIVATED. ORDER LINES KEEP THEIR DISCOUNTS.");
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE DISCOUNT COULD NOT BE DEACTIVATED."),
      );
    },
  });

  const columns: DataTableColumn<DiscountOut>[] = [
    {
      key: "scope",
      header: "SCOPE",
      render: (row) => scopeLabel(row.scope_type),
    },
    {
      key: "target",
      header: "TARGET",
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
      header: "DISCOUNT %",
      numeric: true,
      render: (row) => `${row.discount_pct}%`,
    },
    {
      key: "validity",
      header: "VALIDITY",
      render: (row) => validityLabel(row.valid_from, row.valid_to),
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
            to="/sales/discounts/$discountId"
            params={{ discountId: row.id }}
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
        title="DISCOUNTS"
        subtitle="PERCENTAGE DISCOUNTS · PRODUCT / TYPE / CATEGORY"
        breadcrumbs={[{ label: "SALES" }, { label: "DISCOUNTS" }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/sales/discounts/new">
              [ NEW DISCOUNT ]
            </Link>
          ) : (
            <span className="cell-sub" data-testid="discount-list-read-only">
              READ ONLY · sales:pricing:edit REQUIRED
            </span>
          )
        }
      />
      <Panel aria-labelledby="discounts-title">
        <PanelHead
          title="DISCOUNT MASTER"
          id="discounts-title"
          meta={query.data ? `${query.data.pagination.total} RECORDS` : "LOADING"}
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
            <label htmlFor="discount-search">SEARCH</label>
            <Input
              id="discount-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="SEARCH TARGET OR SCOPE"
            />
          </div>
          <div className="filter-field">
            <label htmlFor="discount-status">STATUS</label>
            <Select
              id="discount-status"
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
            <strong>LOADING DISCOUNTS</strong>
            READING THE DISCOUNT MASTER.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(query.error, "THE DISCOUNT LIST COULD NOT BE LOADED.")}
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
            caption="Discounts with scope, target, percentage, validity and active status."
            emptyTitle={filterActive ? "NO MATCHING DISCOUNTS" : "NO DISCOUNTS"}
            emptyMessage={
              filterActive
                ? "NO MATCHES FOR THE CURRENT FILTERS."
                : "NO DISCOUNTS HAVE BEEN CREATED YET."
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
              unit="DISCOUNTS"
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title="DEACTIVATE DISCOUNT"
        description={
          pendingDeactivate
            ? `${scopeLabel(pendingDeactivate.scope_type)} · ${discountTargetLabel(pendingDeactivate)} · ${pendingDeactivate.discount_pct}%. ORDER LINES KEEP THEIR DISCOUNTS.`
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
