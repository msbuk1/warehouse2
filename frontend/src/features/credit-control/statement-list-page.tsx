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
    header: "CODE",
    render: (c) => <span className="sku">{c.code}</span>,
  },
  { key: "name", header: "CUSTOMER", render: (c) => c.name },
  {
    key: "status",
    header: "STATUS",
    render: (c) => (c.is_active ? "ACTIVE" : "INACTIVE"),
  },
];

const groupColumns: EntityPickerColumn<CustomerGroupOut>[] = [
  {
    key: "code",
    header: "CODE",
    render: (g) => <span className="sku">{g.code}</span>,
  },
  { key: "name", header: "GROUP", render: (g) => g.name },
  {
    key: "status",
    header: "STATUS",
    render: (g) => (g.is_active ? "ACTIVE" : "INACTIVE"),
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
        `STATEMENT RUN QUEUED. ${created.statement_count} STATEMENT(S).`,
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
        apiErrorMessage(error, "THE STATEMENT RUN COULD NOT BE QUEUED."),
      );
    },
  });

  const retry = useMutation({
    mutationFn: (runId: string) => retryFailedStatements(runId),
    onSuccess: () => {
      showToast("FAILED STATEMENTS QUEUED FOR RETRY.");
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
          ? "A JOB FOR THIS RUN IS ALREADY IN PROGRESS."
          : apiErrorMessage(error, "THE RETRY COULD NOT BE QUEUED."),
      );
    },
  });

  const submitRun = () => {
    if (!runFrom || !runTo) {
      setRunError("PERIOD FROM AND PERIOD TO ARE REQUIRED.");
      return;
    }
    if (runFrom > runTo) {
      setRunError("PERIOD FROM MUST BE ON OR BEFORE PERIOD TO.");
      return;
    }
    if (selectionKind === "GROUP" && !selectedGroup) {
      setRunError("SELECT A CUSTOMER GROUP.");
      return;
    }
    if (selectionKind === "LIST" && selectedCustomers.length === 0) {
      setRunError("SELECT AT LEAST ONE CUSTOMER.");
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
      header: "CUSTOMER",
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
      header: "PERIOD",
      render: (row) => `${row.period_from} → ${row.period_to}`,
    },
    {
      key: "version",
      header: "VERSION",
      numeric: true,
      render: (row) => `V${row.version}`,
    },
    {
      key: "closing",
      header: "CLOSING BALANCE",
      numeric: true,
      render: (row) => formatMoneyGBP(row.closing_balance),
    },
    {
      key: "status",
      header: "STATUS",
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
      header: "ACTION",
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/sales/statements/$statementId"
            params={{ statementId: row.id }}
          >
            [ VIEW ]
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
        title="STATEMENTS"
        subtitle="CUSTOMER STATEMENTS · RUNS RENDER PDF STATEMENTS PER CUSTOMER"
        breadcrumbs={[{ label: "SALES" }, { label: "STATEMENTS" }]}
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
              [ NEW STATEMENT RUN ]
            </Button>
          ) : (
            <span className="cell-sub" data-testid="statement-run-read-only">
              READ ONLY · sales:statements:run REQUIRED TO RUN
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
              <span>STATEMENT RUN {bannerRunId} · LOADING …</span>
            ) : runQuery.isError ? (
              <span>
                [!]{" "}
                {apiErrorMessage(
                  runQuery.error,
                  "THE STATEMENT RUN COULD NOT BE LOADED.",
                )}
              </span>
            ) : run ? (
              <span>
                RUN {run.period_from} → {run.period_to} · JOB{" "}
                <StatusPill tone="default">{run.job_status ?? "—"}</StatusPill>{" "}
                TOTAL {run.counts.total} · RENDERED {run.counts.rendered} ·
                FAILED {run.counts.failed} · PENDING {run.counts.pending}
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
                    {retry.isPending ? "[ QUEUING ... ]" : "[ RETRY FAILED ]"}
                  </Button>
                ) : null}
              </span>
            ) : null}
          </PanelBody>
        </div>
      ) : null}

      <Panel aria-labelledby="statements-title">
        <PanelHead
          title="STATEMENTS"
          id="statements-title"
          meta={query.data ? `${query.data.pagination.total} RECORDS` : "LOADING"}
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
              label="CUSTOMER"
              value={
                filterCustomer
                  ? `${filterCustomer.code} · ${filterCustomer.name}`
                  : ""
              }
              placeholder="ALL CUSTOMERS"
              onBrowse={() => setFilterPickerOpen(true)}
              onClear={
                filterCustomer ? () => setFilterCustomer(null) : undefined
              }
              browseLabel="Browse customers"
              testId="statement-filter-customer-display"
            />
          </div>
          <div className="filter-field">
            <label htmlFor="statement-filter-status">STATUS</label>
            <Select
              id="statement-filter-status"
              value={statusInput}
              onChange={(e) => setStatusInput(e.target.value)}
            >
              <option value="all">ALL</option>
              <option value="PENDING">PENDING</option>
              <option value="RENDERED">RENDERED</option>
              <option value="FAILED">FAILED</option>
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="statement-filter-from">PERIOD FROM</label>
            <Input
              id="statement-filter-from"
              type="date"
              value={fromInput}
              onChange={(e) => setFromInput(e.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="statement-filter-to">PERIOD TO</label>
            <Input
              id="statement-filter-to"
              type="date"
              value={toInput}
              onChange={(e) => setToInput(e.target.value)}
            />
          </div>
          <div className="filter-actions">
            <Button type="submit">[ APPLY ]</Button>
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
              [ RESET ]
            </Button>
          </div>
        </form>

        {query.isPending ? (
          <div className="empty-state">
            <strong>LOADING STATEMENTS</strong>
            READING STORED STATEMENTS.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                query.error,
                "THE STATEMENT LIST COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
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
            emptyTitle={filterActive ? "NO MATCHING STATEMENTS" : "NO STATEMENTS"}
            emptyMessage={
              filterActive
                ? "NO MATCHES FOR THE CURRENT FILTERS."
                : "NO STATEMENT RUNS HAVE BEEN MADE YET."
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
              unit="STATEMENTS"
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
            <span className="dialog-eyebrow">STATEMENT RUN</span>
            <h2 id={runTitleId} className="dialog-title">
              NEW STATEMENT RUN
            </h2>
            <p className="dialog-sub">
              ONE STATEMENT PER CUSTOMER FOR THE PERIOD. THE RUN RENDERS IN
              THE BACKGROUND.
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
              [!] {runError}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor="statement-run-from">PERIOD FROM *</label>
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
            <label htmlFor="statement-run-to">PERIOD TO *</label>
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
            <label>SELECTION</label>
            <div className="form-actions-inline" role="group" aria-label="Selection kind">
              {(
                [
                  ["ALL", "ALL CUSTOMERS"],
                  ["GROUP", "CUSTOMER GROUP"],
                  ["LIST", "SELECTED LIST"],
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
                  [ {label} ]
                </Button>
              ))}
            </div>
          </div>
          {selectionKind === "GROUP" ? (
            <LookupField
              id="statement-run-group"
              label="CUSTOMER GROUP"
              value={
                selectedGroup
                  ? `${selectedGroup.code} · ${selectedGroup.name}`
                  : ""
              }
              placeholder="SELECT A GROUP"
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
              <label>SELECTED CUSTOMERS *</label>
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
                      [ X ]
                    </button>
                  </span>
                ))}
                <Button
                  size="sm"
                  data-testid="statement-run-add-customer"
                  disabled={createRun.isPending}
                  onClick={() => setCustomerPickerOpen(true)}
                >
                  [ ADD CUSTOMER ]
                </Button>
              </div>
              <p className="field-hint">
                REOPEN THE PICKER TO ADD MORE CUSTOMERS.
              </p>
            </div>
          ) : null}
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => setRunOpen(false)}
            disabled={createRun.isPending}
          >
            [ CANCEL ]
          </Button>
          <Button
            variant="primary"
            data-testid="statement-run-submit"
            disabled={createRun.isPending}
            onClick={submitRun}
          >
            {createRun.isPending ? "[ QUEUING ... ]" : "[ RUN STATEMENTS ]"}
          </Button>
        </div>
      </Dialog>

      <EntityPicker
        open={filterPickerOpen}
        title="SELECT CUSTOMER"
        searchLabel="Search customers"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Customers with code, name and status."
        records={customersQuery.data?.data ?? []}
        getKey={(c) => c.id}
        getSearchText={(c) => `${c.code} ${c.name}`}
        columns={customerColumns}
        loading={customersQuery.isPending}
        error={
          customersQuery.isError
            ? "THE CUSTOMER LIST COULD NOT BE LOADED."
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
        title="SELECT CUSTOMER GROUP"
        searchLabel="Search customer groups"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Customer groups with code, name and status."
        records={groupsQuery.data?.data ?? []}
        getKey={(g) => g.id}
        getSearchText={(g) => `${g.code} ${g.name}`}
        columns={groupColumns}
        loading={groupsQuery.isPending}
        error={
          groupsQuery.isError
            ? "THE CUSTOMER GROUP LIST COULD NOT BE LOADED."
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
        title="SELECT CUSTOMER"
        searchLabel="Search customers"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Customers with code, name and status."
        records={customersQuery.data?.data ?? []}
        getKey={(c) => c.id}
        getSearchText={(c) => `${c.code} ${c.name}`}
        columns={customerColumns}
        loading={customersQuery.isPending}
        error={
          customersQuery.isError
            ? "THE CUSTOMER LIST COULD NOT BE LOADED."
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
