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
import { t } from "@/lib/labels";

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
      showToast(t("master-data.unit-of-measure-deactivated", "Unit of measure deactivated."));
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t(
          "master-data.the-unit-of-measure-could-not-be",
          "The unit of measure could not be deactivated.",
        )),
      );
    },
  });

  const columns: DataTableColumn<UomRecord>[] = [
    {
      key: "code",
      header: t("common.code", "Code"),
      render: (row) => <span className="sku">{row.code}</span>,
    },
    {
      key: "description",
      header: t("common.description", "Description"),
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
      header: t("master-data.precision", "Precision"),
      numeric: true,
      render: (row) => t("master-data.precision-dp", "{precision} dp", { precision: row.precision }),
    },
    {
      key: "base",
      header: t("master-data.base-uom", "Base UOM"),
      render: (row) =>
        row.base_uom_id ? (uomCodes.get(row.base_uom_id) ?? "—") : "—",
    },
    {
      key: "factor",
      header: t("master-data.factor", "Factor"),
      numeric: true,
      render: (row) => row.conversion_factor ?? "—",
    },
    {
      key: "active",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? t("common.active", "Active") : t("common.inactive", "Inactive")}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: t("common.action", "Action"),
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/master-data/uoms/$uomId"
            params={{ uomId: row.id }}
          >
            {canEdit ? t("common.edit", "Edit") : t("common.view", "View")}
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
              {t("common.action-deactivate", "Deactivate")}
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
        title={t("master-data.units-of-measure", "Units of measure")}
        subtitle={t(
          "master-data.codes-decimal-precision-base-conversion",
          "Codes · Decimal precision · Base conversion",
        )}
        breadcrumbs={[{ label: t("common.master-data-2", "Master data") }, { label: t("master-data.units-of-measure", "Units of measure") }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/master-data/uoms/new">
              {t("master-data.new-uom", "New UOM")}
            </Link>
          ) : (
            <span className="cell-sub" data-testid="uom-list-read-only">
              {t("master-data.read-only-catalog-uom-edit-required", "Read only · catalog:uom:edit required")}
            </span>
          )
        }
      />
      <Panel aria-labelledby="uoms-title">
        <PanelHead
          title={t("master-data.unit-master", "Unit master")}
          id="uoms-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("master-data.unit-of-measure-filters", "Unit of measure filters")}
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
            <label htmlFor="uom-search">{t("common.search", "Search")}</label>
            <Input
              id="uom-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder={t("master-data.search-code-or-description", "Search code or description")}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="uom-status">{t("common.status", "Status")}</label>
            <Select
              id="uom-status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(
                  event.target.value as "all" | "active" | "inactive",
                )
              }
            >
              <option value="all">{t("common.all", "All")}</option>
              <option value="active">{t("common.active", "Active")}</option>
              <option value="inactive">{t("common.inactive", "Inactive")}</option>
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
            <Button
              onClick={() => {
                setSearchInput("");
                setStatusInput("all");
                setApplied({ search: "", isActive: undefined });
                setPage(1);
              }}
            >
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("master-data.loading-units-of-measure", "Loading units of measure")}</strong>
            {t("master-data.reading-the-unit-master", "Reading the unit master.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t("master-data.the-unit-list-could-not-be-loaded", "The unit list could not be loaded."),
              )}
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
              "master-data.units-of-measure-with-code-description-quantity",
              "Units of measure with code, description, quantity precision, optional base unit, conversion factor and active status.",
            )}
            emptyTitle={filterActive ? t("master-data.no-matching-units", "No matching units") : t("master-data.no-units-of-measure", "No units of measure")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t(
                  "master-data.no-units-of-measure-have-been-created",
                  "No units of measure have been created yet.",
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
              unit={t("master-data.units", "units")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title={t("master-data.deactivate-unit-of-measure", "Deactivate unit of measure")}
        description={
          pendingDeactivate
            ? t(
              "master-data.pending-deactivate-description-existing-quantities-keep-thei",
              "{pendingDeactivate} · {description}. Existing quantities keep their precision.",
              { pendingDeactivate: pendingDeactivate.code, description: pendingDeactivate.description },
            )
            : undefined
        }
        confirmLabel={t("common.action-deactivate", "Deactivate")}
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
