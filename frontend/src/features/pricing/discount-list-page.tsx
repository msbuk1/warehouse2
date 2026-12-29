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
import { t } from "@/lib/labels";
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
      showToast(t(
        "pricing.discount-deactivated-order-lines-keep-their-discounts",
        "Discount deactivated. Order lines keep their discounts.",
      ));
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t("pricing.the-discount-could-not-be-deactivated", "The discount could not be deactivated.")),
      );
    },
  });

  const columns: DataTableColumn<DiscountOut>[] = [
    {
      key: "scope",
      header: t("common.scope", "Scope"),
      render: (row) => scopeLabel(row.scope_type),
    },
    {
      key: "target",
      header: t("pricing.target", "Target"),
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
      header: t("pricing.discount", "Discount %"),
      numeric: true,
      render: (row) => `${row.discount_pct}%`,
    },
    {
      key: "validity",
      header: t("pricing.validity", "Validity"),
      render: (row) => validityLabel(row.valid_from, row.valid_to),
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
            to="/sales/discounts/$discountId"
            params={{ discountId: row.id }}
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
        title={t("pricing.discounts", "Discounts")}
        subtitle={t(
          "pricing.percentage-discounts-product-type-category",
          "Percentage discounts · Product / type / category",
        )}
        breadcrumbs={[{ label: t("common.sales", "Sales") }, { label: t("pricing.discounts", "Discounts") }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/sales/discounts/new">
              {t("pricing.new-discount", "New discount")}
            </Link>
          ) : (
            <span className="cell-sub" data-testid="discount-list-read-only">
              {t("pricing.read-only-sales-pricing-edit-required", "Read only · sales:pricing:edit required")}
            </span>
          )
        }
      />
      <Panel aria-labelledby="discounts-title">
        <PanelHead
          title={t("pricing.discount-master", "Discount master")}
          id="discounts-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("pricing.discount-filters", "Discount filters")}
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
            <label htmlFor="discount-search">{t("common.search", "Search")}</label>
            <Input
              id="discount-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder={t("pricing.search-target-or-scope", "Search target or scope")}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="discount-status">{t("common.status", "Status")}</label>
            <Select
              id="discount-status"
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
            <strong>{t("pricing.loading-discounts", "Loading discounts")}</strong>
            {t("pricing.reading-the-discount-master", "Reading the discount master.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, t("pricing.the-discount-list-could-not-be-loaded", "The discount list could not be loaded."))}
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
              "pricing.discounts-with-scope-target-percentage-validity-and",
              "Discounts with scope, target, percentage, validity and active status.",
            )}
            emptyTitle={filterActive ? t("pricing.no-matching-discounts", "No matching discounts") : t("pricing.no-discounts", "No discounts")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t("pricing.no-discounts-have-been-created-yet", "No discounts have been created yet.")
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
              unit={t("pricing.discounts-2", "discounts")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title={t("pricing.deactivate-discount", "Deactivate discount")}
        description={
          pendingDeactivate
            ? t(
              "pricing.scope-type-pending-deactivate-discount-pct-order-lines-keep",
              "{scopeType} · {pendingDeactivate} · {discountPct}%. Order lines keep their discounts.",
              { scopeType: scopeLabel(pendingDeactivate.scope_type), pendingDeactivate: discountTargetLabel(pendingDeactivate), discountPct: pendingDeactivate.discount_pct },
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
