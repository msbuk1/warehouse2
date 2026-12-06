import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { ApiError } from "@/lib/api/client";
import {
  grantBreakGlass,
  revokeBreakGlass,
  type BreakGlassRecord,
} from "@/lib/api/identity";
import {
  breakGlassQueryOptions,
  identityKeys,
  usersQueryOptions,
} from "@/features/identity/queries";
import { isReauthenticationRequired } from "@/features/identity/errors";
import { ReauthDialog } from "@/features/identity/reauth-dialog";

function stamp(value: string): string {
  return new Date(value).toISOString().slice(0, 16).replace("T", " ");
}

export interface BreakGlassPageProps {
  canRequest: boolean;
}

export function BreakGlassPage({ canRequest }: BreakGlassPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const grantsQuery = useQuery(breakGlassQueryOptions());
  const usersQuery = useQuery(usersQueryOptions({ page: 1, pageSize: 100 }));
  const [userId, setUserId] = useState("");
  const [reason, setReason] = useState("");
  const [duration, setDuration] = useState("30");
  const [error, setError] = useState<string | null>(null);
  const [reauthOpen, setReauthOpen] = useState(false);

  const grant = useMutation({
    mutationFn: () =>
      grantBreakGlass({
        user_id: userId,
        reason: reason.trim(),
        duration_minutes: Number(duration),
      }),
    onSuccess: () => {
      setReason("");
      setError(null);
      void queryClient.invalidateQueries({ queryKey: identityKeys.breakGlass });
      showToast("BREAK-GLASS ACCESS GRANTED AND AUDITED.");
    },
    onError: (cause) => {
      if (isReauthenticationRequired(cause)) {
        setReauthOpen(true);
        return;
      }
      setError(cause instanceof ApiError ? cause.message : "THE GRANT FAILED.");
    },
  });

  const revoke = useMutation({
    mutationFn: (assignmentId: string) => revokeBreakGlass(assignmentId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: identityKeys.breakGlass });
      showToast("BREAK-GLASS ACCESS REVOKED.");
    },
    onError: (cause) => {
      if (isReauthenticationRequired(cause)) {
        setReauthOpen(true);
        return;
      }
      setError(cause instanceof ApiError ? cause.message : "THE REVOCATION FAILED.");
    },
  });

  const columns: DataTableColumn<BreakGlassRecord>[] = [
    {
      key: "login",
      header: "USER",
      render: (row) => <span className="sku">{row.login}</span>,
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) =>
        row.is_active ? (
          <StatusPill tone="warning">ACTIVE</StatusPill>
        ) : row.revoked_at ? (
          <StatusPill tone="muted">REVOKED</StatusPill>
        ) : (
          <StatusPill tone="muted">EXPIRED</StatusPill>
        ),
    },
    {
      key: "assigned",
      header: "GRANTED",
      render: (row) => (
        <>
          {stamp(row.assigned_at)}
          <br />
          <span className="cell-sub">{row.assigned_by ?? "SYSTEM"}</span>
        </>
      ),
    },
    {
      key: "expires",
      header: "EXPIRES",
      render: (row) => stamp(row.expires_at),
    },
    {
      key: "reason",
      header: "REASON",
      render: (row) => row.reason ?? "—",
    },
    {
      key: "actions",
      header: "ACTION",
      render: (row) =>
        canRequest && row.is_active ? (
          <button
            type="button"
            className="row-action"
            disabled={revoke.isPending}
            onClick={() => revoke.mutate(row.assignment_id)}
          >
            [ REVOKE ]
          </button>
        ) : (
          <span className="cell-sub">—</span>
        ),
    },
  ];

  return (
    <>
      <PageHeader
        title="BREAK GLASS"
        subtitle="EXPLICIT · TIME-BOUND · AUDITED · NO IMPLICIT GOD MODE"
        breadcrumbs={[{ label: "SYSTEM" }, { label: "BREAK GLASS" }]}
      />
      {error ? (
        <div className="error-state" role="alert">
          [!] {error}
        </div>
      ) : null}
      <div className="identity-grid">
        <Panel aria-labelledby="break-glass-list-title">
          <PanelHead
            title="EMERGENCY ACCESS GRANTS"
            id="break-glass-list-title"
            meta={
              grantsQuery.data
                ? `${grantsQuery.data.filter((grant) => grant.is_active).length} ACTIVE`
                : "LOADING"
            }
          />
          {grantsQuery.isPending ? (
            <div className="empty-state" role="status">
              <strong>LOADING GRANTS</strong>
              READING ACTIVE AND EXPIRED BREAK-GLASS ACCESS.
            </div>
          ) : grantsQuery.isError ? (
            <div className="panel-body">
              <div className="error-state" role="alert">
                [!] BREAK-GLASS GRANTS COULD NOT BE LOADED.
              </div>
              <div className="form-actions">
                <Button onClick={() => void grantsQuery.refetch()}>[ RETRY ]</Button>
              </div>
            </div>
          ) : (
            <DataTable
              columns={columns}
              rows={grantsQuery.data}
              getRowKey={(row) => row.assignment_id}
              caption="Break-glass grants with user, status, grant time, expiry and reason."
              emptyTitle="NO GRANTS"
              emptyMessage="NO BREAK-GLASS ACCESS HAS BEEN GRANTED."
            />
          )}
        </Panel>

        <Panel aria-labelledby="break-glass-form-title">
          <PanelHead
            title="GRANT ACCESS"
            id="break-glass-form-title"
            meta="REASON REQUIRED"
          />
          <PanelBody>
            {canRequest ? (
              <div className="form-grid">
                <Field label="USER" htmlFor="break-glass-user" required>
                  <Select
                    id="break-glass-user"
                    value={userId}
                    onChange={(event) => setUserId(event.target.value)}
                  >
                    <option value="">SELECT A USER</option>
                    {usersQuery.data?.data.map((user) => (
                      <option key={user.id} value={user.id}>
                        {user.login} · {user.display_name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label="DURATION (MINUTES)"
                  htmlFor="break-glass-duration"
                  required
                  hint="5 TO 120 MINUTES"
                >
                  <Input
                    id="break-glass-duration"
                    type="number"
                    min={5}
                    max={120}
                    value={duration}
                    onChange={(event) => setDuration(event.target.value)}
                  />
                </Field>
                <Field
                  label="REASON"
                  htmlFor="break-glass-reason"
                  required
                  className="field--full"
                  hint="AT LEAST 10 CHARACTERS. RECORDED IN THE AUDIT TRAIL."
                >
                  <Textarea
                    id="break-glass-reason"
                    rows={4}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </Field>
              </div>
            ) : (
              <div className="empty-state">
                <strong>READ ONLY</strong>
                YOU CAN VIEW GRANTS BUT NOT REQUEST OR REVOKE THEM.
              </div>
            )}
          </PanelBody>
          {canRequest ? (
            <PanelFoot>
              <span>PRIVILEGED ACTION · RE-AUTHENTICATION REQUIRED</span>
              <Button
                variant="primary"
                disabled={
                  grant.isPending ||
                  !userId ||
                  reason.trim().length < 10 ||
                  Number(duration) < 5
                }
                onClick={() => grant.mutate()}
              >
                {grant.isPending ? "[ GRANTING ... ]" : "[ GRANT ]"}
              </Button>
            </PanelFoot>
          ) : null}
        </Panel>
      </div>
      <ReauthDialog
        open={reauthOpen}
        onClose={() => setReauthOpen(false)}
        onAuthenticated={() => showToast("RE-AUTHENTICATED. SUBMIT THE ACTION AGAIN.")}
      />
    </>
  );
}
