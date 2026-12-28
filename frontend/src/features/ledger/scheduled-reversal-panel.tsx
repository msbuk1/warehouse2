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
import { sentenceCase } from "@/lib/wording";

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
      showToast("Scheduled reversal cancelled.");
      setCancelOpen(false);
      setCancelError(null);
    },
    onError: (error) => {
      setCancelError(
        apiErrorMessage(
          error,
          "The scheduled reversal could not be cancelled.",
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
          title="Scheduled reversal"
          id="scheduled-reversal-error-title"
          meta=""
        />
        <PanelBody>
          <div className="error-state" role="alert">
            {apiErrorMessage(
              query.error,
              "The scheduled reversal could not be loaded.",
            )}
          </div>
          <div className="form-actions">
            <Button onClick={() => void query.refetch()}>Retry</Button>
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
          title="Scheduled reversal"
          id="scheduled-reversal-title"
          meta={sentenceCase(reversal.status) ?? undefined}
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
              <dt>Due date</dt>
              <dd>{formatDate(reversal.due_date)}</dd>
            </div>
            <div className="kv">
              <dt>Status</dt>
              <dd>{sentenceCase(reversal.status)}</dd>
            </div>
            <div className="kv">
              <dt>Original journal</dt>
              <dd>
                {reversal.original_journal_number ?? reversal.original_journal_id}
              </dd>
            </div>
            {reversal.status === "POSTED" && reversal.posted_journal_id ? (
              <div className="kv">
                <dt>Posted journal</dt>
                <dd>
                  <Link
                    className="row-link"
                    to="/finance/journals/$journalId"
                    params={{ journalId: reversal.posted_journal_id }}
                  >
                    View posted journal
                  </Link>
                </dd>
              </div>
            ) : null}
          </dl>
          {reversal.status === "EXCEPTION" ? (
            <p className="checks-note">
              The reversal could not post because its period is closed. The
              original journal remains posted. Reopen the period so the
              reversal can post, or cancel it with a reason.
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
              Cancel reversal
            </Button>
          ) : null}
        </PanelBody>
      </Panel>

      <ReasonDialog
        open={cancelOpen}
        title="Cancel scheduled reversal"
        subject={`Due ${formatDate(reversal.due_date)}. The original journal remains posted.`}
        note="Reopen the period instead if the reversal should still post."
        confirmLabel="Cancel reversal"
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
