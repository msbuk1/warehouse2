import { useId, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Field } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import type { AccountOut, FiscalYearOut } from "@/features/ledger/api";
import { decimalEquals, fiscalYearLabel, sumDecimalStrings } from "@/features/ledger/format";
import {
  allAccountsQueryOptions,
  dimensionsQueryOptions,
  fiscalYearsQueryOptions,
} from "@/features/ledger/queries";
import { t } from "@/lib/labels";
import type {
  BudgetCopyInput,
  BudgetCreateInput,
  BudgetOut,
  BudgetPeriod,
  BudgetRowDimension,
  BudgetSpreadInput,
} from "./api";
import { PERIOD_COUNT, periodMonth, readAmount, rowKey, type DraftRow } from "./grid";
import { everyDimensionValueQueryOptions } from "./queries";

interface FormDialogProps {
  title: string;
  subtitle?: string;
  submitLabel: string;
  busy?: boolean;
  canSubmit?: boolean;
  error?: string | null;
  onSubmit: () => void;
  onClose: () => void;
  children: ReactNode;
}

/** Drawn only while it is open, so every opening starts with a clean form. */
export function FormDialog({
  title,
  subtitle,
  submitLabel,
  busy = false,
  canSubmit = true,
  error,
  onSubmit,
  onClose,
  children,
}: FormDialogProps) {
  const titleId = useId();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (canSubmit && !busy) onSubmit();
  };
  return (
    <Dialog open onClose={() => !busy && onClose()} aria-labelledby={titleId}>
      <form onSubmit={submit} noValidate>
        <div className="dialog-head">
          <div className="dialog-head-main">
            <h2 id={titleId} className="dialog-title">
              {title}
            </h2>
            {subtitle ? <p className="dialog-sub">{subtitle}</p> : null}
          </div>
          <IconButton label={t("common.close", "Close")} size="sm" disabled={busy} onClick={onClose}>
            <X aria-hidden="true" />
          </IconButton>
        </div>
        <div className="dialog-body">
          {error ? (
            <div className="error-state" role="alert">
              {error}
            </div>
          ) : null}
          {children}
        </div>
        <div className="dialog-foot">
          <Button onClick={onClose} disabled={busy}>
            {t("common.action-cancel", "Cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={busy || !canSubmit}>
            {busy ? t("common.working", "Working…") : submitLabel}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function FiscalYearSelect({
  id,
  years,
  value,
  onChange,
}: {
  id: string;
  years: FiscalYearOut[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">{t("budgets.choose-a-fiscal-year", "Choose a fiscal year")}</option>
      {years.map((year) => (
        <option key={year.id} value={year.id}>
          {fiscalYearLabel(year)}
        </option>
      ))}
    </Select>
  );
}

interface SubmitProps {
  busy: boolean;
  error: string | null;
  onClose: () => void;
}

export function NewBudgetDialog({
  busy,
  error,
  onSubmit,
  onClose,
}: SubmitProps & { onSubmit: (input: BudgetCreateInput) => void }) {
  const id = useId();
  const years = useQuery(fiscalYearsQueryOptions()).data;
  const [yearId, setYearId] = useState("");
  const [name, setName] = useState("");
  return (
    <FormDialog
      title={t("budgets.new-budget", "New budget")}
      subtitle={t(
        "budgets.new-budget-note",
        "Starts an empty draft. Nothing changes in the accounts.",
      )}
      submitLabel={t("budgets.create-draft", "Create draft")}
      busy={busy}
      canSubmit={yearId !== "" && name.trim() !== ""}
      error={error}
      onSubmit={() => onSubmit({ fiscal_year_id: yearId, name: name.trim() })}
      onClose={onClose}
    >
      <Field
        label={t("budgets.fiscal-year", "Fiscal year")}
        htmlFor={`${id}-year`}
        required
        hint={
          years?.length === 0
            ? t("budgets.no-fiscal-years", "There are no fiscal years yet. Generate one under Periods.")
            : undefined
        }
      >
        <FiscalYearSelect id={`${id}-year`} years={years ?? []} value={yearId} onChange={setYearId} />
      </Field>
      <Field label={t("common.name", "Name")} htmlFor={`${id}-name`} required>
        <Input
          id={`${id}-name`}
          value={name}
          maxLength={100}
          autoComplete="off"
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
    </FormDialog>
  );
}

const PERCENTAGE = /^\d{1,3}(\.\d{1,4})?$/;

export function CopyBudgetDialog({
  budget,
  busy,
  error,
  onSubmit,
  onClose,
}: SubmitProps & {
  budget: Pick<BudgetOut, "fiscal_year_id" | "name" | "version_number">;
  onSubmit: (input: BudgetCopyInput) => void;
}) {
  const id = useId();
  const years = useQuery(fiscalYearsQueryOptions()).data;
  const [yearId, setYearId] = useState(budget.fiscal_year_id);
  const [name, setName] = useState(budget.name);
  const [uplift, setUplift] = useState("");
  const text = uplift.trim();
  const unsigned = text.replace(/^[-+]/, "");
  const upliftValid =
    text === "" ||
    (PERCENTAGE.test(unsigned) && (!text.startsWith("-") || Number(unsigned) <= 100));
  return (
    <FormDialog
      title={t("budgets.copy-budget", "Copy budget")}
      subtitle={t("budgets.copy-note", "Copies {name}, version {version}, to a new draft.", {
        name: budget.name,
        version: budget.version_number,
      })}
      submitLabel={t("budgets.create-draft", "Create draft")}
      busy={busy}
      canSubmit={yearId !== "" && name.trim() !== "" && upliftValid}
      error={error}
      onSubmit={() =>
        onSubmit({
          fiscal_year_id: yearId,
          name: name.trim(),
          uplift_percentage: text === "" ? "0" : text.replace(/^\+/, ""),
        })
      }
      onClose={onClose}
    >
      <Field label={t("budgets.copy-to", "Copy to fiscal year")} htmlFor={`${id}-year`} required>
        <FiscalYearSelect id={`${id}-year`} years={years ?? []} value={yearId} onChange={setYearId} />
      </Field>
      <Field label={t("common.name", "Name")} htmlFor={`${id}-name`} required>
        <Input
          id={`${id}-name`}
          value={name}
          maxLength={100}
          autoComplete="off"
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <Field
        label={t("budgets.change-by", "Change every amount by %")}
        htmlFor={`${id}-uplift`}
        hint={t(
          "budgets.change-by-hint",
          "For example 3 for 3% more, or -5 for 5% less. Leave blank to copy as it is.",
        )}
        error={
          upliftValid
            ? undefined
            : t("budgets.change-by-error", "Enter a percentage of -100 or more, with up to 4 decimals.")
        }
      >
        <Input
          id={`${id}-uplift`}
          value={uplift}
          inputMode="text"
          autoComplete="off"
          onChange={(event) => setUplift(event.target.value)}
        />
      </Field>
    </FormDialog>
  );
}

export function AddAccountDialog({
  existingKeys,
  onAdd,
  onClose,
}: {
  existingKeys: ReadonlySet<string>;
  onAdd: (row: DraftRow) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [account, setAccount] = useState<AccountOut | null>(null);
  const [picking, setPicking] = useState(false);
  const [chosen, setChosen] = useState<Record<string, string>>({});

  const accountsQuery = useQuery(allAccountsQueryOptions({ isActive: true }));
  const accounts = useMemo(
    () =>
      (accountsQuery.data?.data ?? []).filter(
        (row) =>
          row.is_active &&
          !row.is_header &&
          !row.is_control &&
          (row.account_type === "REVENUE" || row.account_type === "EXPENSE"),
      ),
    [accountsQuery.data],
  );
  const dimensions = (useQuery(dimensionsQueryOptions()).data?.data ?? []).filter(
    (row) => row.is_active,
  );
  const valueQueries = useQueries({
    queries: dimensions.map((row) => everyDimensionValueQueryOptions(row.id)),
  });

  const rowDimensions: BudgetRowDimension[] = dimensions.flatMap((dimension, index) => {
    const value = valueQueries[index]?.data?.find((row) => row.id === chosen[dimension.id]);
    return value
      ? [
          {
            dimension_id: dimension.id,
            dimension_code: dimension.code,
            value_id: value.id,
            value_code: value.code,
            value_name: value.name,
          },
        ]
      : [];
  });
  const key = account ? rowKey(account.id, rowDimensions) : "";
  const duplicate = existingKeys.has(key);

  return (
    <>
      <FormDialog
        title={t("budgets.add-account", "Add account")}
        submitLabel={t("budgets.add-to-budget", "Add to budget")}
        canSubmit={account !== null && !duplicate}
        error={
          duplicate
            ? t("budgets.already-there", "This account is already in the budget with these dimensions.")
            : null
        }
        onSubmit={() => {
          if (!account) return;
          onAdd({
            key,
            accountId: account.id,
            accountCode: account.code,
            accountName: account.name,
            accountType: account.account_type,
            dimensions: rowDimensions,
            amounts: Array<string>(PERIOD_COUNT).fill(""),
          });
        }}
        onClose={onClose}
      >
        <div className="field">
          <label htmlFor={`${id}-account`}>
            {t("common.account", "Account")}
            <span className="required" aria-hidden="true">
              {" "}
              *
            </span>
          </label>
          <div className="lookup-control">
            <Input
              id={`${id}-account`}
              readOnly
              value={account ? `${account.code} · ${account.name}` : ""}
              placeholder={t("ledger.select-account", "Select account")}
              aria-describedby={`${id}-account-hint`}
              onClick={() => setPicking(true)}
            />
            <Button onClick={() => setPicking(true)}>{t("common.action-browse", "Browse")}</Button>
          </div>
          <p className="field-hint" id={`${id}-account-hint`}>
            {t("budgets.account-hint", "Income and expense accounts only.")}
          </p>
        </div>
        {dimensions.map((dimension, index) => (
          <Field
            key={dimension.id}
            label={dimension.name}
            htmlFor={`${id}-${dimension.code}`}
            hint={
              valueQueries[index]?.isError
                ? t("budgets.values-not-loaded", "The values could not be loaded.")
                : undefined
            }
          >
            <Select
              id={`${id}-${dimension.code}`}
              value={chosen[dimension.id] ?? ""}
              onChange={(event) => setChosen({ ...chosen, [dimension.id]: event.target.value })}
            >
              <option value="">{t("common.not-set", "Not set")}</option>
              {(valueQueries[index]?.data ?? [])
                .filter((value) => value.is_active)
                .map((value) => (
                  <option key={value.id} value={value.id}>
                    {value.code} · {value.name}
                  </option>
                ))}
            </Select>
          </Field>
        ))}
      </FormDialog>
      <EntityPicker
        open={picking}
        title={t("ledger.select-account", "Select account")}
        searchLabel={t("common.search-accounts", "Search accounts")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t("budgets.accounts-caption", "Active income and expense accounts.")}
        records={accounts}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={[
          { key: "code", header: t("common.code", "Code"), render: (row) => row.code },
          { key: "name", header: t("common.name", "Name"), render: (row) => row.name },
        ]}
        loading={accountsQuery.isPending}
        error={
          accountsQuery.isError
            ? t("common.the-chart-of-accounts-could-not-be", "The chart of accounts could not be loaded.")
            : undefined
        }
        onSelect={setAccount}
        onClose={() => setPicking(false)}
      />
    </>
  );
}

type FillMethod = BudgetSpreadInput["method"];

export function FillRowDialog({
  row,
  periods,
  unsaved,
  busy,
  error,
  onSubmit,
  onClose,
}: SubmitProps & {
  row: DraftRow;
  periods: BudgetPeriod[];
  unsaved: boolean;
  onSubmit: (input: BudgetSpreadInput) => void;
}) {
  const id = useId();
  const [method, setMethod] = useState<FillMethod>("EVEN");
  const [amountText, setAmountText] = useState("");
  const [percentages, setPercentages] = useState<string[]>(() => Array<string>(PERIOD_COUNT).fill(""));
  const [chosen, setChosen] = useState<number[]>([]);

  const amount = readAmount(amountText);
  const shares = percentages.map((text) => text.trim() || "0");
  const sharesValid = shares.every((text) => PERCENTAGE.test(text));
  const shareTotal = sharesValid ? sumDecimalStrings(shares) : null;
  const sharesComplete = shareTotal !== null && decimalEquals(shareTotal, "100");
  const ready =
    typeof amount === "string" &&
    (method === "EVEN" || (method === "PATTERN" ? sharesComplete : chosen.length > 0));

  return (
    <FormDialog
      title={t("budgets.fill-title", "Fill {account}", {
        account: `${row.accountCode} · ${row.accountName}`,
      })}
      subtitle={
        unsaved
          ? t(
              "budgets.fill-saves-changes",
              "Filling saves the budget, including the changes you have not saved yet.",
            )
          : t("budgets.fill-saves", "Filling saves the budget.")
      }
      submitLabel={t("budgets.fill-and-save", "Fill and save")}
      busy={busy}
      canSubmit={ready}
      error={error}
      onSubmit={() => {
        if (typeof amount !== "string") return;
        onSubmit({
          account_id: row.accountId,
          dimensions: row.dimensions.map(({ dimension_id, value_id }) => ({ dimension_id, value_id })),
          method,
          amount,
          ...(method === "PATTERN" ? { percentages: shares } : {}),
          ...(method === "REPEAT" ? { period_numbers: chosen } : {}),
        });
      }}
      onClose={onClose}
    >
      <div className="budget-method">
        <SegmentedControl
          label={t("budgets.how-to-fill", "How to fill")}
          value={method}
          onChange={(value) => setMethod(value as FillMethod)}
          options={[
            { value: "EVEN", label: t("budgets.spread-evenly", "Spread evenly") },
            { value: "PATTERN", label: t("budgets.spread-by-percent", "Spread by %") },
            { value: "REPEAT", label: t("budgets.repeat", "Repeat") },
          ]}
        />
      </div>
      <Field
        label={
          method === "REPEAT"
            ? t("budgets.amount-each-period", "Amount for each period")
            : t("budgets.amount-for-the-year", "Amount for the year")
        }
        htmlFor={`${id}-amount`}
        required
        error={
          amount === undefined
            ? t("budgets.amount-error", "Enter an amount with up to 2 decimals.")
            : undefined
        }
      >
        <Input
          id={`${id}-amount`}
          value={amountText}
          inputMode="decimal"
          autoComplete="off"
          onChange={(event) => setAmountText(event.target.value)}
        />
      </Field>
      {method === "PATTERN" ? (
        <fieldset className="budget-periods">
          <legend>{t("budgets.percent-for-each-period", "Percentage for each period")}</legend>
          {periods.map((period, index) => (
            <label key={period.period_id}>
              <span>{periodMonth(period)}</span>
              <Input
                value={percentages[index] ?? ""}
                inputMode="decimal"
                autoComplete="off"
                placeholder="0"
                aria-invalid={PERCENTAGE.test(shares[index] ?? "") ? undefined : true}
                onChange={(event) =>
                  setPercentages(
                    percentages.map((old, at) => (at === index ? event.target.value : old)),
                  )
                }
              />
            </label>
          ))}
          <p className="field-hint" role="status">
            {shareTotal === null
              ? t("budgets.percent-error", "Use numbers with up to 4 decimals.")
              : sharesComplete
                ? t("budgets.percent-complete", "Total 100%.")
                : t("budgets.percent-total", "Total {total}%. It must be 100%.", {
                    total: shareTotal,
                  })}
          </p>
        </fieldset>
      ) : null}
      {method === "REPEAT" ? (
        <fieldset className="budget-periods">
          <legend>{t("budgets.periods-to-fill", "Periods to fill")}</legend>
          {periods.map((period) => (
            <label key={period.period_id} className="check-row">
              <input
                type="checkbox"
                checked={chosen.includes(period.period_number)}
                onChange={(event) =>
                  setChosen(
                    event.target.checked
                      ? [...chosen, period.period_number]
                      : chosen.filter((number) => number !== period.period_number),
                  )
                }
              />
              <span>{periodMonth(period)}</span>
            </label>
          ))}
        </fieldset>
      ) : null}
    </FormDialog>
  );
}
