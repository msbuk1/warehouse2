import { useEffect, useId, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog } from "@/components/ui/dialog";
import {
  EntityPicker,
  type EntityPickerColumn,
} from "@/components/ui/entity-picker";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { formatMoneyGBP } from "@/features/ledger/format";
import type { CustomerGroupOut, CustomerOut } from "@/features/partners/api";
import {
  customerGroupsQueryOptions,
  customersQueryOptions,
} from "@/features/partners/queries";
import {
  createStatementRun,
  retryFailedStatements,
  type StatementOut,
  type StatementSelectionKind,
} from "./api";
import { isJobActive, statementStatusTone } from "./constants";
import { apiErrorMessage, isConflict, isUnauthenticated } from "./errors";
import {
  creditControlKeys,
  statementRunQueryOptions,
  statementsQueryOptions,
} from "./queries";

export interface StatementListPageProps {
  canRun: boolean;
  /** Set from `?runId=` after a run is created; shows the polling banner. */
  initialRunId?: string;
}

const PAGE_SIZE = 20;

const customerColumns: EntityPickerColumn<CustomerOut>[] = [
  {
    key: "code",
    header: "Code",
    render: (c) => <span className="sku">{c.code}</span>,
  },
  { key: "name", header: "Customer", render: (c) => c.name },
  {
    key: "status",
    header: "Status",
    render: (c) => (c.is_active ? "Active" : "Inactive"),
  },
];

const groupColumns: EntityPickerColumn<CustomerGroupOut>[] = [
  {
    key: "code",
    header: "Code",
    render: (g) => <span className="sku">{g.code}</span>,
  },
  { key: "name", header: "Group", render: (g) => g.name },
  {
    key: "status",
    header: "Status",
    render: (g) => (g.is_active ? "Active" : "Inactive"),
  },
];

function truncate(text: string, max = 48): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * Stored statements (feature 25): filter bar, paginated list, run setup
 * dialog, and a run-status banner (polling its job via
 * `statementRunQueryOptions`) when navigated here from run creation.
 */
