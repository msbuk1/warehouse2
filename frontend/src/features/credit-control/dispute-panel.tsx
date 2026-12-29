import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { formatTimestamp } from "@/features/inventory/format";
import { ReasonDialog } from "@/features/ledger/reason-dialog";
import { t } from "@/lib/labels";
import { closeDispute, createDispute } from "./api";
import { apiErrorMessage } from "./errors";
import { disputesQueryOptions } from "./queries";

export interface DisputePanelProps {
  salesInvoiceId: string;
  canView: boolean;
  canManage: boolean;
}

/**
 * Invoice dispute panel (feature 25): shows the active dispute (reason,
 * opened by/at) with a close action, or a MARK DISPUTED action when none
 * is active. A disputed invoice stays on statements but is excluded
 * from reminders until the dispute is closed. Only rendered with the
 * sales:creditcontrol:view scope, which the disputes read requires.
 */
export function DisputePanel({
  salesInvoiceId,
  canView,
  canManage,
}: DisputePanelProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [openDialogOpen, setOpenDialogOpen] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [closeDialogOpen, setCloseDialogOpen] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);

  const query = useQuery({
    ...disputesQueryOptions(salesInvoiceId),
    enabled: canView && Boolean(salesInvoiceId),
  });
  const disputes = query.data?.data ?? [];
  const active = disputes.find((d) => d.status === "ACTIVE");
  const closed = disputes.filter((d) => d.status !== "ACTIVE");

  const invalidate = () =>
    void queryClient.invalidateQueries({
      queryKey: ["credit-control", "disputes", salesInvoiceId],
    });

  const openDispute = useMutation({
    mutationFn: (reason: string) => createDispute(salesInvoiceId, reason),
    onSuccess: () => {
      showToast(t(
        "credit-control.invoice-marked-disputed-it-is-excluded-from",
        "Invoice marked disputed. It is excluded from reminders.",
      ));
      setOpenDialogOpen(false);
      invalidate();
    },
    onError: (error) =>
      setOpenError(apiErrorMessage(error, t("credit-control.the-dispute-could-not-be-opened", "The dispute could not be opened."))),
  });

  const closeDisputeMutation = useMutation({
    mutationFn: (outcome: string) => {
      if (!active) throw new Error(t("credit-control.no-active-dispute", "No active dispute."));
      return closeDispute(active.id, outcome);
    },
    onSuccess: () => {
      showToast(t("credit-control.dispute-closed", "Dispute closed."));
      setCloseDialogOpen(false);
      invalidate();
    },
    onError: (error) =>
      setCloseError(
        apiErrorMessage(error, t("credit-control.the-dispute-could-not-be-closed", "The dispute could not be closed.")),
      ),
  });

  if (!canView) {
    return null;
  }

  return (
    <>
      <Panel aria-labelledby="invoice-dispute-title">
        <PanelHead
          title={t("credit-control.disputes", "Disputes")}
          id="invoice-dispute-title"
          meta={t("credit-control.excluded-from-reminders-while-active", "Excluded from reminders while active")}
        />
        <PanelBody>
          {query.isPending ? (
            <div className="empty-state">
              <strong>{t("credit-control.loading-disputes", "Loading disputes")}</strong>
            </div>
          ) : query.isError ? (
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t("credit-control.the-disputes-could-not-be-loaded", "The disputes could not be loaded."),
              )}
            </div>
          ) : active ? (
            <div data-testid="invoice-active-dispute">
              <dl>
                <div className="kv">
                  <dt>{t("common.status", "Status")}</dt>
                  <dd>
                    <StatusPill tone="warning">{active.status}</StatusPill>
                  </dd>
                </div>
                <div className="kv">
                  <dt>{t("common.reason", "Reason")}</dt>
                  <dd>{active.reason}</dd>
                </div>
                <div className="kv">
                  <dt>{t("credit-control.opened", "Opened")}</dt>
                  <dd>
                    {formatTimestamp(active.opened_at)} · {active.opened_by}
                  </dd>
                </div>
              </dl>
              {canManage ? (
                <div className="form-actions">
                  <Button
                    data-testid="invoice-dispute-close-open"
                    onClick={() => {
                      setCloseError(null);
                      setCloseDialogOpen(true);
                    }}
                  >
                    {t("credit-control.close-dispute", "Close dispute")}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : (
            <div data-testid="invoice-no-dispute">
              <p className="cell-sub">{t("credit-control.no-active-dispute-on-this-invoice", "No active dispute on this invoice.")}</p>
              {canManage ? (
                <div className="form-actions">
                  <Button
                    data-testid="invoice-dispute-open"
                    onClick={() => {
                      setOpenError(null);
                      setOpenDialogOpen(true);
                    }}
                  >
                    {t("credit-control.mark-disputed", "Mark disputed")}
                  </Button>
                </div>
              ) : null}
            </div>
          )}

          {closed.length > 0 ? (
            <dl data-testid="invoice-closed-disputes">
              {closed.map((d) => (
                <div className="kv" key={d.id}>
                  <dt>{t("common.closed", "Closed")}</dt>
                  <dd>
                    {d.reason}
                    {d.outcome ? ` · ${t("credit-control.outcome-outcome", "Outcome: {outcome}", { outcome: d.outcome })}` : ""} ·{" "}
                    {formatTimestamp(d.closed_at)} · {d.closed_by ?? "—"}
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
        </PanelBody>
      </Panel>

      <ReasonDialog
        open={openDialogOpen}
        title={t("credit-control.mark-disputed", "Mark disputed")}
        note={t(
          "credit-control.a-reason-is-required-the-invoice-stays",
          "A reason is required. The invoice stays on statements but leaves reminders.",
        )}
        confirmLabel={t("credit-control.mark-disputed", "Mark disputed")}
        busyLabel={t("common.action-working", "Working…")}
        busy={openDispute.isPending}
        error={openError}
        onConfirm={(reason) => openDispute.mutate(reason)}
        onClose={() => {
          if (!openDispute.isPending) {
            setOpenDialogOpen(false);
            setOpenError(null);
          }
        }}
      />

      <ReasonDialog
        open={closeDialogOpen}
        title={t("credit-control.close-dispute", "Close dispute")}
        subject={active ? active.reason : undefined}
        note={t(
          "credit-control.enter-the-outcome-at-least-3-characters",
          "Enter the outcome. At least 3 characters are required.",
        )}
        confirmLabel={t("credit-control.close-dispute", "Close dispute")}
        busyLabel={t("common.action-working", "Working…")}
        busy={closeDisputeMutation.isPending}
        error={closeError}
        onConfirm={(outcome) => {
          if (outcome.trim().length < 3) {
            setCloseError(t(
              "credit-control.an-outcome-of-at-least-3-characters",
              "An outcome of at least 3 characters is required.",
            ));
            return;
          }
          closeDisputeMutation.mutate(outcome.trim());
        }}
        onClose={() => {
          if (!closeDisputeMutation.isPending) {
            setCloseDialogOpen(false);
            setCloseError(null);
          }
        }}
      />
    </>
  );
}
