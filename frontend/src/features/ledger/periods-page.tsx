import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import {
  closeFiscalYear,
  closePeriod,
  createFiscalYear,
  reopenPeriod,
  updateAccountingSettings,
  type AccountingSettingsUpdateInput,
  type FiscalYearOut,
  type PeriodOut,
} from "./api";
import { AccountLookupField } from "./determination-pickers";
import { MONTHS } from "./constants";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { formatDate } from "./format";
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

function wholeNumber(value: string): number | null {
  const text = value.trim();
  if (!/^\d+$/.test(text)) {
    return null;
  }
  return Number(text);
}

export function PeriodsPage({
  canEditSettings,
  canClosePeriod,
  canReopenPeriod,
  canCloseYear,
}: PeriodsPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [startMonthOverride, setStartMonthOverride] = useState<string | null>(
    null,
  );
  const [apDaysOverride, setApDaysOverride] = useState<string | null>(null);
  const [grniOverride, setGrniOverride] = useState<string | null>(null);
  const [vatClearingOverride, setVatClearingOverride] = useState<
    string | null
  >(null);
  const [yearEndOverride, setYearEndOverride] = useState<string | null>(null);
  const [paymentRunSunOverride, setPaymentRunSunOverride] = useState<
    string | null
  >(null);
  const [sortCodeOverride, setSortCodeOverride] = useState<string | null>(null);
  const [originatingAccountOverride, setOriginatingAccountOverride] =
    useState<string | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingClosePeriod, setPendingClosePeriod] =
    useState<PeriodOut | null>(null);
  const [pendingReopen, setPendingReopen] = useState<PeriodOut | null>(null);
  const [reopenReason, setReopenReason] = useState("");
  const [pendingCloseYear, setPendingCloseYear] =
    useState<FiscalYearOut | null>(null);
  const reopenTitleId = useId();
  const reopenReasonId = useId();

  const settingsQuery = useQuery(accountingSettingsQueryOptions());
  const yearsQuery = useQuery(fiscalYearsQueryOptions());

  const startMonth =
    startMonthOverride ??
    (settingsQuery.data
      ? String(settingsQuery.data.fiscal_year_start_month)
      : "4");
  const apCutoffDays =
    apDaysOverride ??
    (settingsQuery.data ? String(settingsQuery.data.ap_cutoff_days) : "5");
  const grniAccountId =
    grniOverride ??
    (settingsQuery.data ? (settingsQuery.data.grni_account_id ?? "") : "");
  const vatClearingAccountId =
    vatClearingOverride ??
    (settingsQuery.data
      ? (settingsQuery.data.vat_clearing_account_id ?? "")
      : "");
  const yearEndAccountId =
    yearEndOverride ??
    (settingsQuery.data
      ? (settingsQuery.data.year_end_clearing_account_id ?? "")
      : "");
  const paymentRunSun =
    paymentRunSunOverride ??
    (settingsQuery.data ? (settingsQuery.data.payment_run_sun ?? "") : "");
  const originatingSortCode =
    sortCodeOverride ??
    (settingsQuery.data
      ? (settingsQuery.data.originating_sort_code ?? "")
      : "");
  const originatingAccountNumber =
    originatingAccountOverride ??
    (settingsQuery.data
      ? (settingsQuery.data.originating_account_number ?? "")
      : "");

  const invalidateCalendar = () => {
    void queryClient.invalidateQueries({ queryKey: ["ledger", "fiscal-years"] });
    void queryClient.invalidateQueries({ queryKey: ["ledger", "periods"] });
    void queryClient.invalidateQueries({
      queryKey: ["ledger", "accounting-settings"],
    });
  };

  const saveSettings = useMutation({
    mutationFn: (input: AccountingSettingsUpdateInput) =>
      updateAccountingSettings(input),
    onSuccess: () => {
      invalidateCalendar();
      showToast("ACCOUNTING SETTINGS SAVED.");
      setSettingsError(null);
    },
    onError: (error) => {
      setSettingsError(
        apiErrorMessage(error, "THE SETTINGS COULD NOT BE SAVED."),
      );
    },
  });

  const generateYear = useMutation({
    mutationFn: () => createFiscalYear(Number(startMonth)),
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

  const onSaveSettings = () => {
    setSettingsError(null);
    const month = wholeNumber(startMonth);
    const days = wholeNumber(apCutoffDays);
    if (month === null || month < 1 || month > 12) {
      setSettingsError("FISCAL YEAR START MONTH MUST BE BETWEEN 1 AND 12.");
      return;
    }
    if (days === null) {
      setSettingsError("AP CUTOFF DAYS MUST BE ZERO OR MORE.");
      return;
    }
    if (paymentRunSun.trim().length > 10) {
      setSettingsError("PAYMENT RUN SUN MUST BE 10 CHARACTERS OR FEWER.");
      return;
    }
    if (originatingSortCode.trim().length > 20) {
      setSettingsError(
        "ORIGINATING SORT CODE MUST BE 20 CHARACTERS OR FEWER.",
      );
      return;
    }
    if (originatingAccountNumber.trim().length > 30) {
      setSettingsError(
        "ORIGINATING ACCOUNT NUMBER MUST BE 30 CHARACTERS OR FEWER.",
      );
      return;
    }
    saveSettings.mutate({
      fiscal_year_start_month: month,
      ap_cutoff_days: days,
      grni_account_id: grniAccountId || null,
      vat_clearing_account_id: vatClearingAccountId || null,
      year_end_clearing_account_id: yearEndAccountId || null,
      payment_run_sun: paymentRunSun.trim() || null,
      originating_sort_code: originatingSortCode.trim() || null,
      originating_account_number:
        originatingAccountNumber.trim() || null,
    });
  };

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

      <Panel aria-labelledby="settings-title">
        <PanelHead title="ACCOUNTING SETTINGS" id="settings-title" meta="COMPANY" />
        <PanelBody>
          {settingsQuery.isPending ? (
            <p className="cell-sub">LOADING SETTINGS ...</p>
          ) : settingsQuery.isError ? (
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                settingsQuery.error,
                "THE SETTINGS COULD NOT BE LOADED.",
              )}
              {isUnauthenticated(settingsQuery.error)
                ? " SIGN IN AND TRY AGAIN."
                : ""}
            </div>
          ) : (
            <>
              {settingsError ? (
                <div className="error-state" role="alert">
                  [!] {settingsError}
                </div>
              ) : null}
              <div className="form-grid">
                <Field
                  label="FISCAL YEAR START MONTH"
                  htmlFor="settings-start-month"
                  required
                  hint="APPLIES TO NEW FISCAL YEARS"
                >
                  <Select
                    id="settings-start-month"
                    value={startMonth}
                    disabled={!canEditSettings}
                    onChange={(event) =>
                      setStartMonthOverride(event.target.value)
                    }
                  >
                    {MONTHS.map((label, index) => (
                      <option key={label} value={index + 1}>
                        {index + 1} · {label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label="AP CUTOFF DAYS"
                  htmlFor="settings-ap-days"
                  required
                  hint="CALENDAR DAYS AFTER PERIOD END · ZERO OR MORE"
                >
                  <Input
                    id="settings-ap-days"
                    inputMode="numeric"
                    value={apCutoffDays}
                    disabled={!canEditSettings}
                    onChange={(event) =>
                      setApDaysOverride(event.target.value)
                    }
                  />
                </Field>
                <AccountLookupField
                  id="settings-grni-account"
                  label="GRNI ACCOUNT"
                  value={grniAccountId}
                  role="GRNI"
                  disabled={!canEditSettings}
                  placeholder="NO GRNI ACCOUNT"
                  hint="COMPANY-LEVEL ONLY · LIABILITY CONTROL ACCOUNT"
                  browseLabel="Browse GRNI account"
                  testId="settings-grni-account-display"
                  onChange={setGrniOverride}
                />
                <AccountLookupField
                  id="settings-vat-clearing-account"
                  label="VAT CLEARING ACCOUNT"
                  value={vatClearingAccountId}
                  role="VAT_CLEARING"
                  disabled={!canEditSettings}
                  placeholder="NO VAT CLEARING ACCOUNT"
                  hint="COMPANY-LEVEL ONLY · LIABILITY OR ASSET ACCOUNT"
                  browseLabel="Browse VAT clearing account"
                  testId="settings-vat-clearing-account-display"
                  onChange={setVatClearingOverride}
                />
                <AccountLookupField
                  id="settings-year-end-account"
                  label="YEAR-END CLEARING ACCOUNT"
                  value={yearEndAccountId}
                  role="YEAR_END_CLEARING"
                  disabled={!canEditSettings}
                  placeholder="NO YEAR-END CLEARING ACCOUNT"
                  hint="COMPANY-LEVEL ONLY · EQUITY ACCOUNT"
                  browseLabel="Browse year-end clearing account"
                  testId="settings-year-end-account-display"
                  onChange={setYearEndOverride}
                />
                <Field
                  label="PAYMENT RUN SUN"
                  htmlFor="settings-payment-run-sun"
                  hint="OPTIONAL · UP TO 10 CHARACTERS · USED BY PAYMENT RUNS"
                >
                  <Input
                    id="settings-payment-run-sun"
                    autoComplete="off"
                    maxLength={10}
                    value={paymentRunSun}
                    disabled={!canEditSettings}
                    onChange={(event) =>
                      setPaymentRunSunOverride(event.target.value)
                    }
                  />
                </Field>
                <Field
                  label="ORIGINATING SORT CODE"
                  htmlFor="settings-originating-sort-code"
                  hint="OPTIONAL · UP TO 20 CHARACTERS"
                >
                  <Input
                    id="settings-originating-sort-code"
                    autoComplete="off"
                    maxLength={20}
                    value={originatingSortCode}
                    disabled={!canEditSettings}
                    onChange={(event) =>
                      setSortCodeOverride(event.target.value)
                    }
                  />
                </Field>
                <Field
                  label="ORIGINATING ACCOUNT NUMBER"
                  htmlFor="settings-originating-account-number"
                  hint="OPTIONAL · UP TO 30 CHARACTERS"
                >
                  <Input
                    id="settings-originating-account-number"
                    autoComplete="off"
                    maxLength={30}
                    value={originatingAccountNumber}
                    disabled={!canEditSettings}
                    onChange={(event) =>
                      setOriginatingAccountOverride(event.target.value)
                    }
                  />
                </Field>
              </div>
              {canEditSettings ? (
                <div className="form-actions">
                  <Button
                    variant="primary"
                    disabled={saveSettings.isPending}
                    onClick={onSaveSettings}
                  >
                    {saveSettings.isPending
                      ? "[ SAVING ... ]"
                      : "[ SAVE SETTINGS ]"}
                  </Button>
                </div>
              ) : (
                <p className="cell-sub">
                  READ ONLY · accounting:settings:edit REQUIRED TO CHANGE.
                </p>
              )}
            </>
          )}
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
              setPendingClosePeriod(period);
            }}
            onReopenPeriod={(period) => {
              setActionError(null);
              setReopenReason("");
              setPendingReopen(period);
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
            ? `PERIOD ${pendingClosePeriod.period_number} · ${formatDate(pendingClosePeriod.start_date)} TO ${formatDate(pendingClosePeriod.end_date)}. ORDINARY POSTINGS TO THIS PERIOD ARE THEN REJECTED.`
            : undefined
        }
        confirmLabel="[ CLOSE PERIOD ]"
        busy={closePeriodMutation.isPending}
        error={actionError}
        onConfirm={() => {
          if (pendingClosePeriod) {
            closePeriodMutation.mutate(pendingClosePeriod);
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
                ? `PERIOD ${pendingReopen.period_number} · ${formatDate(pendingReopen.start_date)} TO ${formatDate(pendingReopen.end_date)}. THE REOPEN IS AUDITED WITH YOUR REASON.`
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
                  period: pendingReopen,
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
      render: (period) => String(period.period_number).padStart(2, "0"),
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
