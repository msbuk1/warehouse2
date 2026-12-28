import { useId, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { X } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog } from "@/components/ui/dialog";
import {
  EntityPicker,
  type EntityPickerColumn,
} from "@/components/ui/entity-picker";
import { IconButton } from "@/components/ui/icon-button";
import { LookupField } from "@/components/ui/lookup-field";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { ReasonDialog } from "@/features/ledger/reason-dialog";
import { formatMoneyGBP } from "@/features/ledger/format";
import type { CustomerOut } from "@/features/partners/api";
import { customersQueryOptions } from "@/features/partners/queries";
import {
  cancelReminder,
  downloadReminderPdf,
  releaseReminder,
  runRemindersNow,
  type ReminderDetailOut,
  type ReminderInvoiceOut,
  type ReminderOut,
} from "./api";
import { reminderStatusTone } from "./constants";
import { apiErrorMessage, isConflict, isUnauthenticated } from "./errors";
import { reminderQueryOptions, remindersQueryOptions } from "./queries";
import { plainCase, sentenceCase } from "@/lib/wording";

export interface SuggestionsPageProps {
  canSuggest: boolean;
  canRelease: boolean;
}

const PAGE_SIZE = 20;

const customerColumns: EntityPickerColumn<CustomerOut>[] = [
  {
    key: "code",
    header: "Code",
    render: (c) => <span className="sku">{c.code}</span>,
  },
  { key: "name", header: "Customer", render: (c) => c.name },
];

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/**
 * Reminder suggestions worklist (feature 25): run-now, status/customer
 * filters, a detail dialog showing covered invoices plus excluded and
 * dropped rows with reasons, and release/cancel/letter-download actions.
 * Row actions stay within the two-inline maximum: DETAIL plus one
 * contextual action (RELEASE, CANCEL or DOWNLOAD).
 */
