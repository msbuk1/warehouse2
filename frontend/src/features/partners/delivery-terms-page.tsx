import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Panel, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { setIncotermActive, type IncotermOut } from "./api";
import { apiErrorMessage } from "./errors";
import { incotermsQueryOptions, partnersKeys } from "./queries";

export interface DeliveryTermsPageProps {
  /** partners:supplier:edit */
  canEdit: boolean;
}

/** The Incoterms list (SIT-06): fixed by the ICC, so only its active flag changes. */
export function DeliveryTermsPage({ canEdit }: DeliveryTermsPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [pending, setPending] = useState<IncotermOut | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const query = useQuery(incotermsQueryOptions());

  const save = useMutation({
    mutationFn: (rule: IncotermOut) => setIncotermActive(rule, !rule.is_active),
    onSuccess: ({ data }) => {
      showToast(`${data.code} ${data.is_active ? "activated" : "deactivated"}.`);
      setPending(null);
    },
    onError: (error) =>
      setSaveError(apiErrorMessage(error, "The delivery term could not be changed.")),
    // Also after a refusal, so a rule someone else changed is shown as it is now.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: partnersKeys.incoterms }),
  });

  const columns: DataTableColumn<IncotermOut>[] = [
    {
      key: "code",
      header: "Code",
      render: (row) => <span className="sku">{row.code}</span>,
    },
    { key: "name", header: "Name", render: (row) => row.name },
    { key: "version", header: "Version", render: (row) => row.version },
    {
      key: "transport",
      header: "Transport",
      render: (row) =>
        row.transport_mode === "SEA" ? "Sea and inland waterway" : "Any",
    },
    {
      key: "unloads",
      header: "Seller unloads",
      render: (row) => (row.seller_unloads ? "Yes" : "No"),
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
  ];
  if (canEdit) {
    columns.push({
      key: "actions",
      header: "Action",
      render: (row) => (
        <button
          type="button"
          className="row-action"
          aria-label={`${row.is_active ? "Deactivate" : "Activate"} ${row.code} ${row.version}`}
          onClick={() => {
            setSaveError(null);
            setPending(row);
          }}
        >
          {row.is_active ? "Deactivate" : "Activate"}
        </button>
      ),
    });
  }

  return (
    <>
      <PageHeader
        title="Delivery terms"
        subtitle="The Incoterms rules suppliers and supplier items can use"
        breadcrumbs={[{ label: "Master data" }, { label: "Delivery terms" }]}
        actions={
          canEdit ? undefined : (
            <span className="cell-sub" data-testid="delivery-terms-read-only">
              Read only · partners:supplier:edit required
            </span>
          )
        }
      />
      <Panel aria-labelledby="delivery-terms-title">
        <PanelHead
          title="Incoterms rules"
          id="delivery-terms-title"
          meta={query.data ? `${query.data.length} records` : "Loading"}
        />
        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading delivery terms</strong>
            Reading the Incoterms list.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, "The delivery terms could not be loaded.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>Retry</Button>
            </div>
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data}
            getRowKey={(row) => `${row.code}-${row.version}`}
            caption="Incoterms rules with code, name, version, transport and active status."
            emptyTitle="No delivery terms"
            emptyMessage="The list is filled when the database is upgraded."
          />
        )}
      </Panel>
      <ConfirmDialog
        open={pending !== null}
        title={
          pending?.is_active ? "Deactivate delivery term" : "Activate delivery term"
        }
        description={
          pending
            ? `${pending.code} ${pending.version} · ${pending.name}. ${
                pending.is_active
                  ? "Records that use it keep it; it can't be newly picked."
                  : "It can be picked again."
              }`
            : undefined
        }
        confirmLabel={pending?.is_active ? "Deactivate" : "Activate"}
        busy={save.isPending}
        error={saveError}
        onConfirm={() => {
          if (pending) {
            setSaveError(null);
            save.mutate(pending);
          }
        }}
        onClose={() => {
          if (!save.isPending) {
            setPending(null);
          }
        }}
      />
    </>
  );
}
