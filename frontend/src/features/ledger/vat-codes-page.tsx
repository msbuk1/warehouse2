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
      showToast("VAT code deleted permanently.");
      setPendingDelete(null);
      setDeleteError(null);
    },
    onError: (error) => {
      setDeleteError(
        apiErrorMessage(error, "The VAT code could not be deleted."),
      );
    },
  });

  const accountLabel = (accountId: string | null) =>
    accountId ? (accountCodeById.get(accountId) ?? "—") : "—";

  const columns: DataTableColumn<VatCodeOut>[] = [
    {
      key: "code",
      header: "Code",
      render: (row) => <span className="sku">{row.code}</span>,
    },
    {
      key: "name",
      header: "Name",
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
      header: "Category",
      render: (row) => row.category,
    },
    {
      key: "outputAccount",
      header: "Output account",
      render: (row) => accountLabel(row.output_account_id),
    },
    {
      key: "inputAccount",
      header: "Input account",
      render: (row) => accountLabel(row.input_account_id),
    },
    {
      key: "rates",
      header: "Rates",
      numeric: true,
      render: (row) => String(row.rates.length).padStart(2, "0"),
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
            to="/finance/vat-codes/$vatCodeId"
            params={{ vatCodeId: row.id }}
          >
            {canEdit ? "Edit" : "View"}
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
              Delete
            </button>
          ) : null}
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="VAT codes"
        subtitle="Categories · Effective-dated rates"
        breadcrumbs={[{ label: "Finance" }, { label: "VAT codes" }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/finance/vat-codes/new">
              New VAT code
            </Link>
          ) : (
            <span className="cell-sub" data-testid="vat-list-read-only">
              Read only · accounting:vat:edit required
            </span>
          )
        }
      />
      <Panel aria-labelledby="vat-codes-title">
        <PanelHead
          title="VAT code master"
          id="vat-codes-title"
          meta={query.data ? `${query.data.data.length} records` : "Loading"}
        />
        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading VAT codes</strong>
            Reading the VAT code master.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, "The VAT code list could not be loaded.")}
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
            caption="VAT codes with category, output and input accounts, effective-dated rates and active status."
            emptyTitle="No VAT codes"
            emptyMessage="No VAT codes have been created yet."
          />
        )}
      </Panel>
      <ConfirmDialog
        open={pendingDelete !== null}
        title="Delete VAT code"
        description={
          pendingDelete
            ? `${pendingDelete.code} · ${pendingDelete.name}. This is permanent. All its rates are deleted too. Deletion is blocked while products or partners still use this code.`
            : undefined
        }
        confirmLabel="Delete"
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
