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
import { t } from "@/lib/labels";
import { plainCase, sentenceCase } from "@/lib/wording";

export interface SuggestionsPageProps {
  canSuggest: boolean;
  canRelease: boolean;
}

const PAGE_SIZE = 20;

const customerColumns: EntityPickerColumn<CustomerOut>[] = [
  {
    key: "code",
    header: t("common.code", "Code"),
    render: (c) => <span className="sku">{c.code}</span>,
  },
  { key: "name", header: t("common.customer", "Customer"), render: (c) => c.name },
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
      showToast(t("credit-control.suggestion-run-queued", "Suggestion run queued."));
      invalidateReminders();
    },
    onError: (error) => {
      setRunMessage(
        isConflict(error)
          ? t("credit-control.a-suggestion-run-is-already-queued", "A suggestion run is already queued.")
          : apiErrorMessage(error, t(
            "credit-control.the-suggestion-run-could-not-be-queued",
            "The suggestion run could not be queued.",
          )),
      );
    },
  });

  const [releaseTarget, setReleaseTarget] = useState<ReminderOut | ReminderDetailOut | null>(null);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const release = useMutation({
    mutationFn: (id: string) => releaseReminder(id),
    onSuccess: () => {
      showToast(t("credit-control.reminder-released-and-issued", "Reminder released and issued."));
      setReleaseTarget(null);
      setReleaseError(null);
      invalidateReminders();
    },
    onError: (error) => {
      // 422 (no covered invoice remains) and 409 (not SUGGESTED) are
      // shown plainly in the confirm dialog.
      setReleaseError(
        apiErrorMessage(error, t("credit-control.the-reminder-could-not-be-released", "The reminder could not be released.")),
      );
    },
  });

  const [cancelTarget, setCancelTarget] = useState<ReminderOut | ReminderDetailOut | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const cancel = useMutation({
    mutationFn: (input: { id: string; reason: string }) =>
      cancelReminder(input.id, input.reason),
    onSuccess: () => {
      showToast(t("credit-control.reminder-cancelled", "Reminder cancelled."));
      setCancelTarget(null);
      setCancelError(null);
      invalidateReminders();
    },
    onError: (error) => {
      setCancelError(
        apiErrorMessage(error, t("credit-control.the-reminder-could-not-be-cancelled", "The reminder could not be cancelled.")),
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
      showToast(t("credit-control.reminder-letter-downloaded", "Reminder letter downloaded."));
    } catch (error) {
      showToast(
        apiErrorMessage(error, t(
          "credit-control.the-reminder-letter-could-not-be-downloaded",
          "The reminder letter could not be downloaded.",
        )),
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
      header: t("common.invoice-2", "Invoice"),
      render: (row) => row.sales_invoice_number ?? row.sales_invoice_id,
    },
    { key: "due", header: t("credit-control.due", "Due"), render: (row) => row.due_date ?? "—" },
    {
      key: "open",
      header: t("credit-control.open-amount", "Open amount"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.open_amount_snapshot),
    },
  ];
  const excludedColumns: DataTableColumn<ReminderInvoiceOut>[] = [
    ...invoiceColumns,
    {
      key: "reason",
      header: t("common.reason", "Reason"),
      render: (row) =>
        row.exclusion_reason
          ? `${sentenceCase(row.coverage_status)} · ${plainCase(row.exclusion_reason.replaceAll("_", " "), false)}`
          : sentenceCase(row.coverage_status),
    },
  ];

  const columns: DataTableColumn<ReminderOut>[] = [
    {
      key: "customer",
      header: t("common.customer", "Customer"),
      render: (row) => customerLabel(row.customer_id),
    },
    {
      key: "step",
      header: t("credit-control.step", "Step"),
      numeric: true,
      render: (row) => t(
        "credit-control.step-days-overdue-days",
        "{stepDaysOverdue} days",
        { stepDaysOverdue: row.step_days_overdue },
      ),
    },
    {
      key: "covered",
      header: t("credit-control.invoices-covered", "Invoices covered"),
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
      header: t("credit-control.overdue-total", "Overdue total"),
      numeric: true,
      render: (row) => {
        const detail = detailById.get(row.id);
        return detail ? formatMoneyGBP(detail.overdue_amount) : "…";
      },
    },
    {
      key: "generated",
      header: t("credit-control.generated", "Generated"),
      render: (row) => row.generation_date,
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone={reminderStatusTone(row.status)}>{row.status}</StatusPill>
      ),
    },
    {
      key: "actions",
      header: t("common.action", "Action"),
      render: (row) => (
        <span className="row-actions">
          <button
            type="button"
            className="row-action"
            data-testid={`reminder-detail-${row.id}`}
            onClick={() => setSelectedId(row.id)}
          >
            {t("credit-control.action-detail", "Detail")}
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
              {t("common.action-release", "Release")}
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
              {t("common.action-cancel", "Cancel")}
            </button>
          ) : row.status === "ISSUED" ? (
            <button
              type="button"
              className="row-action"
              data-testid={`reminder-download-${row.id}`}
              disabled={downloadingId === row.id}
              onClick={() => void handleDownload(row.id)}
            >
              {t("common.action-download", "Download")}
            </button>
          ) : null}
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title={t("credit-control.credit-control", "Credit control")}
        subtitle={t(
          "credit-control.reminder-suggestions-nothing-is-sent-until-a",
          "Reminder suggestions · Nothing is sent until a suggestion is released",
        )}
        breadcrumbs={[{ label: t("common.sales", "Sales") }, { label: t("credit-control.credit-control", "Credit control") }]}
        actions={
          canSuggest ? (
            <Button
              variant="primary"
              data-testid="reminders-run-now"
              disabled={runNow.isPending}
              onClick={() => runNow.mutate()}
            >
              {runNow.isPending ? t("credit-control.action-queuing", "Queuing…") : t("credit-control.run-suggestions-now", "Run suggestions now")}
            </Button>
          ) : (
            <span className="cell-sub" data-testid="reminders-run-read-only">
              {t(
                "credit-control.read-only-sales-reminder-suggest-required-to",
                "Read only · sales:reminder:suggest required to run",
              )}
            </span>
          )
        }
      />

      <div className="form-actions-inline" style={{ marginBottom: 10 }}>
        <Link className="btn" to="/sales/credit-control/policies">
          {t("credit-control.policies-and-templates", "Policies and templates")}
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
          title={t("credit-control.reminder-suggestions", "Reminder suggestions")}
          id="reminders-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("credit-control.reminder-filters", "Reminder filters")}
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
            <label htmlFor="reminder-filter-status">{t("common.status", "Status")}</label>
            <Select
              id="reminder-filter-status"
              value={statusInput}
              onChange={(e) => setStatusInput(e.target.value)}
            >
              <option value="SUGGESTED">{t("credit-control.suggested", "Suggested")}</option>
              <option value="ISSUED">{t("credit-control.issued", "Issued")}</option>
              <option value="CANCELLED">{t("common.cancelled", "Cancelled")}</option>
              <option value="all">{t("common.all", "All")}</option>
            </Select>
          </div>
          <div className="filter-field">
            <LookupField
              id="reminder-filter-customer"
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
              testId="reminder-filter-customer-display"
            />
          </div>
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
            <Button
              onClick={() => {
                setStatusInput("SUGGESTED");
                setFilterCustomer(null);
                setApplied({ status: "SUGGESTED" });
                setPage(1);
              }}
            >
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>

        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("credit-control.loading-suggestions", "Loading suggestions")}</strong>
            {t("credit-control.reading-reminder-suggestions", "Reading reminder suggestions.")}
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t(
                  "credit-control.the-reminder-list-could-not-be-loaded",
                  "The reminder list could not be loaded.",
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
            rows={rows}
            getRowKey={(row) => row.id}
            caption={t(
              "credit-control.reminder-suggestions-with-customer-step-days-invoices",
              "Reminder suggestions with customer, step days, invoices covered, overdue total, generation date and status.",
            )}
            emptyTitle={t("credit-control.no-suggestions", "No suggestions")}
            emptyMessage={t(
              "credit-control.no-reminders-match-the-current-filters-run",
              "No reminders match the current filters. Run suggestions to create some.",
            )}
          />
        )}
        {query.data ? (
          <PanelFoot>
            <Pagination
              page={query.data.pagination.page}
              pageSize={query.data.pagination.page_size}
              total={query.data.pagination.total}
              onPageChange={setPage}
              unit={t("credit-control.reminders", "reminders")}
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
            <span className="dialog-eyebrow">{t("credit-control.reminder", "Reminder")}</span>
            <h2 id={detailTitleId} className="dialog-title">
              {t("credit-control.reminder-detail", "Reminder detail")}
            </h2>
            {selected ? (
              <p className="dialog-sub">
                {customerLabel(selected.customer_id)} · {t(
                  "credit-control.step-step-days-overdue-days-generated-generation-date-overdu",
                  "Step {stepDaysOverdue} days · Generated {generationDate} · Overdue {overdueAmount}",
                  { stepDaysOverdue: selected.step_days_overdue, generationDate: selected.generation_date, overdueAmount: formatMoneyGBP(selected.overdue_amount) },
                )}
              </p>
            ) : null}
          </div>
          <IconButton
            label={t("credit-control.close-reminder-detail", "Close reminder detail")}
            size="sm"
            onClick={() => setSelectedId("")}
          >
            <X aria-hidden="true" />
          </IconButton>
        </div>
        <div className="dialog-body">
          {selectedQuery.isPending ? (
            <div className="empty-state">
              <strong>{t("credit-control.loading-reminder", "Loading reminder")}</strong>
            </div>
          ) : selectedQuery.isError ? (
            <div className="error-state" role="alert">
              {apiErrorMessage(
                selectedQuery.error,
                t("credit-control.the-reminder-could-not-be-loaded", "The reminder could not be loaded."),
              )}
            </div>
          ) : selected ? (
            <>
              <p>
                <StatusPill tone={reminderStatusTone(selected.status)}>
                  {selected.status}
                </StatusPill>{" "}
                {selected.template_code
                  ? t(
                    "credit-control.template-template-code",
                    "Template {templateCode}",
                    { templateCode: selected.template_code },
                  )
                  : ""}
                {selected.cancel_reason
                  ? ` · ${t(
                    "credit-control.cancelled-cancel-reason",
                    "Cancelled: {cancelReason}",
                    { cancelReason: selected.cancel_reason },
                  )}`
                  : ""}
              </p>
              <h3>{t("credit-control.covered-invoices", "Covered invoices")}</h3>
              <DataTable
                columns={invoiceColumns}
                rows={covered}
                getRowKey={(row) => row.id}
                caption={t("credit-control.invoices-covered-by-this-reminder", "Invoices covered by this reminder.")}
                emptyTitle={t("credit-control.none-covered", "None covered")}
                emptyMessage={t("credit-control.no-invoice-is-currently-covered", "No invoice is currently covered.")}
              />
              <h3>{t("credit-control.excluded-and-dropped", "Excluded and dropped")}</h3>
              <DataTable
                columns={excludedColumns}
                rows={notCovered}
                getRowKey={(row) => row.id}
                caption={t(
                  "credit-control.invoices-excluded-from-this-reminder-or-dropped",
                  "Invoices excluded from this reminder, or dropped at release revalidation, with reasons.",
                )}
                emptyTitle={t("credit-control.none-excluded", "None excluded")}
                emptyMessage={t(
                  "credit-control.no-invoices-were-excluded-or-dropped",
                  "No invoices were excluded or dropped.",
                )}
              />
            </>
          ) : null}
        </div>
        {selected ? (
          <div className="dialog-foot">
            <Button onClick={() => setSelectedId("")}>{t("common.action-close", "Close")}</Button>
            {selected.status === "SUGGESTED" && canRelease ? (
              <Button
                variant="primary"
                data-testid="reminder-dialog-release"
                onClick={() => {
                  setReleaseError(null);
                  setReleaseTarget(selected);
                }}
              >
                {t("common.action-release", "Release")}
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
                {t("common.action-cancel", "Cancel")}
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
                  ? t("common.action-downloading", "Downloading…")
                  : t("credit-control.download-letter", "Download letter")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={releaseTarget !== null}
        title={t("credit-control.release-reminder", "Release reminder")}
        description={
          releaseTarget
            ? t("credit-control.confirm-release", "{customer}. Releasing revalidates every covered invoice, renders the letter and issues it.", { customer: customerLabel(releaseTarget.customer_id) })
            : ""
        }
        confirmLabel={t("common.action-release", "Release")}
        busyLabel={t("common.action-releasing", "Releasing…")}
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
        title={t("credit-control.cancel-reminder", "Cancel reminder")}
        subject={
          cancelTarget ? customerLabel(cancelTarget.customer_id) : undefined
        }
        note={t(
          "credit-control.a-reason-is-required-and-is-recorded-2",
          "A reason is required and is recorded on the suggestion.",
        )}
        confirmLabel={t("credit-control.cancel-reminder", "Cancel reminder")}
        busyLabel={t("common.action-cancelling", "Cancelling…")}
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
    </>
  );
}
