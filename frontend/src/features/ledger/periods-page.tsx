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
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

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
      showToast(t("ledger.fiscal-year-generated", "Fiscal year generated."));
      setActionError(null);
    },
    onError: (error) => {
      setActionError(
        apiErrorMessage(error, t("ledger.the-fiscal-year-could-not-be-generated", "The fiscal year could not be generated.")),
      );
    },
  });

  const closePeriodMutation = useMutation({
    mutationFn: (period: PeriodOut) => closePeriod(period.id),
    onSuccess: () => {
      invalidateCalendar();
      showToast(t("ledger.period-closed", "Period closed."));
      setPendingClosePeriod(null);
      setActionError(null);
    },
    onError: (error) => {
      setActionError(apiErrorMessage(error, t("ledger.the-period-could-not-be-closed", "The period could not be closed.")));
    },
  });

  const reopenMutation = useMutation({
    mutationFn: (input: { period: PeriodOut; reason: string }) =>
      reopenPeriod(input.period.id, input.reason),
    onSuccess: () => {
      invalidateCalendar();
      showToast(t("ledger.period-reopened", "Period reopened."));
      setPendingReopen(null);
      setReopenReason("");
      setActionError(null);
    },
    onError: (error) => {
      setActionError(
        apiErrorMessage(error, t("ledger.the-period-could-not-be-reopened", "The period could not be reopened.")),
      );
    },
  });

  const closeYearMutation = useMutation({
    mutationFn: (year: FiscalYearOut) => closeFiscalYear(year.id),
    onSuccess: () => {
      invalidateCalendar();
      showToast(t("ledger.fiscal-year-closed", "Fiscal year closed."));
      setPendingCloseYear(null);
      setActionError(null);
    },
    onError: (error) => {
      setActionError(
        apiErrorMessage(error, t("ledger.the-fiscal-year-could-not-be-closed", "The fiscal year could not be closed.")),
      );
    },
  });

  const years = yearsQuery.data ?? [];

  return (
    <>
      <PageHeader
        title={t("ledger.periods", "Periods")}
        subtitle={t("ledger.fiscal-calendar-cutoffs-period-close", "Fiscal calendar · Cutoffs · Period close")}
        breadcrumbs={[{ label: t("ledger.finance", "Finance") }, { label: t("ledger.periods", "Periods") }]}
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
                ? t("common.action-generating", "Generating…")
                : t("ledger.generate-fiscal-year", "Generate fiscal year")}
            </Button>
          ) : undefined
        }
      />

      {actionError ? (
        <div className="error-state" role="alert">
          {actionError}
        </div>
      ) : null}

      <Panel aria-label={t("ledger.company-accounting-settings", "Company accounting settings")}>
        <PanelBody>
          <p className="cell-sub">
            {t(
              "ledger.company-accounting-settings-moved-to-system-settings",
              "Company accounting settings moved to System → Settings.",
            )}
          </p>
        </PanelBody>
      </Panel>

      {yearsQuery.isPending ? (
        <div className="empty-state">
          <strong>{t("ledger.loading-fiscal-calendar", "Loading fiscal calendar")}</strong>
          {t("ledger.reading-fiscal-years-and-periods", "Reading fiscal years and periods.")}
        </div>
      ) : yearsQuery.isError ? (
        <Panel aria-labelledby="calendar-error">
          <PanelHead title={t("ledger.fiscal-years", "Fiscal years")} id="calendar-error" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                yearsQuery.error,
                t("ledger.the-fiscal-calendar-could-not-be-loaded", "The fiscal calendar could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void yearsQuery.refetch()}>
                {t("common.action-retry", "Retry")}
              </Button>
            </div>
          </PanelBody>
        </Panel>
      ) : years.length === 0 ? (
        <div className="empty-state">
          <strong>{t("ledger.no-fiscal-years", "No fiscal years")}</strong>
          {t(
            "ledger.generate-a-fiscal-year-to-create-its",
            "Generate a fiscal year to create its 12 monthly periods.",
          )}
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
        title={t("ledger.close-period", "Close period")}
        description={
          pendingClosePeriod
            ? t(
              "ledger.period-year-start-date-to-end-date-ordinary-postings",
              "Period {year} · {startDate} to {endDate}. Ordinary postings to this period are then rejected.",
              { year: formatPeriod(pendingClosePeriod.year, pendingClosePeriod.period.period_number), startDate: formatDate(pendingClosePeriod.period.start_date), endDate: formatDate(pendingClosePeriod.period.end_date) },
            )
            : undefined
        }
        confirmLabel={t("ledger.close-period", "Close period")}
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
            <span className="dialog-eyebrow">{t("common.confirm", "Confirm")}</span>
            <h2 id={reopenTitleId} className="dialog-title">
              {t("ledger.reopen-period", "Reopen period")}
            </h2>
            <p className="dialog-sub">
              {pendingReopen
                ? t(
                  "ledger.period-year-start-date-to-end-date-the-reopen",
                  "Period {year} · {startDate} to {endDate}. The reopen is audited with your reason.",
                  { year: formatPeriod(pendingReopen.year, pendingReopen.period.period_number), startDate: formatDate(pendingReopen.period.start_date), endDate: formatDate(pendingReopen.period.end_date) },
                )
                : ""}
            </p>
          </div>
          <IconButton
            label={t("ledger.close-reopen-confirmation", "Close reopen confirmation")}
            size="sm"
            onClick={() => setPendingReopen(null)}
          >
            <X aria-hidden="true" />
          </IconButton>
        </div>
        <div className="dialog-body">
          {actionError && pendingReopen ? (
            <div className="error-state" role="alert">
              {actionError}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor={reopenReasonId}>
              {t("common.reason", "Reason")} <span className="required" aria-hidden="true"> *</span>
            </label>
            <Input
              id={reopenReasonId}
              value={reopenReason}
              autoComplete="off"
              disabled={reopenMutation.isPending}
              placeholder={t("ledger.e-g-late-supplier-invoice", "e.g. Late supplier invoice")}
              onChange={(event) => setReopenReason(event.target.value)}
            />
          </div>
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => setPendingReopen(null)}
            disabled={reopenMutation.isPending}
          >
            {t("common.action-cancel", "Cancel")}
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
            {reopenMutation.isPending ? t("common.action-working", "Working…") : t("ledger.action-reopen", "Reopen")}
          </Button>
        </div>
      </Dialog>

      <ConfirmDialog
        open={pendingCloseYear !== null}
        title={t("ledger.close-fiscal-year", "Close fiscal year")}
        description={t(
          "ledger.this-posts-one-closing-journal-into-the",
          "This posts one closing journal into the final period of {pendingCloseYear} through year-end clearing to retained earnings, then locks the year and opens the next. Ordinary postings to the closed year stay blocked.",
          { pendingCloseYear: pendingCloseYear?.name ?? t("ledger.the-fiscal-year", "the fiscal year") },
        )}
        confirmLabel={t("ledger.close-fiscal-year", "Close fiscal year")}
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
    t(
      "ledger.start-date-to-end-date",
      "{startDate} to {endDate}",
      { startDate: formatDate(year.start_date), endDate: formatDate(year.end_date) },
    );

  const columns: DataTableColumn<PeriodOut>[] = [
    {
      key: "number",
      header: t("common.period", "Period"),
      render: (period) => formatPeriod(year, period.period_number),
    },
    {
      key: "dates",
      header: t("ledger.dates", "Dates"),
      render: (period) =>
        t(
          "ledger.start-date-to-end-date",
          "{startDate} to {endDate}",
          { startDate: formatDate(period.start_date), endDate: formatDate(period.end_date) },
        ),
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (period) => (
        <StatusPill tone={period.status === "OPEN" ? "default" : "muted"}>
          {period.status}
        </StatusPill>
      ),
    },
    {
      key: "arCutoff",
      header: t("ledger.ar-cutoff", "AR cutoff"),
      render: (period) => formatDate(period.ar_cutoff_date),
    },
    {
      key: "apCutoff",
      header: t("ledger.ap-cutoff", "AP cutoff"),
      render: (period) => formatDate(period.ap_cutoff_date),
    },
    {
      key: "actions",
      header: t("common.action", "Action"),
      render: (period, index) => (
        <span className="row-actions">
          {period.status === "OPEN" && canClosePeriod ? (
            <button
              type="button"
              className="row-action"
              disabled={index !== firstOpenIndex}
              title={
                index !== firstOpenIndex
                  ? t("ledger.periods-close-in-order", "Periods close in order")
                  : undefined
              }
              onClick={() => onClosePeriod(period)}
            >
              {t("common.action-close", "Close")}
            </button>
          ) : null}
          {period.status === "CLOSED" && canReopenPeriod ? (
            <button
              type="button"
              className="row-action"
              onClick={() => onReopenPeriod(period)}
            >
              {t("ledger.action-reopen", "Reopen")}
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
        title={yearLabel}
        id={`fy-${year.id}`}
        meta={t(
          "ledger.status-periods-periods",
          "{status} · {periods} periods",
          { status: sentenceCase(year.status), periods: periods.length },
        )}
        actions={
          canCloseYear && year.status === "OPEN" ? (
            <Button
              disabled={!canCloseThisYear}
              onClick={() => onCloseYear(year)}
            >
              {t("ledger.close-fiscal-year", "Close fiscal year")}
            </Button>
          ) : undefined
        }
      />
      <DataTable
        columns={columns}
        rows={periods}
        getRowKey={(period) => period.id}
        caption={t(
          "ledger.fiscal-year-year-label-with-its-monthly-periods",
          "Fiscal year {yearLabel} with its monthly periods, statuses and AR and AP cutoff dates.",
          { yearLabel },
        )}
        emptyTitle={t("ledger.no-periods", "No periods")}
        emptyMessage={t("ledger.this-fiscal-year-has-no-periods", "This fiscal year has no periods.")}
      />
      {!allClosed && year.status === "OPEN" ? (
        <PanelBody>
          <p className="cell-sub">
            {t(
              "ledger.close-all-periods-periods-to-close-the",
              "Close all {periods} periods to close the fiscal year. Periods close in order.",
              { periods: periods.length },
            )}
          </p>
        </PanelBody>
      ) : null}
    </Panel>
  );
}