export function StatementListPage({
  canRun,
  initialRunId,
}: StatementListPageProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { showToast } = useToast();

  const [filterCustomer, setFilterCustomer] = useState<CustomerOut | null>(null);
  const [statusInput, setStatusInput] = useState("all");
  const [fromInput, setFromInput] = useState("");
  const [toInput, setToInput] = useState("");
  const [applied, setApplied] = useState<{
    customerId?: string;
    status?: string;
    periodFrom?: string;
    periodTo?: string;
  }>({});
  const [page, setPage] = useState(1);
  const [filterPickerOpen, setFilterPickerOpen] = useState(false);
  const [bannerRunId, setBannerRunId] = useState(initialRunId ?? "");

  // Run setup dialog state.
  const [runOpen, setRunOpen] = useState(false);
  const [runFrom, setRunFrom] = useState("");
  const [runTo, setRunTo] = useState("");
  const [selectionKind, setSelectionKind] =
    useState<StatementSelectionKind>("ALL");
  const [selectedGroup, setSelectedGroup] = useState<CustomerGroupOut | null>(
    null,
  );
  const [selectedCustomers, setSelectedCustomers] = useState<CustomerOut[]>(
    [],
  );
  const [groupPickerOpen, setGroupPickerOpen] = useState(false);
  const [customerPickerOpen, setCustomerPickerOpen] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const runTitleId = useId();

  const customersQuery = useQuery(customersQueryOptions({ pageSize: 100 }));
  const groupsQuery = useQuery(customerGroupsQueryOptions({ pageSize: 100 }));

  const query = useQuery(
    statementsQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      customerId: applied.customerId,
      status: applied.status,
      periodFrom: applied.periodFrom,
      periodTo: applied.periodTo,
    }),
  );

  const runQuery = useQuery({
    ...statementRunQueryOptions(bannerRunId),
    enabled: Boolean(bannerRunId),
  });

  // Refresh the statement list once the banner's run reaches a terminal
  // job state, so newly rendered statements appear without a reload.
  const runJobStatus = runQuery.data?.job_status;
  useEffect(() => {
    if (runJobStatus && !isJobActive(runJobStatus)) {
      void queryClient.invalidateQueries({
        queryKey: creditControlKeys.statements(),
      });
    }
  }, [queryClient, runJobStatus]);

  const createRun = useMutation({
    mutationFn: createStatementRun,
    onSuccess: (created) => {
      showToast(
        `Statement run queued. ${created.statement_count} ${created.statement_count === 1 ? "statement" : "statements"}.`,
      );
      setRunOpen(false);
      setRunError(null);
      setBannerRunId(created.run_id);
      void navigate({
        to: "/sales/statements",
        search: { runId: created.run_id },
      });
      void queryClient.invalidateQueries({
        queryKey: creditControlKeys.statements(),
      });
    },
    onError: (error) => {
      setRunError(
        apiErrorMessage(error, "The statement run could not be queued."),
      );
    },
  });

  const retry = useMutation({
    mutationFn: (runId: string) => retryFailedStatements(runId),
    onSuccess: () => {
      showToast("Failed statements queued for retry.");
      void queryClient.invalidateQueries({
        queryKey: creditControlKeys.statementRun(bannerRunId),
      });
      void queryClient.invalidateQueries({
        queryKey: creditControlKeys.statements(),
      });
    },
    onError: (error) => {
      showToast(
        isConflict(error)
          ? "A job for this run is already in progress."
          : apiErrorMessage(error, "The retry could not be queued."),
      );
    },
  });

  const submitRun = () => {
    if (!runFrom || !runTo) {
      setRunError("Period from and period to are required.");
      return;
    }
    if (runFrom > runTo) {
      setRunError("Period from must be on or before period to.");
      return;
    }
    if (selectionKind === "GROUP" && !selectedGroup) {
      setRunError("Select a customer group.");
      return;
    }
    if (selectionKind === "LIST" && selectedCustomers.length === 0) {
      setRunError("Select at least one customer.");
      return;
    }
    setRunError(null);
    createRun.mutate({
      period_from: runFrom,
      period_to: runTo,
      selection: {
        kind: selectionKind,
        customer_group_id:
          selectionKind === "GROUP" ? selectedGroup?.id : null,
        customer_ids:
          selectionKind === "LIST"
            ? selectedCustomers.map((c) => c.id)
            : [],
      },
    });
  };

  const columns: DataTableColumn<StatementOut>[] = [
    {
      key: "customer",
      header: "Customer",
      render: (row) => (
        <Link
          className="row-link"
          to="/sales/statements/$statementId"
          params={{ statementId: row.id }}
          data-testid={`statement-link-${row.id}`}
        >
          {row.customer_name ?? row.customer_id}
        </Link>
      ),
    },
    {
      key: "period",
      header: "Period",
      render: (row) => `${row.period_from} → ${row.period_to}`,
    },
    {
      key: "version",
      header: "Version",
      numeric: true,
      render: (row) => `V${row.version}`,
    },
    {
      key: "closing",
      header: "Closing balance",
      numeric: true,
      render: (row) => formatMoneyGBP(row.closing_balance),
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <span>
          <StatusPill tone={statementStatusTone(row.status)}>
            {row.status}
          </StatusPill>
          {row.error_text ? (
            <span
              className="cell-sub"
              data-testid={`statement-error-${row.id}`}
              title={row.error_text}
            >
              {" "}
              {truncate(row.error_text)}
            </span>
          ) : null}
        </span>
      ),
    },
    {
      key: "actions",
      header: "Action",
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/sales/statements/$statementId"
            params={{ statementId: row.id }}
          >
            View
          </Link>
        </span>
      ),
    },
  ];

  const run = runQuery.data;
  const filterActive =
    applied.customerId !== undefined ||
    applied.status !== undefined ||
    applied.periodFrom !== undefined ||
    applied.periodTo !== undefined;

  return (
    <>
      <PageHeader
        title="Statements"
        subtitle="Customer statements · Runs render PDF statements per customer"
        breadcrumbs={[{ label: "Sales" }, { label: "Statements" }]}
        actions={
          canRun ? (
            <Button
              variant="primary"
              data-testid="statement-run-open"
              onClick={() => {
                setRunError(null);
                setRunOpen(true);
              }}
            >
              New statement run
            </Button>
          ) : (
            <span className="cell-sub" data-testid="statement-run-read-only">
              Read only · sales:statements:run required to run
            </span>
          )
        }
      />

      {bannerRunId ? (
        <div
          className="panel"
          role="status"
          data-testid="statement-run-banner"
          style={{ marginBottom: 10 }}
        >
          <PanelBody>
            {runQuery.isPending ? (
              <span>Statement run {bannerRunId} · Loading …</span>
            ) : runQuery.isError ? (
              <span>
                {apiErrorMessage(
                  runQuery.error,
                  "The statement run could not be loaded.",
                )}
              </span>
            ) : run ? (
              <span>
                Run {run.period_from} → {run.period_to} · Job{" "}
                <StatusPill tone="default">{run.job_status ?? "—"}</StatusPill>{" "}
                Total {run.counts.total} · Rendered {run.counts.rendered} ·
                Failed {run.counts.failed} · Pending {run.counts.pending}
                {run.job_error ? (
                  <span className="cell-sub"> · {truncate(run.job_error)}</span>
                ) : null}{" "}
                {canRun && run.counts.failed > 0 ? (
                  <Button
                    size="sm"
                    data-testid="statement-run-retry"
                    disabled={retry.isPending}
                    onClick={() => retry.mutate(bannerRunId)}
                  >
                    {retry.isPending ? "Queuing…" : "Retry failed"}
                  </Button>
                ) : null}
              </span>
            ) : null}
          </PanelBody>
        </div>
      ) : null}

      <Panel aria-labelledby="statements-title">
        <PanelHead
          title="Statements"
          id="statements-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Statement filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              customerId: filterCustomer?.id,
              status: statusInput === "all" ? undefined : statusInput,
              periodFrom: fromInput || undefined,
              periodTo: toInput || undefined,
            });
          }}
        >
          <div className="filter-field">
            <LookupField
              id="statement-filter-customer"
              label="Customer"
              value={
                filterCustomer
                  ? `${filterCustomer.code} · ${filterCustomer.name}`
                  : ""
              }
              placeholder="All customers"
              onBrowse={() => setFilterPickerOpen(true)}
              onClear={
                filterCustomer ? () => setFilterCustomer(null) : undefined
              }
              browseLabel="Browse customers"
              testId="statement-filter-customer-display"
            />
          </div>
          <div className="filter-field">
            <label htmlFor="statement-filter-status">Status</label>
            <Select
              id="statement-filter-status"
              value={statusInput}
              onChange={(e) => setStatusInput(e.target.value)}
            >
              <option value="all">All</option>
              <option value="PENDING">Pending</option>
              <option value="RENDERED">Rendered</option>
              <option value="FAILED">Failed</option>
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="statement-filter-from">Period from</label>
            <Input
              id="statement-filter-from"
              type="date"
              value={fromInput}
              onChange={(e) => setFromInput(e.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="statement-filter-to">Period to</label>
            <Input
              id="statement-filter-to"
              type="date"
              value={toInput}
              onChange={(e) => setToInput(e.target.value)}
            />
          </div>
          <div className="filter-actions">
            <Button type="submit">Apply</Button>
            <Button
              onClick={() => {
                setFilterCustomer(null);
                setStatusInput("all");
                setFromInput("");
                setToInput("");
                setApplied({});
                setPage(1);
              }}
            >
              Reset
            </Button>
          </div>
        </form>

        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading statements</strong>
            Reading stored statements.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                "The statement list could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>Retry</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  Sign in
                </Link>
              ) : null}
            </div>
          </PanelBody>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data?.data ?? []}
            getRowKey={(row) => row.id}
            caption="Customer statements with customer, period, version, closing balance and status."
            emptyTitle={filterActive ? "No matching statements" : "No statements"}
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "No statement runs have been made yet."
            }
            onRowClick={(row) =>
              void navigate({
                to: "/sales/statements/$statementId",
                params: { statementId: row.id },
              })
            }
          />
        )}
        {query.data ? (
          <PanelFoot>
            <Pagination
              page={query.data.pagination.page}
              pageSize={query.data.pagination.page_size}
              total={query.data.pagination.total}
              onPageChange={setPage}
              unit="statements"
            />
          </PanelFoot>
        ) : null}
      </Panel>

      <Dialog
        open={runOpen}
        onClose={() => {
          if (!createRun.isPending) setRunOpen(false);
        }}
        aria-labelledby={runTitleId}
        className="confirm-dialog"
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">Statement run</span>
            <h2 id={runTitleId} className="dialog-title">
              New statement run
            </h2>
            <p className="dialog-sub">
              One statement per customer for the period. The run renders in
              the background.
            </p>
          </div>
          <IconButton
            label="Close statement run dialog"
            size="sm"
            onClick={() => {
              if (!createRun.isPending) setRunOpen(false);
            }}
          >
            <X aria-hidden="true" />
          </IconButton>
        </div>
        <div className="dialog-body">
          {runError ? (
            <div className="error-state" role="alert" data-testid="statement-run-error">
              {runError}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor="statement-run-from">Period from *</label>
            <Input
              id="statement-run-from"
              data-testid="statement-run-from"
              type="date"
              value={runFrom}
              disabled={createRun.isPending}
              onChange={(e) => setRunFrom(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="statement-run-to">Period to *</label>
            <Input
              id="statement-run-to"
              data-testid="statement-run-to"
              type="date"
              value={runTo}
              disabled={createRun.isPending}
              onChange={(e) => setRunTo(e.target.value)}
            />
          </div>
          <div className="field">
            <label>Selection</label>
            <div className="form-actions-inline" role="group" aria-label="Selection kind">
              {(
                [
                  ["ALL", "All customers"],
                  ["GROUP", "Customer group"],
                  ["LIST", "Selected list"],
                ] as Array<[StatementSelectionKind, string]>
              ).map(([kind, label]) => (
                <Button
                  key={kind}
                  variant={selectionKind === kind ? "primary" : "default"}
                  aria-pressed={selectionKind === kind}
                  data-testid={`statement-run-kind-${kind}`}
                  disabled={createRun.isPending}
                  onClick={() => setSelectionKind(kind)}
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>
          {selectionKind === "GROUP" ? (
            <LookupField
              id="statement-run-group"
              label="Customer group"
              value={
                selectedGroup
                  ? `${selectedGroup.code} · ${selectedGroup.name}`
                  : ""
              }
              placeholder="Select a group"
              required
              disabled={createRun.isPending}
              onBrowse={() => setGroupPickerOpen(true)}
              onClear={
                selectedGroup ? () => setSelectedGroup(null) : undefined
              }
              browseLabel="Browse customer groups"
              testId="statement-run-group-display"
            />
          ) : null}
          {selectionKind === "LIST" ? (
            <div className="field">
              <label>Selected customers *</label>
              <div
                className="form-actions-inline"
                data-testid="statement-run-customers"
              >
                {selectedCustomers.map((c) => (
                  <span key={c.id}>
                    {c.code} · {c.name}{" "}
                    <button
                      type="button"
                      className="row-action"
                      aria-label={`Remove ${c.code} from selection`}
                      disabled={createRun.isPending}
                      onClick={() =>
                        setSelectedCustomers((prev) =>
                          prev.filter((x) => x.id !== c.id),
                        )
                      }
                    >
                      ×
                    </button>
                  </span>
                ))}
                <Button
                  size="sm"
                  data-testid="statement-run-add-customer"
                  disabled={createRun.isPending}
                  onClick={() => setCustomerPickerOpen(true)}
                >
                  Add customer
                </Button>
              </div>
              <p className="field-hint">
                Reopen the picker to add more customers.
              </p>
            </div>
          ) : null}
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => setRunOpen(false)}
            disabled={createRun.isPending}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            data-testid="statement-run-submit"
            disabled={createRun.isPending}
            onClick={submitRun}
          >
            {createRun.isPending ? "Queuing…" : "Run statements"}
          </Button>
        </div>
      </Dialog>

      <EntityPicker
        open={filterPickerOpen}
        title="Select customer"
        searchLabel="Search customers"
        searchPlaceholder="Search code or name"
        caption="Customers with code, name and status."
        records={customersQuery.data?.data ?? []}
        getKey={(c) => c.id}
        getSearchText={(c) => `${c.code} ${c.name}`}
        columns={customerColumns}
        loading={customersQuery.isPending}
        error={
          customersQuery.isError
            ? "The customer list could not be loaded."
            : undefined
        }
        addedKeys={filterCustomer ? [filterCustomer.id] : []}
        onSelect={(c) => {
          setFilterCustomer(c);
          setFilterPickerOpen(false);
        }}
        onClose={() => setFilterPickerOpen(false)}
      />

      <EntityPicker
        open={groupPickerOpen}
        title="Select customer group"
        searchLabel="Search customer groups"
        searchPlaceholder="Search code or name"
        caption="Customer groups with code, name and status."
        records={groupsQuery.data?.data ?? []}
        getKey={(g) => g.id}
        getSearchText={(g) => `${g.code} ${g.name}`}
        columns={groupColumns}
        loading={groupsQuery.isPending}
        error={
          groupsQuery.isError
            ? "The customer group list could not be loaded."
            : undefined
        }
        addedKeys={selectedGroup ? [selectedGroup.id] : []}
        onSelect={(g) => {
          setSelectedGroup(g);
          setGroupPickerOpen(false);
        }}
        onClose={() => setGroupPickerOpen(false)}
      />

      <EntityPicker
        open={customerPickerOpen}
        title="Select customer"
        searchLabel="Search customers"
        searchPlaceholder="Search code or name"
        caption="Customers with code, name and status."
        records={customersQuery.data?.data ?? []}
        getKey={(c) => c.id}
        getSearchText={(c) => `${c.code} ${c.name}`}
        columns={customerColumns}
        loading={customersQuery.isPending}
        error={
          customersQuery.isError
            ? "The customer list could not be loaded."
            : undefined
        }
        addedKeys={selectedCustomers.map((c) => c.id)}
        onSelect={(c) => {
          setSelectedCustomers((prev) =>
            prev.some((x) => x.id === c.id) ? prev : [...prev, c],
          );
          setCustomerPickerOpen(false);
        }}
        onClose={() => setCustomerPickerOpen(false)}
      />
    </>
  );
}
