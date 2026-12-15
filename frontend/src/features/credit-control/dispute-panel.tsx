import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { formatTimestamp } from "@/features/inventory/format";
import { ReasonDialog } from "@/features/ledger/reason-dialog";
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
      showToast("INVOICE MARKED DISPUTED. IT IS EXCLUDED FROM REMINDERS.");
      setOpenDialogOpen(false);
      invalidate();
    },
    onError: (error) =>
      setOpenError(apiErrorMessage(error, "THE DISPUTE COULD NOT BE OPENED.")),
  });

  const closeDisputeMutation = useMutation({
    mutationFn: (outcome: string) => {
      if (!active) throw new Error("NO ACTIVE DISPUTE.");
      return closeDispute(active.id, outcome);
    },
    onSuccess: () => {
      showToast("DISPUTE CLOSED.");
      setCloseDialogOpen(false);
      invalidate();
    },
    onError: (error) =>
      setCloseError(
        apiErrorMessage(error, "THE DISPUTE COULD NOT BE CLOSED."),
      ),
  });

  if (!canView) {
    return null;
  }

  return (
    <>
      <Panel aria-labelledby="invoice-dispute-title">
        <PanelHead
          title="DISPUTES"
          id="invoice-dispute-title"
          meta="EXCLUDED FROM REMINDERS WHILE ACTIVE"
        />
        <PanelBody>
          {query.isPending ? (
            <div className="empty-state">
              <strong>LOADING DISPUTES</strong>
            </div>
          ) : query.isError ? (
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                query.error,
                "THE DISPUTES COULD NOT BE LOADED.",
              )}
            </div>
          ) : active ? (
            <div data-testid="invoice-active-dispute">
              <dl>
                <div className="kv">
                  <dt>STATUS</dt>
                  <dd>
                    <StatusPill tone="warning">{active.status}</StatusPill>
                  </dd>
                </div>
                <div className="kv">
                  <dt>REASON</dt>
                  <dd>{active.reason}</dd>
                </div>
                <div className="kv">
                  <dt>OPENED</dt>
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
                    [ CLOSE DISPUTE ]
                  </Button>
                </div>
              ) : null}
            </div>
          ) : (
            <div data-testid="invoice-no-dispute">
              <p className="cell-sub">NO ACTIVE DISPUTE ON THIS INVOICE.</p>
              {canManage ? (
                <div className="form-actions">
                  <Button
                    data-testid="invoice-dispute-open"
                    onClick={() => {
                      setOpenError(null);
                      setOpenDialogOpen(true);
                    }}
                  >
                    [ MARK DISPUTED ]
                  </Button>
                </div>
              ) : null}
            </div>
          )}

          {closed.length > 0 ? (
            <dl data-testid="invoice-closed-disputes">
              {closed.map((d) => (
                <div className="kv" key={d.id}>
                  <dt>CLOSED</dt>
                  <dd>
                    {d.reason}
                    {d.outcome ? ` · OUTCOME: ${d.outcome}` : ""} ·{" "}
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
        title="MARK DISPUTED"
        note="A REASON IS REQUIRED. THE INVOICE STAYS ON STATEMENTS BUT LEAVES REMINDERS."
        confirmLabel="[ MARK DISPUTED ]"
        busyLabel="[ WORKING ... ]"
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
        title="CLOSE DISPUTE"
        subject={active ? active.reason : undefined}
        note="ENTER THE OUTCOME. AT LEAST 3 CHARACTERS ARE REQUIRED."
        confirmLabel="[ CLOSE DISPUTE ]"
        busyLabel="[ WORKING ... ]"
        busy={closeDisputeMutation.isPending}
        error={closeError}
        onConfirm={(outcome) => {
          if (outcome.trim().length < 3) {
            setCloseError("AN OUTCOME OF AT LEAST 3 CHARACTERS IS REQUIRED.");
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
