import { useMemo, useState } from "react";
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
import { apiErrorMessage, isUnauthenticated } from "@/features/ledger/errors";
import { formatDate } from "@/features/ledger/format";
import { vatCodesQueryOptions } from "@/features/ledger/queries";
import type { ChargeDefinitionOut } from "./api";
import { CHARGE_BASES, CHARGE_SIDES, trimDecimalZeros } from "./constants";
import {
  chargeDefinitionsQueryOptions,
  deactivateChargeDefinitionAndInvalidate,
} from "./queries";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

export interface ChargeListPageProps {
  canEdit: boolean;
}

const PAGE_SIZE = 20;

type StatusFilter = "all" | "active" | "inactive";

export function ChargeListPage({ canEdit }: ChargeListPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [searchInput, setSearchInput] = useState("");
  const [sideInput, setSideInput] = useState("");
  const [basisInput, setBasisInput] = useState("");
  const [statusInput, setStatusInput] = useState<StatusFilter>("all");
  const [applied, setApplied] = useState<{
    search: string;
    side: string;
    basis: string;
    isActive: boolean | undefined;
  }>({ search: "", side: "", basis: "", isActive: undefined });
  const [page, setPage] = useState(1);
  const [pendingDeactivate, setPendingDeactivate] =
    useState<ChargeDefinitionOut | null>(null);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const query = useQuery(
    chargeDefinitionsQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      search: applied.search || undefined,
      side: applied.side || undefined,
      basis: applied.basis || undefined,
      isActive: applied.isActive,
    }),
  );
  const vatCodesQuery = useQuery(vatCodesQueryOptions());
  const vatCodeById = useMemo(
    () =>
      new Map(
        (vatCodesQuery.data?.data ?? []).map((row) => [row.id, row.code]),
      ),
    [vatCodesQuery.data?.data],
  );

  const deactivate = useMutation({
    mutationFn: (definition: ChargeDefinitionOut) =>
      deactivateChargeDefinitionAndInvalidate(queryClient, definition.id),
    onSuccess: () => {
      showToast(t(
        "charges.charge-definition-deactivated-history-remains",
        "Charge definition deactivated. History remains.",
      ));
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t(
          "charges.the-charge-definition-could-not-be-deactivated",
          "The charge definition could not be deactivated.",
        )),
      );
    },
  });

  const columns: DataTableColumn<ChargeDefinitionOut>[] = [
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
          to="/finance/charges/$chargeId"
          params={{ chargeId: row.id }}
        >
          {row.description ?? row.code}
        </Link>
      ),
    },
    { key: "side", header: t("charges.side", "Side"), render: (row) => sentenceCase(row.side) },
    { key: "basis", header: t("common.basis", "Basis"), render: (row) => sentenceCase(row.basis) },
    {
      key: "appliesPer",
      header: t("common.applies-per", "Applies per"),
      render: (row) => sentenceCase(row.applies_per),
    },
    {
      key: "rate",
      header: t("common.rate", "Rate"),
      numeric: true,
      render: (row) => trimDecimalZeros(row.rate),
    },
    {
      key: "vatCode",
      header: t("common.vat-code", "VAT code"),
      render: (row) =>
        row.vat_code_id ? (vatCodeById.get(row.vat_code_id) ?? "—") : "—",
    },
    { key: "role", header: t("charges.account-role", "Account role"), render: (row) => sentenceCase(row.account_role) },
    {
      key: "validFrom",
      header: t("common.valid-from", "Valid from"),
      render: (row) => formatDate(row.valid_from),
    },
    {
      key: "validTo",
      header: t("common.valid-to", "Valid to"),
      render: (row) => (row.valid_to ? formatDate(row.valid_to) : t("common.open", "Open")),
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
            to="/finance/charges/$chargeId"
            params={{ chargeId: row.id }}
          >
            {canEdit ? t("common.edit", "Edit") : t("common.view", "View")}
          </Link>
          {canEdit && row.is_active ? (
            <button
              type="button"
              className="row-action"
              data-testid={`charge-deactivate-${row.code}`}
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

  const filterActive =
    applied.search !== "" ||
    applied.side !== "" ||
    applied.basis !== "" ||
    applied.isActive !== undefined;

  return (
    <>
      <PageHeader
        title={t("common.charges", "Charges")}
        subtitle={t("charges.definitions-flat-weight-volume", "Definitions · Flat · Weight · Volume")}
        breadcrumbs={[{ label: t("charges.finance", "Finance") }, { label: t("common.charges", "Charges") }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/finance/charges/new">
              {t("charges.new-charge", "New charge")}
            </Link>
          ) : (
            <span className="cell-sub" data-testid="charge-list-read-only">
              {t(
                "charges.read-only-charges-definition-edit-required",
                "Read only · charges:definition:edit required",
              )}
            </span>
          )
        }
      />
      <Panel aria-labelledby="charges-title">
        <PanelHead
          title={t("charges.charge-definition-master", "Charge definition master")}
          id="charges-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("charges.charge-definition-filters", "Charge definition filters")}
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              search: searchInput.trim(),
              side: sideInput,
              basis: basisInput,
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
            <label htmlFor="charge-search">{t("common.search", "Search")}</label>
            <Input
              id="charge-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder={t("charges.search-code-or-description", "Search code or description")}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="charge-side-filter">{t("charges.side", "Side")}</label>
            <Select
              id="charge-side-filter"
              value={sideInput}
              onChange={(event) => setSideInput(event.target.value)}
            >
              <option value="">{t("common.all", "All")}</option>
              {CHARGE_SIDES.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="charge-basis-filter">{t("common.basis", "Basis")}</label>
            <Select
              id="charge-basis-filter"
              value={basisInput}
              onChange={(event) => setBasisInput(event.target.value)}
            >
              <option value="">{t("common.all", "All")}</option>
              {CHARGE_BASES.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="charge-status-filter">{t("common.status", "Status")}</label>
            <Select
              id="charge-status-filter"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(event.target.value as StatusFilter)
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
                setSideInput("");
                setBasisInput("");
                setStatusInput("all");
                setApplied({ search: "", side: "", basis: "", isActive: undefined });
                setPage(1);
              }}
            >
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("charges.loading-charges", "Loading charges")}</strong>
            {t("charges.reading-the-charge-definition-master", "Reading the charge definition master.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, t("charges.the-charge-list-could-not-be-loaded", "The charge list could not be loaded."))}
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
              "charges.charge-definitions-with-side-basis-applies-per",
              "Charge definitions with side, basis, applies-per, rate, VAT code, account role, effective dates and active status.",
            )}
            emptyTitle={filterActive ? t("charges.no-matching-charges", "No matching charges") : t("common.no-charges", "No charges")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t(
                  "charges.no-charge-definitions-have-been-created-yet",
                  "No charge definitions have been created yet.",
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
              unit={t("charges.charges", "charges")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title={t("charges.deactivate-charge-definition", "Deactivate charge definition")}
        description={
          pendingDeactivate
            ? t(
              "charges.pending-deactivate-description-it-can-no-longer-be",
              "{pendingDeactivate} · {description}. It can no longer be added to documents. History remains.",
              { pendingDeactivate: pendingDeactivate.code, description: pendingDeactivate.description ?? "" },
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