export function SuggestionsPage({ canSuggest, canRelease }: SuggestionsPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const detailTitleId = useId();

  const [statusInput, setStatusInput] = useState("SUGGESTED");
  const [filterCustomer, setFilterCustomer] = useState<CustomerOut | null>(null);
  const [applied, setApplied] = useState<{ customerId?: string; status?: string }>({
    status: "SUGGESTED",
  });
  const [page, setPage] = useState(1);
  const [filterPickerOpen, setFilterPickerOpen] = useState(false);
  const [runMessage, setRunMessage] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState("");

  const customersQuery = useQuery(customersQueryOptions({ pageSize: 100 }));
  const customerById = new Map(
    (customersQuery.data?.data ?? []).map((c) => [c.id, c]),
  );
  const customerLabel = (id: string) => {
    const c = customerById.get(id);
    return c ? `${c.code} · ${c.name}` : id;
  };

  const query = useQuery(
    remindersQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      customerId: applied.customerId,
      status: applied.status,
    }),
  );
  const rows = query.data?.data ?? [];

  // Summary rows carry no coverage totals, so fetch each visible row's
  // detail to show invoices covered and the overdue total in the list.
  const detailQueries = useQueries({
    queries: rows.map((row) => reminderQueryOptions(row.id)),
  });
  const detailById = new Map<string, ReminderDetailOut>();
  rows.forEach((row, index) => {
    const detail = detailQueries[index]?.data;
    if (detail) detailById.set(row.id, detail);
  });

  const selectedQuery = useQuery({
    ...reminderQueryOptions(selectedId),
    enabled: Boolean(selectedId),
  });
  const selected: ReminderDetailOut | undefined = selectedQuery.data;

  const invalidateReminders = () => {
    void queryClient.invalidateQueries({
      queryKey: ["credit-control", "reminders"],
    });
    void queryClient.invalidateQueries({
      queryKey: ["credit-control", "reminder"],
    });
  };

  const runNow = useMutation({
    mutationFn: runRemindersNow,
    onSuccess: () => {
      setRunMessage(null);
      showToast("Suggestion run queued.");
      invalidateReminders();
    },
    onError: (error) => {
      setRunMessage(
        isConflict(error)
          ? "A suggestion run is already queued."
          : apiErrorMessage(error, "The suggestion run could not be queued."),
      );
    },
  });

  const [releaseTarget, setReleaseTarget] = useState<ReminderOut | ReminderDetailOut | null>(null);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const release = useMutation({
    mutationFn: (id: string) => releaseReminder(id),
    onSuccess: () => {
      showToast("Reminder released and issued.");
      setReleaseTarget(null);
      setReleaseError(null);
      invalidateReminders();
    },
    onError: (error) => {
      // 422 (no covered invoice remains) and 409 (not SUGGESTED) are
      // shown plainly in the confirm dialog.
      setReleaseError(
        apiErrorMessage(error, "The reminder could not be released."),
      );
    },
  });

  const [cancelTarget, setCancelTarget] = useState<ReminderOut | ReminderDetailOut | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const cancel = useMutation({
    mutationFn: (input: { id: string; reason: string }) =>
      cancelReminder(input.id, input.reason),
    onSuccess: () => {
      showToast("Reminder cancelled.");
      setCancelTarget(null);
      setCancelError(null);
      invalidateReminders();
    },
    onError: (error) => {
      setCancelError(
        apiErrorMessage(error, "The reminder could not be cancelled."),
      );
    },
  });

  const [downloadingId, setDownloadingId] = useState("");
  const handleDownload = async (id: string) => {
    if (downloadingId) return;
    setDownloadingId(id);
    try {
      const { blob, filename } = await downloadReminderPdf(id);
      triggerDownload(blob, filename);
      showToast("Reminder letter downloaded.");
    } catch (error) {
      showToast(
        apiErrorMessage(error, "The reminder letter could not be downloaded."),
      );
    } finally {
      setDownloadingId("");
    }
  };

  const covered = (selected?.invoices ?? []).filter(
    (r) => r.coverage_status === "ACTIVE",
  );
  const notCovered = (selected?.invoices ?? []).filter(
    (r) => r.coverage_status !== "ACTIVE",
  );

  const invoiceColumns: DataTableColumn<ReminderInvoiceOut>[] = [
    {
      key: "number",
      header: "Invoice",
      render: (row) => row.sales_invoice_number ?? row.sales_invoice_id,
    },
    { key: "due", header: "Due", render: (row) => row.due_date ?? "—" },
    {
      key: "open",
      header: "Open amount",
      numeric: true,
      render: (row) => formatMoneyGBP(row.open_amount_snapshot),
    },
  ];
  const excludedColumns: DataTableColumn<ReminderInvoiceOut>[] = [
    ...invoiceColumns,
    {
      key: "reason",
      header: "Reason",
      render: (row) =>
        row.exclusion_reason
          ? `${sentenceCase(row.coverage_status)} · ${plainCase(row.exclusion_reason.replaceAll("_", " "), false)}`
          : sentenceCase(row.coverage_status),
    },
  ];

  const columns: DataTableColumn<ReminderOut>[] = [
    {
      key: "customer",
      header: "Customer",
      render: (row) => customerLabel(row.customer_id),
    },
    {
      key: "step",
      header: "Step",
      numeric: true,
      render: (row) => `${row.step_days_overdue} days`,
    },
    {
      key: "covered",
      header: "Invoices covered",
      numeric: true,
      render: (row) => {
        const detail = detailById.get(row.id);
        if (!detail) return "…";
        return String(
          detail.invoices.filter((r) => r.coverage_status === "ACTIVE").length,
        );
      },
    },
    {
      key: "overdue",
      header: "Overdue total",
      numeric: true,
      render: (row) => {
        const detail = detailById.get(row.id);
        return detail ? formatMoneyGBP(detail.overdue_amount) : "…";
      },
    },
    {
      key: "generated",
      header: "Generated",
      render: (row) => row.generation_date,
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusPill tone={reminderStatusTone(row.status)}>{row.status}</StatusPill>
      ),
    },
    {
      key: "actions",
      header: "Action",
      render: (row) => (
        <span className="row-actions">
          <button
            type="button"
            className="row-action"
            data-testid={`reminder-detail-${row.id}`}
            onClick={() => setSelectedId(row.id)}
          >
            Detail
          </button>
          {row.status === "SUGGESTED" && canRelease ? (
            <button
              type="button"
              className="row-action"
              data-testid={`reminder-release-${row.id}`}
              onClick={() => {
                setReleaseError(null);
                setReleaseTarget(row);
              }}
            >
              Release
            </button>
          ) : row.status === "SUGGESTED" && canSuggest ? (
            <button
              type="button"
              className="row-action"
              data-testid={`reminder-cancel-${row.id}`}
              onClick={() => {
                setCancelError(null);
                setCancelTarget(row);
              }}
            >
              Cancel
            </button>
          ) : row.status === "ISSUED" ? (
            <button
              type="button"
              className="row-action"
              data-testid={`reminder-download-${row.id}`}
              disabled={downloadingId === row.id}
              onClick={() => void handleDownload(row.id)}
            >
              Download
            </button>
          ) : null}
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="Credit control"
        subtitle="Reminder suggestions · Nothing is sent until a suggestion is released"
        breadcrumbs={[{ label: "Sales" }, { label: "Credit control" }]}
        actions={
          canSuggest ? (
            <Button
              variant="primary"
              data-testid="reminders-run-now"
              disabled={runNow.isPending}
              onClick={() => runNow.mutate()}
            >
              {runNow.isPending ? "Queuing…" : "Run suggestions now"}
            </Button>
          ) : (
            <span className="cell-sub" data-testid="reminders-run-read-only">
              Read only · sales:reminder:suggest required to run
            </span>
          )
        }
      />

      <div className="form-actions-inline" style={{ marginBottom: 10 }}>
        <Link className="btn" to="/sales/credit-control/policies">
          Policies and templates
        </Link>
      </div>

      {runMessage ? (
        <div
          className="error-state"
          role="alert"
          data-testid="reminders-run-message"
        >
          {runMessage}
        </div>
      ) : null}

      <Panel aria-labelledby="reminders-title">
        <PanelHead
          title="Reminder suggestions"
          id="reminders-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Reminder filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              customerId: filterCustomer?.id,
              status: statusInput === "all" ? undefined : statusInput,
            });
          }}
        >
          <div className="filter-field">
            <label htmlFor="reminder-filter-status">Status</label>
            <Select
              id="reminder-filter-status"
              value={statusInput}
              onChange={(e) => setStatusInput(e.target.value)}
            >
              <option value="SUGGESTED">Suggested</option>
              <option value="ISSUED">Issued</option>
              <option value="CANCELLED">Cancelled</option>
              <option value="all">All</option>
            </Select>
          </div>
          <div className="filter-field">
            <LookupField
              id="reminder-filter-customer"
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
              testId="reminder-filter-customer-display"
            />
          </div>
          <div className="filter-actions">
            <Button type="submit">Apply</Button>
            <Button
              onClick={() => {
                setStatusInput("SUGGESTED");
                setFilterCustomer(null);
                setApplied({ status: "SUGGESTED" });
                setPage(1);
              }}
            >
              Reset
            </Button>
          </div>
        </form>

        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading suggestions</strong>
            Reading reminder suggestions.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                "The reminder list could not be loaded.",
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
            rows={rows}
            getRowKey={(row) => row.id}
            caption="Reminder suggestions with customer, step days, invoices covered, overdue total, generation date and status."
            emptyTitle="No suggestions"
            emptyMessage="No reminders match the current filters. Run suggestions to create some."
          />
        )}
        {query.data ? (
          <PanelFoot>
            <Pagination
              page={query.data.pagination.page}
              pageSize={query.data.pagination.page_size}
              total={query.data.pagination.total}
              onPageChange={setPage}
              unit="reminders"
            />
          </PanelFoot>
        ) : null}
      </Panel>

      <Dialog
        open={Boolean(selectedId)}
        onClose={() => setSelectedId("")}
        aria-labelledby={detailTitleId}
        className="confirm-dialog"
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">Reminder</span>
            <h2 id={detailTitleId} className="dialog-title">
              Reminder detail
            </h2>
            {selected ? (
              <p className="dialog-sub">
                {customerLabel(selected.customer_id)} · Step{" "}
                {selected.step_days_overdue} days · Generated{" "}
                {selected.generation_date} · Overdue{" "}
                {formatMoneyGBP(selected.overdue_amount)}
              </p>
            ) : null}
          </div>
          <IconButton
            label="Close reminder detail"
            size="sm"
            onClick={() => setSelectedId("")}
          >
            <X aria-hidden="true" />
          </IconButton>
        </div>
        <div className="dialog-body">
          {selectedQuery.isPending ? (
            <div className="empty-state">
              <strong>Loading reminder</strong>
            </div>
          ) : selectedQuery.isError ? (
            <div className="error-state" role="alert">
              {apiErrorMessage(
                selectedQuery.error,
                "The reminder could not be loaded.",
              )}
            </div>
          ) : selected ? (
            <>
              <p>
                <StatusPill tone={reminderStatusTone(selected.status)}>
                  {selected.status}
                </StatusPill>{" "}
                {selected.template_code
                  ? `Template ${selected.template_code}`
                  : ""}
                {selected.cancel_reason
                  ? ` · Cancelled: ${selected.cancel_reason}`
                  : ""}
              </p>
              <h3>Covered invoices</h3>
              <DataTable
                columns={invoiceColumns}
                rows={covered}
                getRowKey={(row) => row.id}
                caption="Invoices covered by this reminder."
                emptyTitle="None covered"
                emptyMessage="No invoice is currently covered."
              />
              <h3>Excluded and dropped</h3>
              <DataTable
                columns={excludedColumns}
                rows={notCovered}
                getRowKey={(row) => row.id}
                caption="Invoices excluded from this reminder, or dropped at release revalidation, with reasons."
                emptyTitle="None excluded"
                emptyMessage="No invoices were excluded or dropped."
              />
            </>
          ) : null}
        </div>
        {selected ? (
          <div className="dialog-foot">
            <Button onClick={() => setSelectedId("")}>Close</Button>
            {selected.status === "SUGGESTED" && canRelease ? (
              <Button
                variant="primary"
                data-testid="reminder-dialog-release"
                onClick={() => {
                  setReleaseError(null);
                  setReleaseTarget(selected);
                }}
              >
                Release
              </Button>
            ) : null}
            {selected.status === "SUGGESTED" && canSuggest ? (
              <Button
                data-testid="reminder-dialog-cancel"
                onClick={() => {
                  setCancelError(null);
                  setCancelTarget(selected);
                }}
              >
                Cancel
              </Button>
            ) : null}
            {selected.status === "ISSUED" ? (
              <Button
                variant="primary"
                data-testid="reminder-dialog-download"
                disabled={downloadingId === selected.id}
                onClick={() => void handleDownload(selected.id)}
              >
                {downloadingId === selected.id
                  ? "Downloading…"
                  : "Download letter"}
              </Button>
            ) : null}
          </div>
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={releaseTarget !== null}
        title="Release reminder"
        description={
          releaseTarget
            ? `${customerLabel(releaseTarget.customer_id)}. Releasing revalidates every covered invoice, renders the letter and issues it.`
            : ""
        }
        confirmLabel="Release"
        busyLabel="Releasing…"
        busy={release.isPending}
        error={releaseError}
        onConfirm={() => {
          if (releaseTarget) release.mutate(releaseTarget.id);
        }}
        onClose={() => {
          if (!release.isPending) {
            setReleaseTarget(null);
            setReleaseError(null);
          }
        }}
      />

      <ReasonDialog
        open={cancelTarget !== null}
        title="Cancel reminder"
        subject={
          cancelTarget ? customerLabel(cancelTarget.customer_id) : undefined
        }
        note="A reason is required and is recorded on the suggestion."
        confirmLabel="Cancel reminder"
        busyLabel="Cancelling…"
        busy={cancel.isPending}
        error={cancelError}
        onConfirm={(reason) => {
          if (cancelTarget)
            cancel.mutate({ id: cancelTarget.id, reason });
        }}
        onClose={() => {
          if (!cancel.isPending) {
            setCancelTarget(null);
            setCancelError(null);
          }
        }}
      />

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
    </>
  );
}
