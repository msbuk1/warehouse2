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
import { deactivatePaymentMethod, type PaymentMethodOut } from "./api";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { paymentMethodsQueryOptions } from "./queries";

export interface PaymentMethodListPageProps {
  canEdit: boolean;
}

const PAGE_SIZE = 20;

export function PaymentMethodListPage({ canEdit }: PaymentMethodListPageProps) {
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
    useState<PaymentMethodOut | null>(null);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const query = useQuery(
    paymentMethodsQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      search: applied.search || undefined,
      isActive: applied.isActive,
    }),
  );

  const deactivate = useMutation({
    mutationFn: (method: PaymentMethodOut) => deactivatePaymentMethod(method.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["partners", "payment-methods"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["partners", "payment-method"],
      });
      showToast(t(
        "partners.payment-method-deactivated-documents-keep-their-method",
        "Payment method deactivated. Documents keep their method.",
      ));
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t(
          "partners.the-payment-method-could-not-be-deactivated",
          "The payment method could not be deactivated.",
        )),
      );
    },
  });

  const columns: DataTableColumn<PaymentMethodOut>[] = [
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
          to="/master-data/payment-methods/$paymentMethodId"
          params={{ paymentMethodId: row.id }}
        >
          {row.name}
        </Link>
      ),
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
            to="/master-data/payment-methods/$paymentMethodId"
            params={{ paymentMethodId: row.id }}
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
        title={t("partners.payment-methods", "Payment methods")}
        subtitle={t(
          "partners.bank-settled-methods-bacs-cheque-card-transfer",
          "Bank-settled methods · BACS, cheque, card, transfer",
        )}
        breadcrumbs={[{ label: t("common.master-data-2", "Master data") }, { label: t("partners.payment-methods", "Payment methods") }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/master-data/payment-methods/new">
              {t("partners.new-method", "New method")}
            </Link>
          ) : (
            <span className="cell-sub" data-testid="payment-method-list-read-only">
              {t(
                "partners.read-only-partners-payment-method-edit-required",
                "Read only · partners:payment-method:edit required",
              )}
            </span>
          )
        }
      />
      <Panel aria-labelledby="payment-methods-title">
        <PanelHead
          title={t("partners.payment-method-master", "Payment method master")}
          id="payment-methods-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("partners.payment-method-filters", "Payment method filters")}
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
            <label htmlFor="payment-method-search">{t("common.search", "Search")}</label>
            <Input
              id="payment-method-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder={t("common.search-code-or-name", "Search code or name")}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="payment-method-status">{t("common.status", "Status")}</label>
            <Select
              id="payment-method-status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(
                  event.target.value as "all" | "active" | "inactive",
                )
              }
            >
              <option value="">{t("common.all", "All")}</option>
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
            <strong>{t("partners.loading-payment-methods", "Loading payment methods")}</strong>
            {t("partners.reading-the-payment-method-master", "Reading the payment method master.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t(
                  "partners.the-payment-method-list-could-not-be",
                  "The payment method list could not be loaded.",
                ),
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
              "partners.payment-methods-with-code-name-and-active",
              "Payment methods with code, name and active status.",
            )}
            emptyTitle={filterActive ? t("partners.no-matching-methods", "No matching methods") : t("partners.no-payment-methods", "No payment methods")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t(
                  "partners.no-payment-methods-have-been-created-yet",
                  "No payment methods have been created yet.",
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
              unit={t("partners.methods", "methods")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title={t("partners.deactivate-payment-method", "Deactivate payment method")}
        description={
          pendingDeactivate
            ? t(
              "partners.pending-deactivate-pending-deactivate2-documents-keep-their",
              "{pendingDeactivate} · {pendingDeactivate2}. Documents keep their method; new records cannot pick it.",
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
