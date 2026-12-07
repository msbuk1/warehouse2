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
      showToast("UNIT OF MEASURE DEACTIVATED.");
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE UNIT OF MEASURE COULD NOT BE DEACTIVATED."),
      );
    },
  });

  const columns: DataTableColumn<UomRecord>[] = [
    {
      key: "code",
      header: "CODE",
      render: (row) => <span className="sku">{row.code}</span>,
    },
    {
      key: "description",
      header: "DESCRIPTION",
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
      header: "PRECISION",
      numeric: true,
      render: (row) => `${row.precision} DP`,
    },
    {
      key: "base",
      header: "BASE UOM",
      render: (row) =>
        row.base_uom_id ? (uomCodes.get(row.base_uom_id) ?? "—") : "—",
    },
    {
      key: "factor",
      header: "FACTOR",
      numeric: true,
      render: (row) => row.conversion_factor ?? "—",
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
            to="/master-data/uoms/$uomId"
            params={{ uomId: row.id }}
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
        title="UNITS OF MEASURE"
        subtitle="CODES · DECIMAL PRECISION · BASE CONVERSION"
        breadcrumbs={[{ label: "MASTER DATA" }, { label: "UNITS OF MEASURE" }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/master-data/uoms/new">
              [ NEW UOM ]
            </Link>
          ) : (
            <span className="cell-sub" data-testid="uom-list-read-only">
              READ ONLY · catalog:uom:edit REQUIRED
            </span>
          )
        }
      />
      <Panel aria-labelledby="uoms-title">
        <PanelHead
          title="UNIT MASTER"
          id="uoms-title"
          meta={query.data ? `${query.data.pagination.total} RECORDS` : "LOADING"}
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
            <label htmlFor="uom-search">SEARCH</label>
            <Input
              id="uom-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="SEARCH CODE OR DESCRIPTION"
            />
          </div>
          <div className="filter-field">
            <label htmlFor="uom-status">STATUS</label>
            <Select
              id="uom-status"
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
            <strong>LOADING UNITS OF MEASURE</strong>
            READING THE UNIT MASTER.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                query.error,
                "THE UNIT LIST COULD NOT BE LOADED.",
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
            caption="Units of measure with code, description, quantity precision, optional base unit, conversion factor and active status."
            emptyTitle={filterActive ? "NO MATCHING UNITS" : "NO UNITS OF MEASURE"}
            emptyMessage={
              filterActive
                ? "NO MATCHES FOR THE CURRENT FILTERS."
                : "NO UNITS OF MEASURE HAVE BEEN CREATED YET."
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
              unit="UNITS"
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title="DEACTIVATE UNIT OF MEASURE"
        description={
          pendingDeactivate
            ? `${pendingDeactivate.code} · ${pendingDeactivate.description}. EXISTING QUANTITIES KEEP THEIR PRECISION.`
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
