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
import { t, tn } from "@/lib/labels";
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
    header: t("common.code", "Code"),
    render: (c) => <span className="sku">{c.code}</span>,
  },
  { key: "name", header: t("common.customer", "Customer"), render: (c) => c.name },
  {
    key: "status",
    header: t("common.status", "Status"),
    render: (c) => (c.is_active ? t("common.active", "Active") : t("common.inactive", "Inactive")),
  },
];

const groupColumns: EntityPickerColumn<CustomerGroupOut>[] = [
  {
    key: "code",
    header: t("common.code", "Code"),
    render: (g) => <span className="sku">{g.code}</span>,
  },
  { key: "name", header: t("credit-control.group", "Group"), render: (g) => g.name },
  {
    key: "status",
    header: t("common.status", "Status"),
    render: (g) => (g.is_active ? t("common.active", "Active") : t("common.inactive", "Inactive")),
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
        tn("credit-control.statement-run-queued-count-statements", created.statement_count, { one: "Statement run queued. {count} statement.", other: "Statement run queued. {count} statements." }),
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
        apiErrorMessage(error, t(
          "credit-control.the-statement-run-could-not-be-queued",
          "The statement run could not be queued.",
        )),
      );
    },
  });

  const retry = useMutation({
    mutationFn: (runId: string) => retryFailedStatements(runId),
    onSuccess: () => {
      showToast(t("credit-control.failed-statements-queued-for-retry", "Failed statements queued for retry."));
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
          ? t("credit-control.a-job-for-this-run-is-already", "A job for this run is already in progress.")
          : apiErrorMessage(error, t("credit-control.the-retry-could-not-be-queued", "The retry could not be queued.")),
      );
    },
  });

  const submitRun = () => {
    if (!runFrom || !runTo) {
      setRunError(t(
        "credit-control.period-from-and-period-to-are-required",
        "Period from and period to are required.",
      ));
      return;
    }
    if (runFrom > runTo) {
      setRunError(t(
        "credit-control.period-from-must-be-on-or-before",
        "Period from must be on or before period to.",
      ));
      return;
    }
    if (selectionKind === "GROUP" && !selectedGroup) {
      setRunError(t("credit-control.select-a-customer-group", "Select a customer group."));
      return;
    }
    if (selectionKind === "LIST" && selectedCustomers.length === 0) {
      setRunError(t("credit-control.select-at-least-one-customer", "Select at least one customer."));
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
      header: t("common.customer", "Customer"),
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
      header: t("common.period", "Period"),
      render: (row) => `${row.period_from} → ${row.period_to}`,
    },
    {
      key: "version",
      header: t("common.version", "Version"),
      numeric: true,
      render: (row) => `V${row.version}`,
    },
    {
      key: "closing",
      header: t("credit-control.closing-balance", "Closing balance"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.closing_balance),
    },
    {
      key: "status",
      header: t("common.status", "Status"),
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
      header: t("common.action", "Action"),
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/sales/statements/$statementId"
            params={{ statementId: row.id }}
          >
            {t("common.view", "View")}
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
        title={t("credit-control.statements", "Statements")}
        subtitle={t(
          "credit-control.customer-statements-runs-render-pdf-statements-per",
          "Customer statements · Runs render PDF statements per customer",
        )}
        breadcrumbs={[{ label: t("common.sales", "Sales") }, { label: t("credit-control.statements", "Statements") }]}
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
              {t("credit-control.new-statement-run", "New statement run")}
            </Button>
          ) : (
            <span className="cell-sub" data-testid="statement-run-read-only">
              {t(
                "credit-control.read-only-sales-statements-run-required-to",
                "Read only · sales:statements:run required to run",
              )}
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
              <span>{t(
                "credit-control.statement-run-value-loading",
                "Statement run {value} · Loading …",
                { value: bannerRunId },
              )}</span>
            ) : runQuery.isError ? (
              <span>
                {apiErrorMessage(
                  runQuery.error,
                  t(
                    "credit-control.the-statement-run-could-not-be-loaded",
                    "The statement run could not be loaded.",
                  ),
                )}
              </span>
            ) : run ? (
              <span>
                {t(
                  "credit-control.run-period-from-period-to-job",
                  "Run {periodFrom} → {periodTo} · Job",
                  { periodFrom: run.period_from, periodTo: run.period_to },
                )}{" "}
                <StatusPill tone="default">{run.job_status ?? "—"}</StatusPill>{" "}
                {t(
                  "credit-control.total-total-rendered-rendered-failed-failed-pending",
                  "Total {total} · Rendered {rendered} · Failed {failed} · Pending {pending}",
                  { total: run.counts.total, rendered: run.counts.rendered, failed: run.counts.failed, pending: run.counts.pending },
                )}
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
                    {retry.isPending ? t("credit-control.action-queuing", "Queuing…") : t("credit-control.retry-failed", "Retry failed")}
                  </Button>
                ) : null}
              </span>
            ) : null}
          </PanelBody>
        </div>
      ) : null}

      <Panel aria-labelledby="statements-title">
        <PanelHead
          title={t("credit-control.statements", "Statements")}
          id="statements-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("credit-control.statement-filters", "Statement filters")}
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
              label={t("common.customer", "Customer")}
              value={
                filterCustomer
                  ? `${filterCustomer.code} · ${filterCustomer.name}`
                  : ""
              }
              placeholder={t("common.all-customers", "All customers")}
              onBrowse={() => setFilterPickerOpen(true)}
              onClear={
                filterCustomer ? () => setFilterCustomer(null) : undefined
              }
              browseLabel={t("common.browse-customers", "Browse customers")}
              testId="statement-filter-customer-display"
            />
          </div>
          <div className="filter-field">
            <label htmlFor="statement-filter-status">{t("common.status", "Status")}</label>
            <Select
              id="statement-filter-status"
              value={statusInput}
              onChange={(e) => setStatusInput(e.target.value)}
            >
              <option value="all">{t("common.all", "All")}</option>
              <option value="PENDING">{t("credit-control.pending", "Pending")}</option>
              <option value="RENDERED">{t("credit-control.rendered", "Rendered")}</option>
              <option value="FAILED">{t("credit-control.failed", "Failed")}</option>
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="statement-filter-from">{t("credit-control.period-from", "Period from")}</label>
            <Input
              id="statement-filter-from"
              type="date"
              value={fromInput}
              onChange={(e) => setFromInput(e.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="statement-filter-to">{t("credit-control.period-to", "Period to")}</label>
            <Input
              id="statement-filter-to"
              type="date"
              value={toInput}
              onChange={(e) => setToInput(e.target.value)}
            />
          </div>
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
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
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>

        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("credit-control.loading-statements", "Loading statements")}</strong>
            {t("credit-control.reading-stored-statements", "Reading stored statements.")}
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t(
                  "credit-control.the-statement-list-could-not-be-loaded",
                  "The statement list could not be loaded.",
                ),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
            </div>
          </PanelBody>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data?.data ?? []}
            getRowKey={(row) => row.id}
            caption={t(
              "credit-control.customer-statements-with-customer-period-version-closing",
              "Customer statements with customer, period, version, closing balance and status.",
            )}
            emptyTitle={filterActive ? t("credit-control.no-matching-statements", "No matching statements") : t("credit-control.no-statements", "No statements")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t(
                  "credit-control.no-statement-runs-have-been-made-yet",
                  "No statement runs have been made yet.",
                )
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
              unit={t("credit-control.statements-2", "statements")}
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
            <span className="dialog-eyebrow">{t("credit-control.statement-run", "Statement run")}</span>
            <h2 id={runTitleId} className="dialog-title">
              {t("credit-control.new-statement-run", "New statement run")}
            </h2>
            <p className="dialog-sub">
              {t(
                "credit-control.one-statement-per-customer-for-the-period",
                "One statement per customer for the period. The run renders in the background.",
              )}
            </p>
          </div>
          <IconButton
            label={t("credit-control.close-statement-run-dialog", "Close statement run dialog")}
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
            <label htmlFor="statement-run-from">{t("credit-control.period-from-2", "Period from *")}</label>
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
            <label htmlFor="statement-run-to">{t("credit-control.period-to-2", "Period to *")}</label>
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
            <label>{t("credit-control.selection", "Selection")}</label>
            <div className="form-actions-inline" role="group" aria-label={t("credit-control.selection-kind", "Selection kind")}>
              {(
                [
                  ["ALL", t("common.all-customers", "All customers")],
                  ["GROUP", t("common.customer-group", "Customer group")],
                  ["LIST", t("credit-control.selected-list", "Selected list")],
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
              label={t("common.customer-group", "Customer group")}
              value={
                selectedGroup
                  ? `${selectedGroup.code} · ${selectedGroup.name}`
                  : ""
              }
              placeholder={t("credit-control.select-a-group", "Select a group")}
              required
              disabled={createRun.isPending}
              onBrowse={() => setGroupPickerOpen(true)}
              onClear={
                selectedGroup ? () => setSelectedGroup(null) : undefined
              }
              browseLabel={t("common.browse-customer-groups", "Browse customer groups")}
              testId="statement-run-group-display"
            />
          ) : null}
          {selectionKind === "LIST" ? (
            <div className="field">
              <label>{t("credit-control.selected-customers", "Selected customers *")}</label>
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
                      aria-label={t("credit-control.remove-c-from-selection", "Remove {c} from selection", { c: c.code })}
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
                  {t("credit-control.add-customer", "Add customer")}
                </Button>
              </div>
              <p className="field-hint">
                {t(
                  "credit-control.reopen-the-picker-to-add-more-customers",
                  "Reopen the picker to add more customers.",
                )}
              </p>
            </div>
          ) : null}
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => setRunOpen(false)}
            disabled={createRun.isPending}
          >
            {t("common.action-cancel", "Cancel")}
          </Button>
          <Button
            variant="primary"
            data-testid="statement-run-submit"
            disabled={createRun.isPending}
            onClick={submitRun}
          >
            {createRun.isPending ? t("credit-control.action-queuing", "Queuing…") : t("credit-control.run-statements", "Run statements")}
          </Button>
        </div>
      </Dialog>

      <EntityPicker
        open={filterPickerOpen}
        title={t("common.select-customer", "Select customer")}
        searchLabel={t("common.search-customers", "Search customers")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t("credit-control.customers-with-code-name-and-status", "Customers with code, name and status.")}
        records={customersQuery.data?.data ?? []}
        getKey={(c) => c.id}
        getSearchText={(c) => `${c.code} ${c.name}`}
        columns={customerColumns}
        loading={customersQuery.isPending}
        error={
          customersQuery.isError
            ? t("common.the-customer-list-could-not-be-loaded", "The customer list could not be loaded.")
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
        title={t("common.select-customer-group", "Select customer group")}
        searchLabel={t("credit-control.search-customer-groups", "Search customer groups")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t(
          "credit-control.customer-groups-with-code-name-and-status",
          "Customer groups with code, name and status.",
        )}
        records={groupsQuery.data?.data ?? []}
        getKey={(g) => g.id}
        getSearchText={(g) => `${g.code} ${g.name}`}
        columns={groupColumns}
        loading={groupsQuery.isPending}
        error={
          groupsQuery.isError
            ? t(
              "credit-control.the-customer-group-list-could-not-be",
              "The customer group list could not be loaded.",
            )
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
        title={t("common.select-customer", "Select customer")}
        searchLabel={t("common.search-customers", "Search customers")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t("credit-control.customers-with-code-name-and-status", "Customers with code, name and status.")}
        records={customersQuery.data?.data ?? []}
        getKey={(c) => c.id}
        getSearchText={(c) => `${c.code} ${c.name}`}
        columns={customerColumns}
        loading={customersQuery.isPending}
        error={
          customersQuery.isError
            ? t("common.the-customer-list-could-not-be-loaded", "The customer list could not be loaded.")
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
