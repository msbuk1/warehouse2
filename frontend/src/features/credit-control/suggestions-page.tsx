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

export interface SuggestionsPageProps {
  canSuggest: boolean;
  canRelease: boolean;
}

const PAGE_SIZE = 20;

const customerColumns: EntityPickerColumn<CustomerOut>[] = [
  {
    key: "code",
    header: "CODE",
    render: (c) => <span className="sku">{c.code}</span>,
  },
  { key: "name", header: "CUSTOMER", render: (c) => c.name },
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
      showToast("SUGGESTION RUN QUEUED.");
      invalidateReminders();
    },
    onError: (error) => {
      setRunMessage(
        isConflict(error)
          ? "A SUGGESTION RUN IS ALREADY QUEUED."
          : apiErrorMessage(error, "THE SUGGESTION RUN COULD NOT BE QUEUED."),
      );
    },
  });

  const [releaseTarget, setReleaseTarget] = useState<ReminderOut | ReminderDetailOut | null>(null);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const release = useMutation({
    mutationFn: (id: string) => releaseReminder(id),
    onSuccess: () => {
      showToast("REMINDER RELEASED AND ISSUED.");
      setReleaseTarget(null);
      setReleaseError(null);
      invalidateReminders();
    },
    onError: (error) => {
      // 422 (no covered invoice remains) and 409 (not SUGGESTED) are
      // shown plainly in the confirm dialog.
      setReleaseError(
        apiErrorMessage(error, "THE REMINDER COULD NOT BE RELEASED."),
      );
    },
  });

  const [cancelTarget, setCancelTarget] = useState<ReminderOut | ReminderDetailOut | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const cancel = useMutation({
    mutationFn: (input: { id: string; reason: string }) =>
      cancelReminder(input.id, input.reason),
    onSuccess: () => {
      showToast("REMINDER CANCELLED.");
      setCancelTarget(null);
      setCancelError(null);
      invalidateReminders();
    },
    onError: (error) => {
      setCancelError(
        apiErrorMessage(error, "THE REMINDER COULD NOT BE CANCELLED."),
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
      showToast("REMINDER LETTER DOWNLOADED.");
    } catch (error) {
      showToast(
        apiErrorMessage(error, "THE REMINDER LETTER COULD NOT BE DOWNLOADED."),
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
      header: "INVOICE",
      render: (row) => row.sales_invoice_number ?? row.sales_invoice_id,
    },
    { key: "due", header: "DUE", render: (row) => row.due_date ?? "—" },
    {
      key: "open",
      header: "OPEN AMOUNT",
      numeric: true,
      render: (row) => formatMoneyGBP(row.open_amount_snapshot),
    },
  ];
  const excludedColumns: DataTableColumn<ReminderInvoiceOut>[] = [
    ...invoiceColumns,
    {
      key: "reason",
      header: "COVERAGE / REASON",
      render: (row) =>
        row.exclusion_reason
          ? `${row.coverage_status} · ${row.exclusion_reason}`
          : row.coverage_status,
    },
  ];

  const columns: DataTableColumn<ReminderOut>[] = [
    {
      key: "customer",
      header: "CUSTOMER",
      render: (row) => customerLabel(row.customer_id),
    },
    {
      key: "step",
      header: "STEP",
      numeric: true,
      render: (row) => `${row.step_days_overdue}D`,
    },
    {
      key: "covered",
      header: "INVOICES COVERED",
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
      header: "OVERDUE TOTAL",
      numeric: true,
      render: (row) => {
        const detail = detailById.get(row.id);
        return detail ? formatMoneyGBP(detail.overdue_amount) : "…";
      },
    },
    {
      key: "generated",
      header: "GENERATED",
      render: (row) => row.generation_date,
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={reminderStatusTone(row.status)}>{row.status}</StatusPill>
      ),
    },
    {
      key: "actions",
      header: "ACTION",
      render: (row) => (
        <span className="row-actions">
          <button
            type="button"
            className="row-action"
            data-testid={`reminder-detail-${row.id}`}
            onClick={() => setSelectedId(row.id)}
          >
            [ DETAIL ]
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
              [ RELEASE ]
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
              [ CANCEL ]
            </button>
          ) : row.status === "ISSUED" ? (
            <button
              type="button"
              className="row-action"
              data-testid={`reminder-download-${row.id}`}
              disabled={downloadingId === row.id}
              onClick={() => void handleDownload(row.id)}
            >
              [ DOWNLOAD ]
            </button>
          ) : null}
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="CREDIT CONTROL"
        subtitle="REMINDER SUGGESTIONS · NOTHING IS SENT UNTIL A SUGGESTION IS RELEASED"
        breadcrumbs={[{ label: "SALES" }, { label: "CREDIT CONTROL" }]}
        actions={
          canSuggest ? (
            <Button
              variant="primary"
              data-testid="reminders-run-now"
              disabled={runNow.isPending}
              onClick={() => runNow.mutate()}
            >
              {runNow.isPending ? "[ QUEUING ... ]" : "[ RUN SUGGESTIONS NOW ]"}
            </Button>
          ) : (
            <span className="cell-sub" data-testid="reminders-run-read-only">
              READ ONLY · sales:reminder:suggest REQUIRED TO RUN
            </span>
          )
        }
      />

      <div className="form-actions-inline" style={{ marginBottom: 10 }}>
        <Link className="btn" to="/sales/credit-control/policies">
          [ POLICIES AND TEMPLATES ]
        </Link>
      </div>

      {runMessage ? (
        <div
          className="error-state"
          role="alert"
          data-testid="reminders-run-message"
        >
          [!] {runMessage}
        </div>
      ) : null}

      <Panel aria-labelledby="reminders-title">
        <PanelHead
          title="REMINDER SUGGESTIONS"
          id="reminders-title"
          meta={query.data ? `${query.data.pagination.total} RECORDS` : "LOADING"}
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
            <label htmlFor="reminder-filter-status">STATUS</label>
            <Select
              id="reminder-filter-status"
              value={statusInput}
              onChange={(e) => setStatusInput(e.target.value)}
            >
              <option value="SUGGESTED">SUGGESTED</option>
              <option value="ISSUED">ISSUED</option>
              <option value="CANCELLED">CANCELLED</option>
              <option value="all">ALL</option>
            </Select>
          </div>
          <div className="filter-field">
            <LookupField
              id="reminder-filter-customer"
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
              testId="reminder-filter-customer-display"
            />
          </div>
          <div className="filter-actions">
            <Button type="submit">[ APPLY ]</Button>
            <Button
              onClick={() => {
                setStatusInput("SUGGESTED");
                setFilterCustomer(null);
                setApplied({ status: "SUGGESTED" });
                setPage(1);
              }}
            >
              [ RESET ]
            </Button>
          </div>
        </form>

        {query.isPending ? (
          <div className="empty-state">
            <strong>LOADING SUGGESTIONS</strong>
            READING REMINDER SUGGESTIONS.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                query.error,
                "THE REMINDER LIST COULD NOT BE LOADED.",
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
            rows={rows}
            getRowKey={(row) => row.id}
            caption="Reminder suggestions with customer, step days, invoices covered, overdue total, generation date and status."
            emptyTitle="NO SUGGESTIONS"
            emptyMessage="NO REMINDERS MATCH THE CURRENT FILTERS. RUN SUGGESTIONS TO CREATE SOME."
          />
        )}
        {query.data ? (
          <PanelFoot>
            <Pagination
              page={query.data.pagination.page}
              pageSize={query.data.pagination.page_size}
              total={query.data.pagination.total}
              onPageChange={setPage}
              unit="REMINDERS"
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
            <span className="dialog-eyebrow">REMINDER</span>
            <h2 id={detailTitleId} className="dialog-title">
              REMINDER DETAIL
            </h2>
            {selected ? (
              <p className="dialog-sub">
                {customerLabel(selected.customer_id)} · STEP{" "}
                {selected.step_days_overdue}D · GENERATED{" "}
                {selected.generation_date} · OVERDUE{" "}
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
              <strong>LOADING REMINDER</strong>
            </div>
          ) : selectedQuery.isError ? (
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                selectedQuery.error,
                "THE REMINDER COULD NOT BE LOADED.",
              )}
            </div>
          ) : selected ? (
            <>
              <p>
                <StatusPill tone={reminderStatusTone(selected.status)}>
                  {selected.status}
                </StatusPill>{" "}
                {selected.template_code
                  ? `TEMPLATE ${selected.template_code}`
                  : ""}
                {selected.cancel_reason
                  ? ` · CANCELLED: ${selected.cancel_reason}`
                  : ""}
              </p>
              <h3>COVERED INVOICES</h3>
              <DataTable
                columns={invoiceColumns}
                rows={covered}
                getRowKey={(row) => row.id}
                caption="Invoices covered by this reminder."
                emptyTitle="NONE COVERED"
                emptyMessage="NO INVOICE IS CURRENTLY COVERED."
              />
              <h3>EXCLUDED AND DROPPED</h3>
              <DataTable
                columns={excludedColumns}
                rows={notCovered}
                getRowKey={(row) => row.id}
                caption="Invoices excluded from this reminder, or dropped at release revalidation, with reasons."
                emptyTitle="NONE EXCLUDED"
                emptyMessage="NO INVOICES WERE EXCLUDED OR DROPPED."
              />
            </>
          ) : null}
        </div>
        {selected ? (
          <div className="dialog-foot">
            <Button onClick={() => setSelectedId("")}>[ CLOSE ]</Button>
            {selected.status === "SUGGESTED" && canRelease ? (
              <Button
                variant="primary"
                data-testid="reminder-dialog-release"
                onClick={() => {
                  setReleaseError(null);
                  setReleaseTarget(selected);
                }}
              >
                [ RELEASE ]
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
                [ CANCEL ]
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
                  ? "[ DOWNLOADING ... ]"
                  : "[ DOWNLOAD LETTER ]"}
              </Button>
            ) : null}
          </div>
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={releaseTarget !== null}
        title="RELEASE REMINDER"
        description={
          releaseTarget
            ? `${customerLabel(releaseTarget.customer_id)}. RELEASING REVALIDATES EVERY COVERED INVOICE, RENDERS THE LETTER AND ISSUES IT.`
            : ""
        }
        confirmLabel="[ RELEASE ]"
        busyLabel="[ RELEASING ... ]"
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
        title="CANCEL REMINDER"
        subject={
          cancelTarget ? customerLabel(cancelTarget.customer_id) : undefined
        }
        note="A REASON IS REQUIRED AND IS RECORDED ON THE SUGGESTION."
        confirmLabel="[ CANCEL REMINDER ]"
        busyLabel="[ CANCELLING ... ]"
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
    </>
  );
}
