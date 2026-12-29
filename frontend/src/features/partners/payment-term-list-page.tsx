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
      showToast(t(
        "partners.payment-term-deactivated-documents-keep-their-link",
        "Payment term deactivated. Documents keep their link.",
      ));
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t(
          "partners.the-payment-term-could-not-be-deactivated",
          "The payment term could not be deactivated.",
        )),
      );
    },
  });

  const columns: DataTableColumn<PaymentTermOut>[] = [
    {
      key: "code",
      header: t("common.code", "Code"),
      render: (row) => <span className="sku">{row.code}</span>,
    },
    {
      key: "name",
      header: t("common.name", "Name"),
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
      header: t("partners.days", "Days"),
      numeric: true,
      render: (row) => `${row.days}`,
    },
    {
      key: "validFrom",
      header: t("common.valid-from", "Valid from"),
      render: (row) => row.valid_from ?? "—",
    },
    {
      key: "validTo",
      header: t("common.valid-to", "Valid to"),
      render: (row) => row.valid_to ?? "—",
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
            to="/master-data/payment-terms/$paymentTermId"
            params={{ paymentTermId: row.id }}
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
        title={t("common.payment-terms-2", "Payment terms")}
        subtitle={t("partners.terms-days-effective-dates", "Terms · Days · Effective dates")}
        breadcrumbs={[{ label: t("common.master-data-2", "Master data") }, { label: t("common.payment-terms-2", "Payment terms") }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/master-data/payment-terms/new">
              {t("partners.new-term", "New term")}
            </Link>
          ) : (
            <span className="cell-sub" data-testid="payment-term-list-read-only">
              {t(
                "partners.read-only-partners-payment-term-edit-required",
                "Read only · partners:payment-term:edit required",
              )}
            </span>
          )
        }
      />
      <Panel aria-labelledby="payment-terms-title">
        <PanelHead
          title={t("partners.payment-term-master", "Payment term master")}
          id="payment-terms-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("partners.payment-term-filters", "Payment term filters")}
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
            <label htmlFor="payment-term-search">{t("common.search", "Search")}</label>
            <Input
              id="payment-term-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder={t("common.search-code-or-name", "Search code or name")}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="payment-term-status">{t("common.status", "Status")}</label>
            <Select
              id="payment-term-status"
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
            <strong>{t("partners.loading-payment-terms", "Loading payment terms")}</strong>
            {t("partners.reading-the-payment-term-master", "Reading the payment term master.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t("partners.the-payment-term-list-could-not-be", "The payment term list could not be loaded."),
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
              "partners.payment-terms-with-code-name-days-effective",
              "Payment terms with code, name, days, effective dates and active status.",
            )}
            emptyTitle={filterActive ? t("partners.no-matching-terms", "No matching terms") : t("partners.no-payment-terms", "No payment terms")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t("partners.no-payment-terms-have-been-created-yet", "No payment terms have been created yet.")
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
              unit={t("partners.terms", "terms")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title={t("partners.deactivate-payment-term", "Deactivate payment term")}
        description={
          pendingDeactivate
            ? t(
              "partners.pending-deactivate-pending-deactivate2-documents-keep-their-2",
              "{pendingDeactivate} · {pendingDeactivate2}. Documents keep their link; new records cannot pick it.",
              { pendingDeactivate: pendingDeactivate.code, pendingDeactivate2: pendingDeactivate.name },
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
