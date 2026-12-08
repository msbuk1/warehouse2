import { useMemo } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Panel, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import type { VatCodeOut } from "./api";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { accountsQueryOptions, vatCodesQueryOptions } from "./queries";

export interface VatCodesPageProps {
  canEdit: boolean;
}

export function VatCodesPage({ canEdit }: VatCodesPageProps) {
  const query = useQuery(vatCodesQueryOptions());
  const accountsQuery = useQuery(accountsQueryOptions({ pageSize: 100 }));

  const accountCodeById = useMemo(
    () =>
      new Map(
        (accountsQuery.data?.data ?? []).map((row) => [row.id, row.code]),
      ),
    [accountsQuery.data?.data],
  );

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
    </>
  );
}
