import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { ApiError } from "@/lib/api/client";
import {
  decideApproval,
  type ApprovalRecord,
} from "@/lib/api/identity";
import {
  approvalsQueryOptions,
  identityKeys,
} from "@/features/identity/queries";
import { isReauthenticationRequired } from "@/features/identity/errors";
import { ReauthDialog } from "@/features/identity/reauth-dialog";
import { t } from "@/lib/labels";
import { codeLabel } from "@/lib/wording";

const STATUS_TONE: Record<ApprovalRecord["status"], StatusPillTone> = {
  PENDING: "warning",
  APPROVED: "default",
  REJECTED: "muted",
};

function money(value: string): string {
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: "GBP",
    minimumFractionDigits: 2,
  }).format(Number(value));
}

function stamp(value: string): string {
  return new Date(value).toISOString().slice(0, 16).replace("T", " ");
}

export interface ApprovalsPageProps {
  canDecide: boolean;
}

export function ApprovalsPage({ canDecide }: ApprovalsPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [status, setStatus] = useState("PENDING");
  const [inbox, setInbox] = useState(true);
  const [selected, setSelected] = useState<ApprovalRecord | null>(null);
  const [decision, setDecision] = useState<"APPROVED" | "REJECTED">("APPROVED");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [reauthOpen, setReauthOpen] = useState(false);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const query = useQuery(approvalsQueryOptions(status, inbox));

  const decide = useMutation({
    mutationFn: () => {
      if (!selected) {
        throw new Error(t("identity.no-approval-selected", "No approval selected."));
      }
      return decideApproval(selected.id, decision, reason.trim());
    },
    onSuccess: () => {
      setSelected(null);
      setReason("");
      setError(null);
      void queryClient.invalidateQueries({ queryKey: identityKeys.approvals(status, inbox) });
      showToast(t("identity.approval-decision-recorded", "Approval decision recorded."));
    },
    onError: (cause) => {
      if (isReauthenticationRequired(cause)) {
        setReauthOpen(true);
        return;
      }
      setError(cause instanceof ApiError ? cause.message : t("identity.the-decision-failed", "The decision failed."));
    },
  });

  const columns: DataTableColumn<ApprovalRecord>[] = [
    {
      key: "document",
      header: t("common.document", "Document"),
      render: (row) => (
        <>
          <span className="sku">{row.document_id}</span>{" "}
          <span className="cell-sub">{codeLabel(row.document_type)}</span>
        </>
      ),
    },
    {
      key: "value",
      header: t("common.value", "Value"),
      numeric: true,
      render: (row) => money(row.value),
    },
    {
      key: "threshold",
      header: t("identity.threshold", "Threshold"),
      numeric: true,
      render: (row) => money(row.threshold),
    },
    {
      key: "requested",
      header: t("common.requested-by", "Requested by"),
      render: (row) => (
        <>
          {row.requested_by}
          <br />
          <span className="cell-sub">{stamp(row.requested_at)}</span>
        </>
      ),
    },
    {
      key: "reason",
      header: t("common.reason", "Reason"),
      render: (row) => row.reason ?? "—",
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone={STATUS_TONE[row.status]}>{row.status}</StatusPill>
      ),
    },
    {
      key: "actions",
      header: t("common.action", "Action"),
      render: (row) =>
        canDecide && row.status === "PENDING" ? (
          <span className="row-actions">
            <button
              type="button"
              className="row-action"
              onClick={() => {
                setSelected(row);
                setDecision("APPROVED");
                setReason("");
                setError(null);
              }}
            >
              {t("identity.action-decide", "Decide")}
            </button>
          </span>
        ) : (
          <span className="cell-sub">
            {row.decided_by ? `${row.decided_by} · ${stamp(row.decided_at ?? "")}` : "—"}
          </span>
        ),
    },
  ];

  return (
    <>
      <PageHeader
        title={t("identity.approval-inbox", "Approval inbox")}
        subtitle={t(
          "identity.separate-records-no-document-status-is-changed",
          "Separate records · No document status is changed here",
        )}
        breadcrumbs={[{ label: t("common.system", "System") }, { label: t("identity.approvals", "Approvals") }]}
        actions={
          <Select
            aria-label={t("identity.approval-status", "Approval status")}
            value={status}
            onChange={(event) => setStatus(event.target.value)}
          >
            <option value="PENDING">{t("identity.pending", "Pending")}</option>
            <option value="APPROVED">{t("common.approved", "Approved")}</option>
            <option value="REJECTED">{t("identity.rejected", "Rejected")}</option>
          </Select>
        }
      />
      <Panel aria-labelledby="approvals-title">
        <PanelHead
          title={t("identity.approvals", "Approvals")}
          id="approvals-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
          actions={
            <label className="check-row">
              <input
                type="checkbox"
                checked={inbox}
                onChange={(event) => setInbox(event.target.checked)}
              />
              <span>{t("identity.only-actionable-by-me", "Only actionable by me")}</span>
            </label>
          }
        />
        <PanelBody>
          {query.isPending ? (
            <div className="empty-state" role="status">
              <strong>{t("identity.loading-approvals", "Loading approvals")}</strong>
              {t("identity.reading-the-approval-inbox", "Reading the approval inbox.")}
            </div>
          ) : query.isError ? (
            <div>
              <div className="error-state" role="alert">
                {query.error instanceof ApiError
                  ? query.error.message
                  : t("identity.the-approval-inbox-could-not-be-loaded", "The approval inbox could not be loaded.")}
              </div>
              <div className="form-actions">
                <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
              </div>
            </div>
          ) : query.data.data.length === 0 ? (
            <div className="empty-state">
              <strong>{t("identity.no-approvals", "No approvals")}</strong>
              {t(
                "identity.nothing-matches-the-current-filter-new-requests",
                "Nothing matches the current filter. New requests appear here.",
              )}
            </div>
          ) : (
            <DataTable
              columns={columns}
              rows={query.data.data}
              getRowKey={(row) => row.id}
              caption={t(
                "identity.approval-records-with-document-value-threshold-requester",
                "Approval records with document, value, threshold, requester, status and decision.",
              )}
              emptyTitle={t("identity.no-approvals", "No approvals")}
              emptyMessage={t("identity.nothing-matches-the-current-filter", "Nothing matches the current filter.")}
            />
          )}
        </PanelBody>
      </Panel>

      <Dialog
        open={selected !== null}
        onClose={() => setSelected(null)}
        aria-labelledby="decision-title"
        initialFocusRef={reasonRef}
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">{t("common.approval", "Approval")}</span>
            <h2 className="dialog-title" id="decision-title">
              {selected?.document_id}
            </h2>
            <p className="dialog-sub">
              {codeLabel(selected?.document_type)} ·{" "}
              {selected ? money(selected.value) : ""} · {t(
                "identity.threshold-threshold",
                "Threshold {threshold}",
                { threshold: selected ? money(selected.threshold) : "" },
              )}
            </p>
          </div>
        </div>
        <div className="dialog-body">
          {error ? (
            <p className="auth-error" role="alert">
              {error}
            </p>
          ) : null}
          <Field label={t("identity.decision", "Decision")} htmlFor="decision-value" required>
            <Select
              id="decision-value"
              value={decision}
              onChange={(event) =>
                setDecision(event.target.value as "APPROVED" | "REJECTED")
              }
            >
              <option value="APPROVED">{t("identity.approve", "Approve")}</option>
              <option value="REJECTED">{t("identity.reject", "Reject")}</option>
            </Select>
          </Field>
          <Field label={t("common.reason", "Reason")} htmlFor="decision-reason" required>
            <Textarea
              ref={reasonRef}
              id="decision-reason"
              rows={3}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </Field>
          <p className="auth-hint">
            {t(
              "identity.the-approval-record-changes-the-document-status",
              "The approval record changes. The document status does not.",
            )}
          </p>
        </div>
        <div className="dialog-foot">
          <Button onClick={() => setSelected(null)}>{t("common.action-cancel", "Cancel")}</Button>
          <Button
            variant="primary"
            disabled={decide.isPending || reason.trim().length < 3}
            onClick={() => decide.mutate()}
          >
            {decide.isPending ? t("common.action-saving", "Saving…") : t("identity.record-decision", "Record decision")}
          </Button>
        </div>
      </Dialog>

      <ReauthDialog
        open={reauthOpen}
        onClose={() => setReauthOpen(false)}
        onAuthenticated={() => showToast(t(
          "common.re-authenticated-record-the-decision-again",
          "Re-authenticated. Record the decision again.",
        ))}
      />
    </>
  );
}
