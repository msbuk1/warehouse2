import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import {
  updateAccountingSettings,
  type AccountingSettingsUpdateInput,
} from "./api";
import { AccountLookupField } from "./determination-pickers";
import { MONTHS } from "./constants";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { accountingSettingsQueryOptions } from "./queries";

export interface AccountingSettingsFormProps {
  canEditSettings: boolean;
}

function wholeNumber(value: string): number | null {
  const text = value.trim();
  if (!/^\d+$/.test(text)) {
    return null;
  }
  return Number(text);
}

export function AccountingSettingsForm({
  canEditSettings,
}: AccountingSettingsFormProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [startMonthOverride, setStartMonthOverride] = useState<string | null>(
    null,
  );
  const [apDaysOverride, setApDaysOverride] = useState<string | null>(null);
  const [grniOverride, setGrniOverride] = useState<string | null>(null);
  const [vatClearingOverride, setVatClearingOverride] =
    useState<string | null>(null);
  const [yearEndOverride, setYearEndOverride] = useState<string | null>(null);
  const [paymentRunSunOverride, setPaymentRunSunOverride] =
    useState<string | null>(null);
  const [sortCodeOverride, setSortCodeOverride] = useState<string | null>(null);
  const [originatingAccountOverride, setOriginatingAccountOverride] =
    useState<string | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  const settingsQuery = useQuery(accountingSettingsQueryOptions());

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

  return (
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
  );
}
