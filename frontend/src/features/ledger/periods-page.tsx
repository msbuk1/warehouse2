import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import {
  closeFiscalYear,
  closePeriod,
  createFiscalYear,
  reopenPeriod,
  type FiscalYearOut,
  type PeriodOut,
} from "./api";
import { apiErrorMessage } from "./errors";
import { formatDate, formatPeriod } from "./format";
import {
  accountingSettingsQueryOptions,
  fiscalYearsQueryOptions,
} from "./queries";

export interface PeriodsPageProps {
  canEditSettings: boolean;
  canClosePeriod: boolean;
  canReopenPeriod: boolean;
  canCloseYear: boolean;
}

interface PendingPeriod {
  year: FiscalYearOut;
  period: PeriodOut;
}

export function PeriodsPage({
  canEditSettings,
  canClosePeriod,
  canReopenPeriod,
  canCloseYear,
}: PeriodsPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingClosePeriod, setPendingClosePeriod] =
    useState<PendingPeriod | null>(null);
  const [pendingReopen, setPendingReopen] = useState<PendingPeriod | null>(null);
  const [reopenReason, setReopenReason] = useState("");
  const [pendingCloseYear, setPendingCloseYear] =
    useState<FiscalYearOut | null>(null);
  const reopenTitleId = useId();
  const reopenReasonId = useId();

  const settingsQuery = useQuery(accountingSettingsQueryOptions());
  const yearsQuery = useQuery(fiscalYearsQueryOptions());

  // Generate uses the company fiscal-year start month from System > Settings;
  // the settings form itself lives on that page now.
  const startMonth = settingsQuery.data
    ? settingsQuery.data.fiscal_year_start_month
    : 4;

  const invalidateCalendar = () => {
    void queryClient.invalidateQueries({ queryKey: ["ledger", "fiscal-years"] });
    void queryClient.invalidateQueries({ queryKey: ["ledger", "periods"] });
    void queryClient.invalidateQueries({
      queryKey: ["ledger", "accounting-settings"],
    });
  };

  const generateYear = useMutation({
    mutationFn: () => createFiscalYear(startMonth),
    onSuccess: () => {
      invalidateCalendar();
      showToast("FISCAL YEAR GENERATED.");
      setActionError(null);
    },
    onError: (error) => {
      setActionError(
        apiErrorMessage(error, "THE FISCAL YEAR COULD NOT BE GENERATED."),
      );
    },
  });

  const closePeriodMutation = useMutation({
    mutationFn: (period: PeriodOut) => closePeriod(period.id),
    onSuccess: () => {
      invalidateCalendar();
      showToast("PERIOD CLOSED.");
      setPendingClosePeriod(null);
      setActionError(null);
    },
    onError: (error) => {
      setActionError(apiErrorMessage(error, "THE PERIOD COULD NOT BE CLOSED."));
    },
  });

  const reopenMutation = useMutation({
    mutationFn: (input: { period: PeriodOut; reason: string }) =>
      reopenPeriod(input.period.id, input.reason),
    onSuccess: () => {
      invalidateCalendar();
      showToast("PERIOD REOPENED.");
      setPendingReopen(null);
      setReopenReason("");
      setActionError(null);
    },
    onError: (error) => {
      setActionError(
        apiErrorMessage(error, "THE PERIOD COULD NOT BE REOPENED."),
      );
    },
  });

  const closeYearMutation = useMutation({
    mutationFn: (year: FiscalYearOut) => closeFiscalYear(year.id),
    onSuccess: () => {
      invalidateCalendar();
      showToast("FISCAL YEAR CLOSED.");
      setPendingCloseYear(null);
      setActionError(null);
    },
    onError: (error) => {
      setActionError(
        apiErrorMessage(error, "THE FISCAL YEAR COULD NOT BE CLOSED."),
      );
    },
  });

  const years = yearsQuery.data ?? [];

  return (
    <>
      <PageHeader
        title="PERIODS"
        subtitle="FISCAL CALENDAR · CUTOFFS · PERIOD CLOSE"
        breadcrumbs={[{ label: "FINANCE" }, { label: "PERIODS" }]}
        actions={
          canEditSettings ? (
            <Button
              variant="primary"
              disabled={generateYear.isPending}
              onClick={() => {
                setActionError(null);
                generateYear.mutate();
              }}
            >
              {generateYear.isPending
                ? "[ GENERATING ... ]"
                : "[ GENERATE FISCAL YEAR ]"}
            </Button>
          ) : undefined
        }
      />

      {actionError ? (
        <div className="error-state" role="alert">
          [!] {actionError}
        </div>
      ) : null}

      <Panel aria-label="Company accounting settings">
        <PanelBody>
          <p className="cell-sub">
            COMPANY ACCOUNTING SETTINGS MOVED TO SYSTEM → SETTINGS.
          </p>
        </PanelBody>
      </Panel>

      {yearsQuery.isPending ? (
        <div className="empty-state">
          <strong>LOADING FISCAL CALENDAR</strong>
          READING FISCAL YEARS AND PERIODS.
        </div>
      ) : yearsQuery.isError ? (
        <Panel aria-labelledby="calendar-error">
          <PanelHead title="FISCAL YEARS" id="calendar-error" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                yearsQuery.error,
                "THE FISCAL CALENDAR COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void yearsQuery.refetch()}>
                [ RETRY ]
              </Button>
            </div>
          </PanelBody>
        </Panel>
      ) : years.length === 0 ? (
        <div className="empty-state">
          <strong>NO FISCAL YEARS</strong>
          GENERATE A FISCAL YEAR TO CREATE ITS 12 MONTHLY PERIODS.
        </div>
      ) : (
        years.map((year) => (
          <FiscalYearPanel
            key={year.id}
            year={year}
            canClosePeriod={canClosePeriod}
            canReopenPeriod={canReopenPeriod}
            canCloseYear={canCloseYear}
            onClosePeriod={(period) => {
              setActionError(null);
              setPendingClosePeriod({ year, period });
            }}
            onReopenPeriod={(period) => {
              setActionError(null);
              setReopenReason("");
              setPendingReopen({ year, period });
            }}
            onCloseYear={(target) => {
              setActionError(null);
              setPendingCloseYear(target);
            }}
          />
        ))
      )}

      <ConfirmDialog
        open={pendingClosePeriod !== null}
        title="CLOSE PERIOD"
        description={
          pendingClosePeriod
            ? `PERIOD ${formatPeriod(pendingClosePeriod.year, pendingClosePeriod.period.period_number)} · ${formatDate(pendingClosePeriod.period.start_date)} TO ${formatDate(pendingClosePeriod.period.end_date)}. ORDINARY POSTINGS TO THIS PERIOD ARE THEN REJECTED.`
            : undefined
        }
        confirmLabel="[ CLOSE PERIOD ]"
        busy={closePeriodMutation.isPending}
        error={actionError}
        onConfirm={() => {
          if (pendingClosePeriod) {
            closePeriodMutation.mutate(pendingClosePeriod.period);
          }
        }}
        onClose={() => {
          if (!closePeriodMutation.isPending) {
            setPendingClosePeriod(null);
            setActionError(null);
          }
        }}
      />

      <Dialog
        open={pendingReopen !== null}
        onClose={() => {
          if (!reopenMutation.isPending) {
            setPendingReopen(null);
          }
        }}
        aria-labelledby={reopenTitleId}
        className="confirm-dialog"
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">CONFIRM</span>
            <h2 id={reopenTitleId} className="dialog-title">
              REOPEN PERIOD
            </h2>
            <p className="dialog-sub">
              {pendingReopen
                ? `PERIOD ${formatPeriod(pendingReopen.year, pendingReopen.period.period_number)} · ${formatDate(pendingReopen.period.start_date)} TO ${formatDate(pendingReopen.period.end_date)}. THE REOPEN IS AUDITED WITH YOUR REASON.`
                : ""}
            </p>
          </div>
          <IconButton
            label="Close reopen confirmation"
            size="sm"
            onClick={() => setPendingReopen(null)}
          >
            <X aria-hidden="true" />
          </IconButton>
        </div>
        <div className="dialog-body">
          {actionError && pendingReopen ? (
            <div className="error-state" role="alert">
              [!] {actionError}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor={reopenReasonId}>
              REASON <span className="required" aria-hidden="true"> *</span>
            </label>
            <Input
              id={reopenReasonId}
              value={reopenReason}
              autoComplete="off"
              disabled={reopenMutation.isPending}
              placeholder="E.G. LATE SUPPLIER INVOICE"
              onChange={(event) => setReopenReason(event.target.value)}
            />
          </div>
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => setPendingReopen(null)}
            disabled={reopenMutation.isPending}
          >
            [ CANCEL ]
          </Button>
          <Button
            variant="danger"
            disabled={reopenMutation.isPending || reopenReason.trim() === ""}
            onClick={() => {
              if (pendingReopen) {
                reopenMutation.mutate({
                  period: pendingReopen.period,
                  reason: reopenReason.trim(),
                });
              }
            }}
          >
            {reopenMutation.isPending ? "[ WORKING ... ]" : "[ REOPEN ]"}
          </Button>
        </div>
      </Dialog>

      <ConfirmDialog
        open={pendingCloseYear !== null}
        title="CLOSE FISCAL YEAR"
        description={`THIS POSTS ONE CLOSING JOURNAL INTO THE FINAL PERIOD OF ${pendingCloseYear?.name ?? "THE FISCAL YEAR"} THROUGH YEAR-END CLEARING TO RETAINED EARNINGS, THEN LOCKS THE YEAR AND OPENS THE NEXT. ORDINARY POSTINGS TO THE CLOSED YEAR STAY BLOCKED.`}
        confirmLabel="[ CLOSE FISCAL YEAR ]"
        busy={closeYearMutation.isPending}
        error={actionError}
        onConfirm={() => {
          if (pendingCloseYear) {
            closeYearMutation.mutate(pendingCloseYear);
          }
        }}
        onClose={() => {
          if (!closeYearMutation.isPending) {
            setPendingCloseYear(null);
            setActionError(null);
          }
        }}
      />
    </>
  );
}

