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
import { sentenceCase } from "@/lib/wording";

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
        throw new Error("No approval selected.");
      }
      return decideApproval(selected.id, decision, reason.trim());
    },
    onSuccess: () => {
      setSelected(null);
      setReason("");
      setError(null);
      void queryClient.invalidateQueries({ queryKey: identityKeys.approvals(status, inbox) });
      showToast("Approval decision recorded.");
    },
    onError: (cause) => {
      if (isReauthenticationRequired(cause)) {
        setReauthOpen(true);
        return;
      }
      setError(cause instanceof ApiError ? cause.message : "The decision failed.");
    },
  });

  const columns: DataTableColumn<ApprovalRecord>[] = [
    {
      key: "document",
      header: "Document",
      render: (row) => (
        <>
          <span className="sku">{row.document_id}</span>{" "}
          <span className="cell-sub">{sentenceCase(row.document_type.toUpperCase())}</span>
        </>
      ),
    },
    {
      key: "value",
      header: "Value",
      numeric: true,
      render: (row) => money(row.value),
    },
    {
      key: "threshold",
      header: "Threshold",
      numeric: true,
      render: (row) => money(row.threshold),
    },
    {
      key: "requested",
      header: "Requested by",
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
      header: "Reason",
      render: (row) => row.reason ?? "—",
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusPill tone={STATUS_TONE[row.status]}>{row.status}</StatusPill>
      ),
    },
    {
      key: "actions",
      header: "Action",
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
              Decide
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
        title="Approval inbox"
        subtitle="Separate records · No document status is changed here"
        breadcrumbs={[{ label: "System" }, { label: "Approvals" }]}
        actions={
          <Select
            aria-label="Approval status"
            value={status}
            onChange={(event) => setStatus(event.target.value)}
          >
            <option value="PENDING">Pending</option>
            <option value="APPROVED">Approved</option>
            <option value="REJECTED">Rejected</option>
          </Select>
        }
      />
      <Panel aria-labelledby="approvals-title">
        <PanelHead
          title="Approvals"
          id="approvals-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
          actions={
            <label className="check-row">
              <input
                type="checkbox"
                checked={inbox}
                onChange={(event) => setInbox(event.target.checked)}
              />
              <span>Only actionable by me</span>
            </label>
          }
        />
        <PanelBody>
          {query.isPending ? (
            <div className="empty-state" role="status">
              <strong>Loading approvals</strong>
              Reading the approval inbox.
            </div>
          ) : query.isError ? (
            <div>
              <div className="error-state" role="alert">
                {query.error instanceof ApiError
                  ? query.error.message
                  : "The approval inbox could not be loaded."}
              </div>
              <div className="form-actions">
                <Button onClick={() => void query.refetch()}>Retry</Button>
              </div>
            </div>
          ) : query.data.data.length === 0 ? (
            <div className="empty-state">
              <strong>No approvals</strong>
              Nothing matches the current filter. New requests appear here.
            </div>
          ) : (
            <DataTable
              columns={columns}
              rows={query.data.data}
              getRowKey={(row) => row.id}
              caption="Approval records with document, value, threshold, requester, status and decision."
              emptyTitle="No approvals"
              emptyMessage="Nothing matches the current filter."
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
            <span className="dialog-eyebrow">Approval</span>
            <h2 className="dialog-title" id="decision-title">
              {selected?.document_id}
            </h2>
            <p className="dialog-sub">
              {sentenceCase(selected?.document_type.toUpperCase())} ·{" "}
              {selected ? money(selected.value) : ""} · Threshold{" "}
              {selected ? money(selected.threshold) : ""}
            </p>
          </div>
        </div>
        <div className="dialog-body">
          {error ? (
            <p className="auth-error" role="alert">
              {error}
            </p>
          ) : null}
          <Field label="Decision" htmlFor="decision-value" required>
            <Select
              id="decision-value"
              value={decision}
              onChange={(event) =>
                setDecision(event.target.value as "APPROVED" | "REJECTED")
              }
            >
              <option value="APPROVED">Approve</option>
              <option value="REJECTED">Reject</option>
            </Select>
          </Field>
          <Field label="Reason" htmlFor="decision-reason" required>
            <Textarea
              ref={reasonRef}
              id="decision-reason"
              rows={3}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </Field>
          <p className="auth-hint">
            The approval record changes. The document status does not.
          </p>
        </div>
        <div className="dialog-foot">
          <Button onClick={() => setSelected(null)}>Cancel</Button>
          <Button
            variant="primary"
            disabled={decide.isPending || reason.trim().length < 3}
            onClick={() => decide.mutate()}
          >
            {decide.isPending ? "Saving…" : "Record decision"}
          </Button>
        </div>
      </Dialog>

      <ReauthDialog
        open={reauthOpen}
        onClose={() => setReauthOpen(false)}
        onAuthenticated={() => showToast("Re-authenticated. Record the decision again.")}
      />
    </>
  );
}
