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
      showToast("Accounting settings saved.");
      setSettingsError(null);
    },
    onError: (error) => {
      setSettingsError(
        apiErrorMessage(error, "The settings could not be saved."),
      );
    },
  });

  const onSaveSettings = () => {
    setSettingsError(null);
    const month = wholeNumber(startMonth);
    const days = wholeNumber(apCutoffDays);
    if (month === null || month < 1 || month > 12) {
      setSettingsError("Fiscal year start month must be between 1 and 12.");
      return;
    }
    if (days === null) {
      setSettingsError("AP cutoff days must be zero or more.");
      return;
    }
    if (paymentRunSun.trim().length > 10) {
      setSettingsError("Payment run SUN must be 10 characters or fewer.");
      return;
    }
    if (originatingSortCode.trim().length > 20) {
      setSettingsError(
        "Originating sort code must be 20 characters or fewer.",
      );
      return;
    }
    if (originatingAccountNumber.trim().length > 30) {
      setSettingsError(
        "Originating account number must be 30 characters or fewer.",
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
      <PanelHead title="Accounting settings" id="settings-title" meta="Company" />
      <PanelBody>
        {settingsQuery.isPending ? (
          <p className="cell-sub">Loading settings…</p>
        ) : settingsQuery.isError ? (
          <div className="error-state" role="alert">
            {apiErrorMessage(
              settingsQuery.error,
              "The settings could not be loaded.",
            )}
            {isUnauthenticated(settingsQuery.error)
              ? " Sign in and try again."
              : ""}
          </div>
        ) : (
          <>
            {settingsError ? (
              <div className="error-state" role="alert">
                {settingsError}
              </div>
            ) : null}
            <div className="form-grid">
              <Field
                label="Fiscal year start month"
                htmlFor="settings-start-month"
                required
                hint="Applies to new fiscal years"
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
                label="AP cutoff days"
                htmlFor="settings-ap-days"
                required
                hint="Calendar days after period end · Zero or more"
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
                label="GRNI account"
                value={grniAccountId}
                role="GRNI"
                disabled={!canEditSettings}
                placeholder="No GRNI account"
                hint="Company-level only · Liability control account"
                browseLabel="Browse GRNI account"
                testId="settings-grni-account-display"
                onChange={setGrniOverride}
              />
              <AccountLookupField
                id="settings-vat-clearing-account"
                label="VAT clearing account"
                value={vatClearingAccountId}
                role="VAT_CLEARING"
                disabled={!canEditSettings}
                placeholder="No VAT clearing account"
                hint="Company-level only · Liability or asset account"
                browseLabel="Browse VAT clearing account"
                testId="settings-vat-clearing-account-display"
                onChange={setVatClearingOverride}
              />
              <AccountLookupField
                id="settings-year-end-account"
                label="Year-end clearing account"
                value={yearEndAccountId}
                role="YEAR_END_CLEARING"
                disabled={!canEditSettings}
                placeholder="No year-end clearing account"
                hint="Company-level only · Equity account"
                browseLabel="Browse year-end clearing account"
                testId="settings-year-end-account-display"
                onChange={setYearEndOverride}
              />
              <Field
                label="Payment run SUN"
                htmlFor="settings-payment-run-sun"
                hint="Optional · Up to 10 characters · Used by payment runs"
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
                label="Originating sort code"
                htmlFor="settings-originating-sort-code"
                hint="Optional · Up to 20 characters"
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
                label="Originating account number"
                htmlFor="settings-originating-account-number"
                hint="Optional · Up to 30 characters"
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
                    ? "Saving…"
                    : "Save settings"}
                </Button>
              </div>
            ) : (
              <p className="cell-sub">
                Read only · accounting:settings:edit required to change.
              </p>
            )}
          </>
        )}
      </PanelBody>
    </Panel>
  );
}
