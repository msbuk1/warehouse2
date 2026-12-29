import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Panel, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { t } from "@/lib/labels";
import { deleteVatCode, type VatCodeOut } from "./api";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { accountsQueryOptions, vatCodesQueryOptions } from "./queries";

export interface VatCodesPageProps {
  canEdit: boolean;
}

export function VatCodesPage({ canEdit }: VatCodesPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [pendingDelete, setPendingDelete] = useState<VatCodeOut | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const query = useQuery(vatCodesQueryOptions());
  const accountsQuery = useQuery(accountsQueryOptions({ pageSize: 100 }));

  const accountCodeById = useMemo(
    () =>
      new Map(
        (accountsQuery.data?.data ?? []).map((row) => [row.id, row.code]),
      ),
    [accountsQuery.data?.data],
  );

  const deleteMutation = useMutation({
    mutationFn: (vatCode: VatCodeOut) => deleteVatCode(vatCode.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["ledger", "vat-codes"] });
      void queryClient.invalidateQueries({ queryKey: ["ledger", "vat-code"] });
      showToast(t("ledger.vat-code-deleted-permanently", "VAT code deleted permanently."));
      setPendingDelete(null);
      setDeleteError(null);
    },
    onError: (error) => {
      setDeleteError(
        apiErrorMessage(error, t("ledger.the-vat-code-could-not-be-deleted", "The VAT code could not be deleted.")),
      );
    },
  });

  const accountLabel = (accountId: string | null) =>
    accountId ? (accountCodeById.get(accountId) ?? "—") : "—";

  const columns: DataTableColumn<VatCodeOut>[] = [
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
          to="/finance/vat-codes/$vatCodeId"
          params={{ vatCodeId: row.id }}
        >
          {row.name}
        </Link>
      ),
    },
    {
      key: "category",
      header: t("common.category", "Category"),
      render: (row) => row.category,
    },
    {
      key: "outputAccount",
      header: t("ledger.output-account", "Output account"),
      render: (row) => accountLabel(row.output_account_id),
    },
    {
      key: "inputAccount",
      header: t("ledger.input-account", "Input account"),
      render: (row) => accountLabel(row.input_account_id),
    },
    {
      key: "rates",
      header: t("ledger.rates", "Rates"),
      numeric: true,
      render: (row) => String(row.rates.length).padStart(2, "0"),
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
            to="/finance/vat-codes/$vatCodeId"
            params={{ vatCodeId: row.id }}
          >
            {canEdit ? t("common.edit", "Edit") : t("common.view", "View")}
          </Link>
          {canEdit ? (
            <button
              type="button"
              className="row-action"
              data-testid={`vat-code-delete-${row.code}`}
              onClick={() => {
                setDeleteError(null);
                setPendingDelete(row);
              }}
            >
              {t("common.action-delete", "Delete")}
            </button>
          ) : null}
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title={t("ledger.vat-codes", "VAT codes")}
        subtitle={t("ledger.categories-effective-dated-rates", "Categories · Effective-dated rates")}
        breadcrumbs={[{ label: t("ledger.finance", "Finance") }, { label: t("ledger.vat-codes", "VAT codes") }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/finance/vat-codes/new">
              {t("ledger.new-vat-code", "New VAT code")}
            </Link>
          ) : (
            <span className="cell-sub" data-testid="vat-list-read-only">
              {t("ledger.read-only-accounting-vat-edit-required", "Read only · accounting:vat:edit required")}
            </span>
          )
        }
      />
      <Panel aria-labelledby="vat-codes-title">
        <PanelHead
          title={t("ledger.vat-code-master", "VAT code master")}
          id="vat-codes-title"
          meta={query.data ? t("common.count-records", "{count} records", { count: query.data.data.length }) : t("common.loading", "Loading")}
        />
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("ledger.loading-vat-codes", "Loading VAT codes")}</strong>
            {t("ledger.reading-the-vat-code-master", "Reading the VAT code master.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, t("ledger.the-vat-code-list-could-not-be", "The VAT code list could not be loaded."))}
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
              "ledger.vat-codes-with-category-output-and-input",
              "VAT codes with category, output and input accounts, effective-dated rates and active status.",
            )}
            emptyTitle={t("ledger.no-vat-codes", "No VAT codes")}
            emptyMessage={t("ledger.no-vat-codes-have-been-created-yet", "No VAT codes have been created yet.")}
          />
        )}
      </Panel>
      <ConfirmDialog
        open={pendingDelete !== null}
        title={t("ledger.delete-vat-code", "Delete VAT code")}
        description={
          pendingDelete
            ? t(
              "ledger.pending-delete-pending-delete2-this-is-permanent-all-its",
              "{pendingDelete} · {pendingDelete2}. This is permanent. All its rates are deleted too. Deletion is blocked while products or partners still use this code.",
              { pendingDelete: pendingDelete.code, pendingDelete2: pendingDelete.name },
            )
            : undefined
        }
        confirmLabel={t("common.action-delete", "Delete")}
        busy={deleteMutation.isPending}
        error={deleteError}
        onConfirm={() => {
          if (pendingDelete) {
            deleteMutation.mutate(pendingDelete);
          }
        }}
        onClose={() => {
          if (!deleteMutation.isPending) {
            setPendingDelete(null);
            setDeleteError(null);
          }
        }}
      />
    </>
  );
}
