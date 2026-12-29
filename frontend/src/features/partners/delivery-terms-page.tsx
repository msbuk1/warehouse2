import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Panel, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { t } from "@/lib/labels";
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
      showToast(`${data.code} ${data.is_active ? t("partners.activated", "activated") : t("partners.deactivated", "deactivated")}.`);
      setPending(null);
    },
    onError: (error) =>
      setSaveError(apiErrorMessage(error, t("partners.the-delivery-term-could-not-be-changed", "The delivery term could not be changed."))),
    // Also after a refusal, so a rule someone else changed is shown as it is now.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: partnersKeys.incoterms }),
  });

  const columns: DataTableColumn<IncotermOut>[] = [
    {
      key: "code",
      header: t("common.code", "Code"),
      render: (row) => <span className="sku">{row.code}</span>,
    },
    { key: "name", header: t("common.name", "Name"), render: (row) => row.name },
    { key: "version", header: t("common.version", "Version"), render: (row) => row.version },
    {
      key: "transport",
      header: t("partners.transport", "Transport"),
      render: (row) =>
        row.transport_mode === "SEA" ? t("partners.sea-and-inland-waterway", "Sea and inland waterway") : t("partners.any", "Any"),
    },
    {
      key: "unloads",
      header: t("partners.seller-unloads", "Seller unloads"),
      render: (row) => (row.seller_unloads ? t("common.yes", "Yes") : t("common.no", "No")),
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
  ];
  if (canEdit) {
    columns.push({
      key: "actions",
      header: t("common.action", "Action"),
      render: (row) => (
        <button
          type="button"
          className="row-action"
          aria-label={`${row.is_active ? t("partners.deactivate", "Deactivate") : t("partners.activate", "Activate")} ${row.code} ${row.version}`}
          onClick={() => {
            setSaveError(null);
            setPending(row);
          }}
        >
          {row.is_active ? t("common.action-deactivate", "Deactivate") : t("common.action-activate", "Activate")}
        </button>
      ),
    });
  }

  return (
    <>
      <PageHeader
        title={t("partners.delivery-terms", "Delivery terms")}
        subtitle={t(
          "partners.the-incoterms-rules-suppliers-and-supplier-items",
          "The Incoterms rules suppliers and supplier items can use",
        )}
        breadcrumbs={[{ label: t("common.master-data-2", "Master data") }, { label: t("partners.delivery-terms", "Delivery terms") }]}
        actions={
          canEdit ? undefined : (
            <span className="cell-sub" data-testid="delivery-terms-read-only">
              {t(
                "partners.read-only-partners-supplier-edit-required",
                "Read only · partners:supplier:edit required",
              )}
            </span>
          )
        }
      />
      <Panel aria-labelledby="delivery-terms-title">
        <PanelHead
          title={t("partners.incoterms-rules", "Incoterms rules")}
          id="delivery-terms-title"
          meta={query.data ? t("common.count-records", "{count} records", { count: query.data.length }) : t("common.loading", "Loading")}
        />
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("partners.loading-delivery-terms", "Loading delivery terms")}</strong>
            {t("partners.reading-the-incoterms-list", "Reading the Incoterms list.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, t("partners.the-delivery-terms-could-not-be-loaded", "The delivery terms could not be loaded."))}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
            </div>
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data}
            getRowKey={(row) => `${row.code}-${row.version}`}
            caption={t(
              "partners.incoterms-rules-with-code-name-version-transport",
              "Incoterms rules with code, name, version, transport and active status.",
            )}
            emptyTitle={t("partners.no-delivery-terms", "No delivery terms")}
            emptyMessage={t(
              "partners.the-list-is-filled-when-the-database",
              "The list is filled when the database is upgraded.",
            )}
          />
        )}
      </Panel>
      <ConfirmDialog
        open={pending !== null}
        title={
          pending?.is_active ? t("partners.deactivate-delivery-term", "Deactivate delivery term") : t("partners.activate-delivery-term", "Activate delivery term")
        }
        description={
          pending
            ? `${pending.code} ${pending.version} · ${pending.name}. ${
                pending.is_active
                  ? t(
                    "partners.records-that-use-it-keep-it-it",
                    "Records that use it keep it; it can't be newly picked.",
                  )
                  : t("partners.it-can-be-picked-again", "It can be picked again.")
              }`
            : undefined
        }
        confirmLabel={pending?.is_active ? t("common.action-deactivate", "Deactivate") : t("common.action-activate", "Activate")}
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
