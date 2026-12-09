import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import type { ScheduledReversalStatus } from "./api";
import { apiErrorMessage, isNotFound } from "./errors";
import { formatDate } from "./format";
import { ReasonDialog } from "./reason-dialog";
import {
  cancelScheduledReversalAndInvalidate,
  journalScheduledReversalQueryOptions,
} from "./queries";

export interface ScheduledReversalPanelProps {
  journalId: string;
  canCancel: boolean;
}

function statusTone(status: ScheduledReversalStatus) {
  if (status === "POSTED") return "success" as const;
  if (status === "EXCEPTION") return "danger" as const;
  if (status === "CANCELLED") return "muted" as const;
  return "default" as const;
}

/**
 * The scheduled reversal linked to a journal. Hidden while loading and when
 * the journal has none (endpoint 404 / null); a non-404 failure shows itself.
 */
export function ScheduledReversalPanel({
  journalId,
  canCancel,
}: ScheduledReversalPanelProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);

  const query = useQuery(journalScheduledReversalQueryOptions(journalId));
  const reversal = query.data ?? null;

  const cancel = useMutation({
    mutationFn: (reason: string) =>
      cancelScheduledReversalAndInvalidate(
        queryClient,
        reversal?.id ?? "",
        reason,
      ),
    onSuccess: () => {
      showToast("SCHEDULED REVERSAL CANCELLED.");
      setCancelOpen(false);
      setCancelError(null);
    },
    onError: (error) => {
      setCancelError(
        apiErrorMessage(
          error,
          "THE SCHEDULED REVERSAL COULD NOT BE CANCELLED.",
        ),
      );
    },
  });

  if (query.isPending) {
    return null;
  }

  if (query.isError) {
    if (isNotFound(query.error)) {
      return null;
    }
    return (
      <Panel aria-labelledby="scheduled-reversal-error-title">
        <PanelHead
          title="SCHEDULED REVERSAL"
          id="scheduled-reversal-error-title"
          meta="[!]"
        />
        <PanelBody>
          <div className="error-state" role="alert">
            [!]{" "}
            {apiErrorMessage(
              query.error,
              "THE SCHEDULED REVERSAL COULD NOT BE LOADED.",
            )}
          </div>
          <div className="form-actions">
            <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
          </div>
        </PanelBody>
      </Panel>
    );
  }

  if (!reversal) {
    return null;
  }

  return (
    <>
      <Panel aria-labelledby="scheduled-reversal-title">
        <PanelHead
          title="SCHEDULED REVERSAL"
          id="scheduled-reversal-title"
          meta={reversal.status}
        />
        <PanelBody>
          <p className="rail-status">
            <StatusPill
              tone={statusTone(reversal.status)}
              done={reversal.status === "POSTED"}
            >
              {reversal.status}
            </StatusPill>
          </p>
          <dl>
            <div className="kv">
              <dt>DUE DATE</dt>
              <dd>{formatDate(reversal.due_date)}</dd>
            </div>
            <div className="kv">
              <dt>STATUS</dt>
              <dd>{reversal.status}</dd>
            </div>
            <div className="kv">
              <dt>ORIGINAL JOURNAL</dt>
              <dd>
                {reversal.original_journal_number ?? reversal.original_journal_id}
              </dd>
            </div>
            {reversal.status === "POSTED" && reversal.posted_journal_id ? (
              <div className="kv">
                <dt>POSTED JOURNAL</dt>
                <dd>
                  <Link
                    className="row-link"
                    to="/finance/journals/$journalId"
                    params={{ journalId: reversal.posted_journal_id }}
                  >
                    VIEW POSTED JOURNAL
                  </Link>
                </dd>
              </div>
            ) : null}
          </dl>
          {reversal.status === "EXCEPTION" ? (
            <p className="checks-note">
              THE REVERSAL COULD NOT POST BECAUSE ITS PERIOD IS CLOSED. THE
              ORIGINAL JOURNAL REMAINS POSTED. REOPEN THE PERIOD SO THE
              REVERSAL CAN POST, OR CANCEL IT WITH A REASON.
            </p>
          ) : null}
          {reversal.status === "EXCEPTION" && canCancel ? (
            <Button
              variant="danger"
              className="btn-block"
              onClick={() => {
                setCancelError(null);
                setCancelOpen(true);
              }}
            >
              [ CANCEL REVERSAL ]
            </Button>
          ) : null}
        </PanelBody>
      </Panel>

      <ReasonDialog
        open={cancelOpen}
        title="CANCEL SCHEDULED REVERSAL"
        subject={`DUE ${formatDate(reversal.due_date)}. THE ORIGINAL JOURNAL REMAINS POSTED.`}
        note="REOPEN THE PERIOD INSTEAD IF THE REVERSAL SHOULD STILL POST."
        confirmLabel="[ CANCEL REVERSAL ]"
        busy={cancel.isPending}
        error={cancelError}
        onConfirm={(reason) => cancel.mutate(reason)}
        onClose={() => {
          if (!cancel.isPending) {
            setCancelOpen(false);
            setCancelError(null);
          }
        }}
      />
    </>
  );
}
