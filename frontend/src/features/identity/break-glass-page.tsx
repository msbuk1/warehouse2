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
import { t } from "@/lib/labels";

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
      showToast(t("identity.break-glass-access-granted-and-audited", "Break-glass access granted and audited."));
    },
    onError: (cause) => {
      if (isReauthenticationRequired(cause)) {
        setReauthOpen(true);
        return;
      }
      setError(cause instanceof ApiError ? cause.message : t("identity.the-grant-failed", "The grant failed."));
    },
  });

  const revoke = useMutation({
    mutationFn: (assignmentId: string) => revokeBreakGlass(assignmentId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: identityKeys.breakGlass });
      showToast(t("identity.break-glass-access-revoked", "Break-glass access revoked."));
    },
    onError: (cause) => {
      if (isReauthenticationRequired(cause)) {
        setReauthOpen(true);
        return;
      }
      setError(cause instanceof ApiError ? cause.message : t("identity.the-revocation-failed", "The revocation failed."));
    },
  });

  const columns: DataTableColumn<BreakGlassRecord>[] = [
    {
      key: "login",
      header: t("identity.user", "User"),
      render: (row) => <span className="sku">{row.login}</span>,
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) =>
        row.is_active ? (
          <StatusPill tone="warning">{t("common.active", "Active")}</StatusPill>
        ) : row.revoked_at ? (
          <StatusPill tone="muted">{t("identity.revoked", "Revoked")}</StatusPill>
        ) : (
          <StatusPill tone="muted">{t("identity.expired", "Expired")}</StatusPill>
        ),
    },
    {
      key: "assigned",
      header: t("identity.granted", "Granted"),
      render: (row) => (
        <>
          {stamp(row.assigned_at)}
          <br />
          <span className="cell-sub">{row.assigned_by ?? t("common.system", "System")}</span>
        </>
      ),
    },
    {
      key: "expires",
      header: t("identity.expires", "Expires"),
      render: (row) => stamp(row.expires_at),
    },
    {
      key: "reason",
      header: t("common.reason", "Reason"),
      render: (row) => row.reason ?? "—",
    },
    {
      key: "actions",
      header: t("common.action", "Action"),
      render: (row) =>
        canRequest && row.is_active ? (
          <button
            type="button"
            className="row-action"
            disabled={revoke.isPending}
            onClick={() => revoke.mutate(row.assignment_id)}
          >
            {t("identity.action-revoke", "Revoke")}
          </button>
        ) : (
          <span className="cell-sub">—</span>
        ),
    },
  ];

  return (
    <>
      <PageHeader
        title={t("identity.break-glass", "Break glass")}
        subtitle={t(
          "identity.explicit-time-bound-audited-no-implicit-god",
          "Explicit · Time-bound · Audited · No implicit god mode",
        )}
        breadcrumbs={[{ label: t("common.system", "System") }, { label: t("identity.break-glass", "Break glass") }]}
      />
      {error ? (
        <div className="error-state" role="alert">
          {error}
        </div>
      ) : null}
      <div className="identity-grid">
        <Panel aria-labelledby="break-glass-list-title">
          <PanelHead
            title={t("identity.emergency-access-grants", "Emergency access grants")}
            id="break-glass-list-title"
            meta={
              grantsQuery.data
                ? t(
                  "identity.count-active",
                  "{count} active",
                  { count: grantsQuery.data.filter((grant) => grant.is_active).length },
                )
                : t("common.loading", "Loading")
            }
          />
          {grantsQuery.isPending ? (
            <div className="empty-state" role="status">
              <strong>{t("identity.loading-grants", "Loading grants")}</strong>
              {t(
                "identity.reading-active-and-expired-break-glass-access",
                "Reading active and expired break-glass access.",
              )}
            </div>
          ) : grantsQuery.isError ? (
            <div className="panel-body">
              <div className="error-state" role="alert">
                {t("identity.break-glass-grants-could-not-be-loaded", "Break-glass grants could not be loaded.")}
              </div>
              <div className="form-actions">
                <Button onClick={() => void grantsQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
              </div>
            </div>
          ) : (
            <DataTable
              columns={columns}
              rows={grantsQuery.data}
              getRowKey={(row) => row.assignment_id}
              caption={t(
                "identity.break-glass-grants-with-user-status-grant",
                "Break-glass grants with user, status, grant time, expiry and reason.",
              )}
              emptyTitle={t("identity.no-grants", "No grants")}
              emptyMessage={t("identity.no-break-glass-access-has-been-granted", "No break-glass access has been granted.")}
            />
          )}
        </Panel>

        <Panel aria-labelledby="break-glass-form-title">
          <PanelHead
            title={t("identity.grant-access", "Grant access")}
            id="break-glass-form-title"
            meta={t("common.reason-required", "Reason required")}
          />
          <PanelBody>
            {canRequest ? (
              <div className="form-grid">
                <Field label={t("identity.user", "User")} htmlFor="break-glass-user" required>
                  <Select
                    id="break-glass-user"
                    value={userId}
                    onChange={(event) => setUserId(event.target.value)}
                  >
                    <option value="">{t("identity.select-a-user", "Select a user")}</option>
                    {usersQuery.data?.data.map((user) => (
                      <option key={user.id} value={user.id}>
                        {user.login} · {user.display_name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label={t("identity.duration-minutes", "Duration, minutes")}
                  htmlFor="break-glass-duration"
                  required
                  hint={t("identity.5-to-120-minutes", "5 to 120 minutes")}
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
                  label={t("common.reason", "Reason")}
                  htmlFor="break-glass-reason"
                  required
                  className="field--full"
                  hint={t(
                    "identity.at-least-10-characters-recorded-in-the",
                    "At least 10 characters. Recorded in the audit trail.",
                  )}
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
                <strong>{t("common.read-only", "Read only")}</strong>
                {t(
                  "identity.you-can-view-grants-but-not-request",
                  "You can view grants but not request or revoke them.",
                )}
              </div>
            )}
          </PanelBody>
          {canRequest ? (
            <PanelFoot>
              <span>{t(
                "identity.privileged-action-re-authentication-required",
                "Privileged action · Re-authentication required",
              )}</span>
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
                {grant.isPending ? t("identity.action-granting", "Granting…") : t("identity.action-grant", "Grant")}
              </Button>
            </PanelFoot>
          ) : null}
        </Panel>
      </div>
      <ReauthDialog
        open={reauthOpen}
        onClose={() => setReauthOpen(false)}
        onAuthenticated={() => showToast(t(
          "identity.re-authenticated-submit-the-action-again",
          "Re-authenticated. Submit the action again.",
        ))}
      />
    </>
  );
}
