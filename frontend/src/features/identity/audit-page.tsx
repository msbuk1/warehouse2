import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelFoot, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { ApiError } from "@/lib/api/client";
import type { AuditEventRecord } from "@/lib/api/identity";
import { auditQueryOptions } from "@/features/identity/queries";
import { t } from "@/lib/labels";

const PAGE_SIZE = 25;

function stamp(value: string): string {
  return new Date(value).toISOString().slice(0, 19).replace("T", " ");
}

function payloadSummary(row: AuditEventRecord): string {
  const payload = row.after_values ?? row.before_values;
  if (!payload) {
    return "—";
  }
  return Object.keys(payload).slice(0, 4).join(", ");
}

export function AuditPage() {
  const [actorInput, setActorInput] = useState("");
  const [actionInput, setActionInput] = useState("");
  const [actor, setActor] = useState("");
  const [action, setAction] = useState("");
  const [privileged, setPrivileged] = useState(false);
  const [page, setPage] = useState(1);
  const query = useQuery(
    auditQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      actor: actor || undefined,
      action: action || undefined,
      privileged: privileged ? true : undefined,
    }),
  );

  const columns: DataTableColumn<AuditEventRecord>[] = [
    {
      key: "time",
      header: t("identity.time", "Time"),
      render: (row) => stamp(row.occurred_at),
    },
    {
      key: "actor",
      header: t("identity.actor", "Actor"),
      render: (row) => <span className="sku">{row.actor}</span>,
    },
    {
      key: "action",
      header: t("common.action", "Action"),
      render: (row) => row.action,
    },
    {
      key: "entity",
      header: t("identity.entity", "Entity"),
      render: (row) => (
        <>
          {row.entity_type}
          <br />
          <span className="cell-sub">{row.entity_id}</span>
        </>
      ),
    },
    {
      key: "payload",
      header: t("common.fields", "Fields"),
      render: (row) => <span className="cell-sub">{payloadSummary(row)}</span>,
    },
    {
      key: "reason",
      header: t("common.reason", "Reason"),
      render: (row) => row.reason ?? "—",
    },
    {
      key: "privileged",
      header: t("identity.privileged", "Privileged"),
      render: (row) =>
        row.privileged ? (
          <StatusPill tone="warning">{t("identity.privileged", "Privileged")}</StatusPill>
        ) : (
          <StatusPill tone="muted">{t("identity.routine", "Routine")}</StatusPill>
        ),
    },
  ];

  return (
    <>
      <PageHeader
        title={t("identity.audit", "Audit")}
        subtitle={t(
          "identity.append-only-privileged-actions-are-marked",
          "Append-only · Privileged actions are marked",
        )}
        breadcrumbs={[{ label: t("common.system", "System") }, { label: t("identity.audit", "Audit") }]}
      />
      <Panel aria-labelledby="audit-title">
        <PanelHead
          title={t("identity.audit-events", "Audit events")}
          id="audit-title"
          meta={query.data ? t("identity.total-events", "{total} events", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setActor(actorInput.trim());
            setAction(actionInput.trim());
          }}
        >
          <label className="filter-field filter-search">
            <span>{t("identity.actor", "Actor")}</span>
            <Input
              value={actorInput}
              onChange={(event) => setActorInput(event.target.value)}
              placeholder={t("identity.login", "Login")}
            />
          </label>
          <label className="filter-field filter-search">
            <span>{t("common.action", "Action")}</span>
            <Input
              value={actionInput}
              onChange={(event) => setActionInput(event.target.value)}
              placeholder="approval.approved"
            />
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              checked={privileged}
              onChange={(event) => {
                setPrivileged(event.target.checked);
                setPage(1);
              }}
            />
            <span>{t("identity.privileged-only", "Privileged only")}</span>
          </label>
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
            <Button
              onClick={() => {
                setActorInput("");
                setActionInput("");
                setActor("");
                setAction("");
                setPrivileged(false);
                setPage(1);
              }}
            >
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state" role="status">
            <strong>{t("identity.loading-audit", "Loading audit")}</strong>
            {t("identity.reading-the-append-only-trail", "Reading the append-only trail.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {query.error instanceof ApiError
                ? query.error.message
                : t("identity.the-audit-trail-could-not-be-loaded", "The audit trail could not be loaded.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
            </div>
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => String(row.id)}
            caption={t(
              "identity.audit-events-with-time-actor-action-entity",
              "Audit events with time, actor, action, entity, changed fields, reason and privileged marker.",
            )}
            emptyTitle={t("identity.no-audit-events", "No audit events")}
            emptyMessage={t("identity.nothing-matches-the-current-filter", "Nothing matches the current filter.")}
          />
        )}
        {query.data ? (
          <PanelFoot>
            <Pagination
              page={query.data.pagination.page}
              pageSize={query.data.pagination.page_size}
              total={query.data.pagination.total}
              onPageChange={setPage}
              unit={t("identity.events", "events")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