interface FiscalYearPanelProps {
  year: FiscalYearOut;
  canClosePeriod: boolean;
  canReopenPeriod: boolean;
  canCloseYear: boolean;
  onClosePeriod: (period: PeriodOut) => void;
  onReopenPeriod: (period: PeriodOut) => void;
  onCloseYear: (year: FiscalYearOut) => void;
}

function FiscalYearPanel({
  year,
  canClosePeriod,
  canReopenPeriod,
  canCloseYear,
  onClosePeriod,
  onReopenPeriod,
  onCloseYear,
}: FiscalYearPanelProps) {
  const periods = [...year.periods].sort(
    (a, b) => a.period_number - b.period_number,
  );
  const firstOpenIndex = periods.findIndex((period) => period.status === "OPEN");
  const allClosed =
    periods.length > 0 && periods.every((period) => period.status === "CLOSED");
  const canCloseThisYear = canCloseYear && allClosed && year.status === "OPEN";
  const yearLabel =
    year.name ??
    `${formatDate(year.start_date)} TO ${formatDate(year.end_date)}`;

  const columns: DataTableColumn<PeriodOut>[] = [
    {
      key: "number",
      header: "PERIOD",
      render: (period) => formatPeriod(year, period.period_number),
    },
    {
      key: "dates",
      header: "DATES",
      render: (period) =>
        `${formatDate(period.start_date)} TO ${formatDate(period.end_date)}`,
    },
    {
      key: "status",
      header: "STATUS",
      render: (period) => (
        <StatusPill tone={period.status === "OPEN" ? "default" : "muted"}>
          {period.status}
        </StatusPill>
      ),
    },
    {
      key: "arCutoff",
      header: "AR CUTOFF",
      render: (period) => formatDate(period.ar_cutoff_date),
    },
    {
      key: "apCutoff",
      header: "AP CUTOFF",
      render: (period) => formatDate(period.ap_cutoff_date),
    },
    {
      key: "actions",
      header: "ACTION",
      render: (period, index) => (
        <span className="row-actions">
          {period.status === "OPEN" && canClosePeriod ? (
            <button
              type="button"
              className="row-action"
              disabled={index !== firstOpenIndex}
              title={
                index !== firstOpenIndex
                  ? "PERIODS CLOSE IN ORDER"
                  : undefined
              }
              onClick={() => onClosePeriod(period)}
            >
              [ CLOSE ]
            </button>
          ) : null}
          {period.status === "CLOSED" && canReopenPeriod ? (
            <button
              type="button"
              className="row-action"
              onClick={() => onReopenPeriod(period)}
            >
              [ REOPEN ]
            </button>
          ) : null}
          {period.status === "OPEN" && !canClosePeriod ? "—" : null}
          {period.status === "CLOSED" && !canReopenPeriod ? "—" : null}
        </span>
      ),
    },
  ];

  return (
    <Panel aria-labelledby={`fy-${year.id}`}>
      <PanelHead
        title={yearLabel.toUpperCase()}
        id={`fy-${year.id}`}
        meta={`${year.status} · ${periods.length} PERIODS`}
        actions={
          canCloseYear && year.status === "OPEN" ? (
            <Button
              disabled={!canCloseThisYear}
              onClick={() => onCloseYear(year)}
            >
              [ CLOSE FISCAL YEAR ]
            </Button>
          ) : undefined
        }
      />
      <DataTable
        columns={columns}
        rows={periods}
        getRowKey={(period) => period.id}
        caption={`Fiscal year ${yearLabel} with its monthly periods, statuses and AR and AP cutoff dates.`}
        emptyTitle="NO PERIODS"
        emptyMessage="THIS FISCAL YEAR HAS NO PERIODS."
      />
      {!allClosed && year.status === "OPEN" ? (
        <PanelBody>
          <p className="cell-sub">
            CLOSE ALL {periods.length} PERIODS TO CLOSE THE FISCAL YEAR.
            PERIODS CLOSE IN ORDER.
          </p>
        </PanelBody>
      ) : null}
    </Panel>
  );
}
