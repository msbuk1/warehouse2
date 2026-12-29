import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { formatMoneyGBP } from "@/features/ledger/format";
import { formatTimestamp } from "@/features/inventory/format";
import { warehousesQueryOptions } from "@/features/master-data/queries";
import { t } from "@/lib/labels";
import type { StockCountRecord, StockCountStatus } from "./api";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import {
  STOCK_COUNT_STATUSES,
  scopeSummary,
  stockCountStatusDone,
  stockCountStatusTone,
} from "./format";
import { countsListQueryOptions } from "./queries";

export interface CountsListPageProps {
  canCreate: boolean;
}

const PAGE_SIZE = 20;

interface AppliedFilters {
  warehouseId: string;
  status: StockCountStatus | "";
}

const EMPTY_FILTERS: AppliedFilters = { warehouseId: "", status: "" };

export function CountsListPage({ canCreate }: CountsListPageProps) {
  const [warehouseInput, setWarehouseInput] = useState("");
  const [statusInput, setStatusInput] = useState<StockCountStatus | "">("");
  const [applied, setApplied] = useState<AppliedFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);

  const query = useQuery(
    countsListQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      warehouseId: applied.warehouseId || undefined,
      status: applied.status || undefined,
    }),
  );
  const warehousesQuery = useQuery(warehousesQueryOptions({ pageSize: 100 }));
  const warehouseById = useMemo(
    () =>
      new Map(
        (warehousesQuery.data?.data ?? []).map((row) => [
          row.id,
          `${row.code} · ${row.name}`,
        ]),
      ),
    [warehousesQuery.data?.data],
  );

  const filterActive = applied.warehouseId !== "" || applied.status !== "";

  const columns: DataTableColumn<StockCountRecord>[] = [
    {
      key: "number",
      header: t("counts.number", "Number"),
      render: (row) => (
        <Link
          className="row-link"
          to="/inventory/counts/$sessionId"
          params={{ sessionId: row.id }}
        >
          {row.document_number}
        </Link>
      ),
    },
    {
      key: "warehouse",
      header: t("common.warehouse", "Warehouse"),
      render: (row) =>
        warehouseById.get(row.warehouse_id) ??
        row.warehouse_code ??
        row.warehouse_id.slice(0, 8),
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill
          tone={stockCountStatusTone(row.status)}
          done={stockCountStatusDone(row.status)}
        >
          {row.status}
        </StatusPill>
      ),
    },
    {
      key: "scope",
      header: t("common.scope", "Scope"),
      render: (row) => scopeSummary(row),
    },
    {
      key: "snapshot",
      header: t("counts.snapshot", "Snapshot"),
      render: (row) => formatTimestamp(row.snapshot_at),
    },
    {
      key: "submitted",
      header: t("counts.submitted", "Submitted"),
      render: (row) => formatTimestamp(row.submitted_at),
    },
    {
      key: "updated",
      header: t("common.updated", "Updated"),
      render: (row) => formatTimestamp(row.updated_at),
    },
    {
      key: "lines",
      header: t("common.lines", "Lines"),
      render: (row) => (
        <span className="cell-sub">
          {t(
            "counts.counted-line-count-counted-blank-line-count-blank",
            "{countedLineCount} counted · {blankLineCount} blank",
            { countedLineCount: row.counted_line_count, blankLineCount: row.blank_line_count },
          )}
        </span>
      ),
    },
    {
      key: "variance",
      header: t("counts.variance-value", "Variance value"),
      numeric: true,
      // Server-gated (blind while counting for non-approvers): null shows —.
      render: (row) => formatMoneyGBP(row.variance_value_at_submit),
    },
  ];

  return (
    <>
      <PageHeader
        title={t("counts.stock-counts", "Stock counts")}
        subtitle={t(
          "counts.count-submit-approve-post-the-variance",
          "Count · Submit · Approve · Post the variance",
        )}
        breadcrumbs={[{ label: t("common.inventory", "Inventory") }, { label: t("counts.counts", "Counts") }]}
        actions={
          canCreate ? (
            <Link className="btn btn-primary" to="/inventory/counts/new">
              {t("counts.new-count", "New count")}
            </Link>
          ) : (
            <span className="cell-sub" data-testid="counts-read-only">
              {t(
                "counts.read-only-inventory-count-create-required",
                "Read only · inventory:count:create required",
              )}
            </span>
          )
        }
      />
      <Panel aria-labelledby="stock-counts-title">
        <PanelHead
          title={t("counts.stock-counts", "Stock counts")}
          id="stock-counts-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("counts.stock-count-filters", "Stock count filters")}
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({ warehouseId: warehouseInput, status: statusInput });
          }}
        >
          <div className="filter-field">
            <label htmlFor="counts-filter-warehouse">{t("common.warehouse", "Warehouse")}</label>
            <Select
              id="counts-filter-warehouse"
              aria-label={t("common.warehouse", "Warehouse")}
              value={warehouseInput}
              onChange={(event) => setWarehouseInput(event.target.value)}
            >
              <option value="">{t("common.all", "All")}</option>
              {(warehousesQuery.data?.data ?? []).map((warehouse) => (
                <option key={warehouse.id} value={warehouse.id}>
                  {warehouse.code} · {warehouse.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="counts-filter-status">{t("common.status", "Status")}</label>
            <Select
              id="counts-filter-status"
              aria-label={t("common.status", "Status")}
              value={statusInput}
              onChange={(event) =>
                setStatusInput(event.target.value as StockCountStatus | "")
              }
            >
              <option value="">{t("common.all", "All")}</option>
              {STOCK_COUNT_STATUSES.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
            <Button
              onClick={() => {
                setWarehouseInput("");
                setStatusInput("");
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
            <strong>{t("counts.loading-stock-counts", "Loading stock counts")}</strong>
            {t("counts.reading-count-sessions", "Reading count sessions.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, t("counts.the-stock-counts-could-not-be-loaded", "The stock counts could not be loaded."))}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
            </div>
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption={t(
              "counts.stock-count-sessions-with-number-warehouse-status",
              "Stock count sessions with number, warehouse, status, scope, snapshot and submitted times and variance value.",
            )}
            emptyTitle={filterActive ? t("counts.no-matching-counts", "No matching counts") : t("counts.no-stock-counts", "No stock counts")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t("counts.no-stock-count-has-been-opened-yet", "No stock count has been opened yet.")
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
              unit={t("counts.count-sessions", "count sessions")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
