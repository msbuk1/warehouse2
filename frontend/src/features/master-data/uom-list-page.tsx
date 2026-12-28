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
import type { UomRecord } from "@/lib/api/catalog";
import { deactivateUom } from "@/lib/api/catalog";
import {
  apiErrorMessage,
  isUnauthenticated,
} from "@/features/master-data/errors";
import {
  uomsQueryOptions,
} from "@/features/master-data/queries";

export interface UomListPageProps {
  canEdit: boolean;
}

const PAGE_SIZE = 20;

export function UomListPage({ canEdit }: UomListPageProps) {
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
  const [pendingDeactivate, setPendingDeactivate] = useState<UomRecord | null>(
    null,
  );
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const query = useQuery(
    uomsQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      search: applied.search || undefined,
      isActive: applied.isActive,
    }),
  );

  const allUomsQuery = useQuery(uomsQueryOptions({ pageSize: 100 }));

  const uomCodes = new Map(
    (allUomsQuery.data?.data ?? []).map((uom) => [uom.id, uom.code]),
  );

  const deactivate = useMutation({
    mutationFn: (uom: UomRecord) => deactivateUom(uom.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["master-data", "uoms"] });
      void queryClient.invalidateQueries({ queryKey: ["master-data", "uom"] });
      showToast("Unit of measure deactivated.");
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "The unit of measure could not be deactivated."),
      );
    },
  });

  const columns: DataTableColumn<UomRecord>[] = [
    {
      key: "code",
      header: "Code",
      render: (row) => <span className="sku">{row.code}</span>,
    },
    {
      key: "description",
      header: "Description",
      render: (row) => (
        <Link
          className="row-link"
          to="/master-data/uoms/$uomId"
          params={{ uomId: row.id }}
        >
          {row.description}
        </Link>
      ),
    },
    {
      key: "precision",
      header: "Precision",
      numeric: true,
      render: (row) => `${row.precision} dp`,
    },
    {
      key: "base",
      header: "Base UOM",
      render: (row) =>
        row.base_uom_id ? (uomCodes.get(row.base_uom_id) ?? "—") : "—",
    },
    {
      key: "factor",
      header: "Factor",
      numeric: true,
      render: (row) => row.conversion_factor ?? "—",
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
            to="/master-data/uoms/$uomId"
            params={{ uomId: row.id }}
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
        title="Units of measure"
        subtitle="Codes · Decimal precision · Base conversion"
        breadcrumbs={[{ label: "Master data" }, { label: "Units of measure" }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/master-data/uoms/new">
              New UOM
            </Link>
          ) : (
            <span className="cell-sub" data-testid="uom-list-read-only">
              Read only · catalog:uom:edit required
            </span>
          )
        }
      />
      <Panel aria-labelledby="uoms-title">
        <PanelHead
          title="Unit master"
          id="uoms-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Unit of measure filters"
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
            <label htmlFor="uom-search">Search</label>
            <Input
              id="uom-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Search code or description"
            />
          </div>
          <div className="filter-field">
            <label htmlFor="uom-status">Status</label>
            <Select
              id="uom-status"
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
            <strong>Loading units of measure</strong>
            Reading the unit master.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                "The unit list could not be loaded.",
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
            caption="Units of measure with code, description, quantity precision, optional base unit, conversion factor and active status."
            emptyTitle={filterActive ? "No matching units" : "No units of measure"}
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "No units of measure have been created yet."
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
              unit="units"
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title="Deactivate unit of measure"
        description={
          pendingDeactivate
            ? `${pendingDeactivate.code} · ${pendingDeactivate.description}. Existing quantities keep their precision.`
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
