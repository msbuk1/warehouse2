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
      header: "TIME",
      render: (row) => stamp(row.occurred_at),
    },
    {
      key: "actor",
      header: "ACTOR",
      render: (row) => <span className="sku">{row.actor}</span>,
    },
    {
      key: "action",
      header: "ACTION",
      render: (row) => row.action,
    },
    {
      key: "entity",
      header: "ENTITY",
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
      header: "FIELDS",
      render: (row) => <span className="cell-sub">{payloadSummary(row)}</span>,
    },
    {
      key: "reason",
      header: "REASON",
      render: (row) => row.reason ?? "—",
    },
    {
      key: "privileged",
      header: "PRIVILEGED",
      render: (row) =>
        row.privileged ? (
          <StatusPill tone="warning">PRIVILEGED</StatusPill>
        ) : (
          <StatusPill tone="muted">ROUTINE</StatusPill>
        ),
    },
  ];

  return (
    <>
      <PageHeader
        title="AUDIT"
        subtitle="APPEND-ONLY · PRIVILEGED ACTIONS ARE MARKED"
        breadcrumbs={[{ label: "SYSTEM" }, { label: "AUDIT" }]}
      />
      <Panel aria-labelledby="audit-title">
        <PanelHead
          title="AUDIT EVENTS"
          id="audit-title"
          meta={query.data ? `${query.data.pagination.total} EVENTS` : "LOADING"}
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
            <span>ACTOR</span>
            <Input
              value={actorInput}
              onChange={(event) => setActorInput(event.target.value)}
              placeholder="LOGIN"
            />
          </label>
          <label className="filter-field filter-search">
            <span>ACTION</span>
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
            <span>PRIVILEGED ONLY</span>
          </label>
          <div className="filter-actions">
            <Button type="submit">[ APPLY ]</Button>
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
              [ RESET ]
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state" role="status">
            <strong>LOADING AUDIT</strong>
            READING THE APPEND-ONLY TRAIL.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              [!]{" "}
              {query.error instanceof ApiError
                ? query.error.message
                : "THE AUDIT TRAIL COULD NOT BE LOADED."}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
            </div>
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => String(row.id)}
            caption="Audit events with time, actor, action, entity, changed fields, reason and privileged marker."
            emptyTitle="NO AUDIT EVENTS"
            emptyMessage="NOTHING MATCHES THE CURRENT FILTER."
          />
        )}
        {query.data ? (
          <PanelFoot>
            <Pagination
              page={query.data.pagination.page}
              pageSize={query.data.pagination.page_size}
              total={query.data.pagination.total}
              onPageChange={setPage}
              unit="EVENTS"
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
