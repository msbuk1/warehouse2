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
      header: "Time",
      render: (row) => stamp(row.occurred_at),
    },
    {
      key: "actor",
      header: "Actor",
      render: (row) => <span className="sku">{row.actor}</span>,
    },
    {
      key: "action",
      header: "Action",
      render: (row) => row.action,
    },
    {
      key: "entity",
      header: "Entity",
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
      header: "Fields",
      render: (row) => <span className="cell-sub">{payloadSummary(row)}</span>,
    },
    {
      key: "reason",
      header: "Reason",
      render: (row) => row.reason ?? "—",
    },
    {
      key: "privileged",
      header: "Privileged",
      render: (row) =>
        row.privileged ? (
          <StatusPill tone="warning">Privileged</StatusPill>
        ) : (
          <StatusPill tone="muted">Routine</StatusPill>
        ),
    },
  ];

  return (
    <>
      <PageHeader
        title="Audit"
        subtitle="Append-only · Privileged actions are marked"
        breadcrumbs={[{ label: "System" }, { label: "Audit" }]}
      />
      <Panel aria-labelledby="audit-title">
        <PanelHead
          title="Audit events"
          id="audit-title"
          meta={query.data ? `${query.data.pagination.total} events` : "Loading"}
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
            <span>Actor</span>
            <Input
              value={actorInput}
              onChange={(event) => setActorInput(event.target.value)}
              placeholder="Login"
            />
          </label>
          <label className="filter-field filter-search">
            <span>Action</span>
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
            <span>Privileged only</span>
          </label>
          <div className="filter-actions">
            <Button type="submit">Apply</Button>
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
              Reset
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state" role="status">
            <strong>Loading audit</strong>
            Reading the append-only trail.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {query.error instanceof ApiError
                ? query.error.message
                : "The audit trail could not be loaded."}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>Retry</Button>
            </div>
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => String(row.id)}
            caption="Audit events with time, actor, action, entity, changed fields, reason and privileged marker."
            emptyTitle="No audit events"
            emptyMessage="Nothing matches the current filter."
          />
        )}
        {query.data ? (
          <PanelFoot>
            <Pagination
              page={query.data.pagination.page}
              pageSize={query.data.pagination.page_size}
              total={query.data.pagination.total}
              onPageChange={setPage}
              unit="events"
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
