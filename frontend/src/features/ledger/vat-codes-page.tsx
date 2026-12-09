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
      showToast("VAT CODE DELETED PERMANENTLY.");
      setPendingDelete(null);
      setDeleteError(null);
    },
    onError: (error) => {
      setDeleteError(
        apiErrorMessage(error, "THE VAT CODE COULD NOT BE DELETED."),
      );
    },
  });

  const accountLabel = (accountId: string | null) =>
    accountId ? (accountCodeById.get(accountId) ?? "—") : "—";

  const columns: DataTableColumn<VatCodeOut>[] = [
    {
      key: "code",
      header: "CODE",
      render: (row) => <span className="sku">{row.code}</span>,
    },
    {
      key: "name",
      header: "NAME",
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
      header: "CATEGORY",
      render: (row) => row.category,
    },
    {
      key: "outputAccount",
      header: "OUTPUT ACCOUNT",
      render: (row) => accountLabel(row.output_account_id),
    },
    {
      key: "inputAccount",
      header: "INPUT ACCOUNT",
      render: (row) => accountLabel(row.input_account_id),
    },
    {
      key: "rates",
      header: "RATES",
      numeric: true,
      render: (row) => String(row.rates.length).padStart(2, "0"),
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
            to="/finance/vat-codes/$vatCodeId"
            params={{ vatCodeId: row.id }}
          >
            {canEdit ? "[ EDIT ]" : "[ VIEW ]"}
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
              [ DELETE ]
            </button>
          ) : null}
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="VAT CODES"
        subtitle="CATEGORIES · EFFECTIVE-DATED RATES"
        breadcrumbs={[{ label: "FINANCE" }, { label: "VAT CODES" }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/finance/vat-codes/new">
              [ NEW VAT CODE ]
            </Link>
          ) : (
            <span className="cell-sub" data-testid="vat-list-read-only">
              READ ONLY · accounting:vat:edit REQUIRED
            </span>
          )
        }
      />
      <Panel aria-labelledby="vat-codes-title">
        <PanelHead
          title="VAT CODE MASTER"
          id="vat-codes-title"
          meta={query.data ? `${query.data.data.length} RECORDS` : "LOADING"}
        />
        {query.isPending ? (
          <div className="empty-state">
            <strong>LOADING VAT CODES</strong>
            READING THE VAT CODE MASTER.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(query.error, "THE VAT CODE LIST COULD NOT BE LOADED.")}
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
            caption="VAT codes with category, output and input accounts, effective-dated rates and active status."
            emptyTitle="NO VAT CODES"
            emptyMessage="NO VAT CODES HAVE BEEN CREATED YET."
          />
        )}
      </Panel>
      <ConfirmDialog
        open={pendingDelete !== null}
        title="DELETE VAT CODE"
        description={
          pendingDelete
            ? `${pendingDelete.code} · ${pendingDelete.name}. THIS IS PERMANENT. ALL ITS RATES ARE DELETED TOO. DELETION IS BLOCKED WHILE PRODUCTS OR PARTNERS STILL USE THIS CODE.`
            : undefined
        }
        confirmLabel="[ DELETE ]"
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
