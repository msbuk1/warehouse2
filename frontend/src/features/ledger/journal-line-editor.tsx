import { useMemo, useState } from "react";

import { useQueries, useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Input } from "@/components/ui/input";
import type {
  AccountOut,
  DimensionValueOut,
  TemplateLineOut,
} from "./api";
import {
  absDifferenceDecimal,
  decimalEquals,
  formatMoneyGBP,
  isZeroDecimal,
  sumDecimalStrings,
} from "./format";
import {
  assessDraftLines,
  blankDraftLine,
  isDimensionApplicable,
  isValidLineAmount,
  type DraftJournalLine,
} from "./journal-line-helpers";
import {
  dimensionsQueryOptions,
  dimensionValuesQueryOptions,
} from "./queries";
import { t, tn } from "@/lib/labels";
import { DimensionLineModal } from "./dimension-line-modal";
import { countSetDimensions } from "./dimension-line-modal-utils";
import { sentenceCase } from "@/lib/wording";

/**
 * Shared editable journal-line set for templates, recurring schedules and
 * suggested-run edits. The journal entry screen keeps its own editor (its
 * behaviour is unchanged); this editor mirrors its validation exactly.
 * Draft state and checks live in journal-line-helpers.ts.
 *
 * Dimensions mirror the journal entry cell: a summary button per line
 * opens the shared pop-out editor (issue 46), where every dimension can
 * be set or cleared however many there are. A missing applicable
 * dimension never disables save here: templates and schedules do not
 * post, and applicability is capture/default scope only (DIM-03).
 * PL_ONLY rows are hidden on lines whose account is not P&L, and the
 * server still validates correctness and applicability of any selection
 * at save.
 */
export interface JournalLineEditorProps {
  lines: DraftJournalLine[];
  onChange: (lines: DraftJournalLine[]) => void;
  accounts: AccountOut[];
  accountsLoading?: boolean;
  accountsError?: boolean;
  /** Prefix for input ids, e.g. "template-line" -> template-line-0-debit. */
  idPrefix: string;
  disabled?: boolean;
  caption?: string;
}

export function JournalLineEditor({
  lines,
  onChange,
  accounts,
  accountsLoading = false,
  accountsError = false,
  idPrefix,
  disabled = false,
  caption = t(
    "ledger.journal-lines-with-account-description-debit-credit",
    "Journal lines with account, description, debit, credit and dimensions.",
  ),
}: JournalLineEditorProps) {
  const [pickerLineIndex, setPickerLineIndex] = useState<number | null>(null);
  const [dimensionsLineIndex, setDimensionsLineIndex] = useState<number | null>(
    null,
  );

  // Same registry load as the journal entry screen. A failed load behaves
  // like an empty registry (the server still validates on save).
  const dimensionsQuery = useQuery(dimensionsQueryOptions());
  const activeDimensions = useMemo(
    () =>
      (dimensionsQuery.data?.data ?? []).filter((row) => row.is_active),
    [dimensionsQuery.data?.data],
  );
  const dimensionValuesQueries = useQueries({
    queries: activeDimensions.map((dimension) =>
      dimensionValuesQueryOptions(dimension.id),
    ),
  });
  const dimensionValuesById = useMemo(() => {
    const map = new Map<string, DimensionValueOut[]>();
    activeDimensions.forEach((dimension, index) => {
      map.set(dimension.id, dimensionValuesQueries[index]?.data?.data ?? []);
    });
    return map;
  }, [activeDimensions, dimensionValuesQueries]);

  const accountById = useMemo(
    () => new Map(accounts.map((row) => [row.id, row])),
    [accounts],
  );
  const postableAccounts = useMemo(
    () => accounts.filter((row) => row.is_active && !row.is_header),
    [accounts],
  );
  const assessment = assessDraftLines(lines, accountById);

  const updateLine = (index: number, patch: Partial<DraftJournalLine>) => {
    onChange(
      lines.map((line, i) => (i === index ? { ...line, ...patch } : line)),
    );
  };

  const updateLineDimensions = (
    index: number,
    dimensions: Record<string, string>,
  ) => {
    onChange(
      lines.map((line, i) =>
        i === index ? { ...line, dimensions: { ...dimensions } } : line,
      ),
    );
  };

  // PL_ONLY dimensions only show on a P&L account (or before an account is
  // picked); the modal adds any already-valued row back so it can be
  // cleared. Same rule the journal entry screen applies.
  const dimensionsForAccount = (account: AccountOut | undefined) =>
    activeDimensions.filter(
      (dimension) =>
        dimension.required_for !== "PL_ONLY" ||
        account === undefined ||
        account.account_type === "REVENUE" ||
        account.account_type === "EXPENSE",
    );

  const dimensionSummary = (line: DraftJournalLine) => {
    const setCount = countSetDimensions(line.dimensions ?? {});
    if (setCount === 0) {
      return t("ledger.no-dimensions-set", "No dimensions set");
    }
    return tn("ledger.count-dimensions-set", setCount, { one: "{count} dimension set", other: "{count} dimensions set" });
  };

  const modalLine =
    dimensionsLineIndex !== null ? lines[dimensionsLineIndex] : undefined;
  const modalAccount = modalLine?.accountId
    ? accountById.get(modalLine.accountId)
    : undefined;
  const modalVisibleIds = new Set(
    dimensionsForAccount(modalAccount).map((dimension) => dimension.id),
  );
  const modalRows = [
    ...dimensionsForAccount(modalAccount),
    ...activeDimensions.filter(
      (dimension) =>
        !modalVisibleIds.has(dimension.id) &&
        Boolean(modalLine?.dimensions?.[dimension.id]),
    ),
  ];

  const pickerColumns = [
    {
      key: "code",
      header: t("common.code", "Code"),
      render: (row: AccountOut) => <span className="sku">{row.code}</span>,
    },
    {
      key: "name",
      header: t("common.name", "Name"),
      render: (row: AccountOut) => row.name,
    },
    {
      key: "type",
      header: t("common.type", "Type"),
      render: (row: AccountOut) => sentenceCase(row.account_type),
    },
  ];

  return (
    <>
      <div className="table-scroll">
        <table className="data-table doc-table doc-edit-table journal-lines-table">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              <th scope="col" className="col-account">
                {t("common.account", "Account")}
              </th>
              <th scope="col">{t("common.description", "Description")}</th>
              <th scope="col" className="num col-debit">
                {t("common.debit", "Debit")}
              </th>
              <th scope="col" className="num col-credit">
                {t("common.credit", "Credit")}
              </th>
              <th scope="col" className="col-dimensions">
                {t("common.dimensions", "Dimensions")}
              </th>
              <th scope="col" className="col-remove">
                {t("common.line", "Line")}
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line, index) => {
              const account = line.accountId
                ? accountById.get(line.accountId)
                : undefined;
              const accountLabel = account
                ? `${account.code} · ${account.name}`
                : line.accountId && line.accountCode
                  ? `${line.accountCode} · ${line.accountName ?? ""}`
                  : accountsLoading
                    ? t("common.loading-2", "Loading…")
                    : "";
              return (
                <tr key={line.key}>
                  <td className="col-account">
                    <div className="lookup-control">
                      <Input
                        id={`${idPrefix}-${index}-account`}
                        aria-label={t("ledger.account-for-line-index", "Account for line {index}", { index: index + 1 })}
                        readOnly
                        disabled={disabled}
                        value={accountLabel}
                        placeholder={t("ledger.select-account", "Select account")}
                        onClick={() => setPickerLineIndex(index)}
                      />
                      <Button
                        type="button"
                        size="sm"
                        disabled={disabled}
                        aria-label={t(
                          "ledger.browse-account-for-line-index",
                          "Browse account for line {index}",
                          { index: index + 1 },
                        )}
                        onClick={() => setPickerLineIndex(index)}
                      >
                        {t("common.action-browse", "Browse")}
                      </Button>
                    </div>
                  </td>
                  <td>
                    <Input
                      id={`${idPrefix}-${index}-description`}
                      aria-label={t("ledger.description-for-line-index", "Description for line {index}", { index: index + 1 })}
                      disabled={disabled}
                      value={line.description}
                      autoComplete="off"
                      onChange={(event) =>
                        updateLine(index, { description: event.target.value })
                      }
                    />
                  </td>
                  <td className="num">
                    <Input
                      id={`${idPrefix}-${index}-debit`}
                      aria-label={t("ledger.debit-for-line-index", "Debit for line {index}", { index: index + 1 })}
                      disabled={disabled}
                      inputMode="decimal"
                      style={{ textAlign: "right" }}
                      value={line.debit}
                      autoComplete="off"
                      placeholder="0.00"
                      aria-invalid={
                        !isValidLineAmount(line.debit) ? true : undefined
                      }
                      onChange={(event) =>
                        updateLine(index, { debit: event.target.value })
                      }
                    />
                  </td>
                  <td className="num">
                    <Input
                      id={`${idPrefix}-${index}-credit`}
                      aria-label={t("ledger.credit-for-line-index", "Credit for line {index}", { index: index + 1 })}
                      disabled={disabled}
                      inputMode="decimal"
                      style={{ textAlign: "right" }}
                      value={line.credit}
                      autoComplete="off"
                      placeholder="0.00"
                      aria-invalid={
                        !isValidLineAmount(line.credit) ? true : undefined
                      }
                      onChange={(event) =>
                        updateLine(index, { credit: event.target.value })
                      }
                    />
                  </td>
                  <td className="col-dimensions">
                    {activeDimensions.length === 0 ? (
                      "—"
                    ) : (
                      <div className="dimension-cell">
                        <Button
                          type="button"
                          size="sm"
                          disabled={disabled}
                          data-testid={`${idPrefix}-${index}-dimensions-button`}
                          aria-label={t(
                            "ledger.dimensions-for-line-index-line",
                            "Dimensions for line {index}: {line}",
                            { index: index + 1, line: dimensionSummary(line) },
                          )}
                          onClick={() => setDimensionsLineIndex(index)}
                        >
                          {dimensionSummary(line)}
                        </Button>
                        {dimensionsForAccount(account).map((dimension) => {
                          const values =
                            dimensionValuesById.get(dimension.id) ?? [];
                          const selectedId =
                            line.dimensions?.[dimension.id] ?? "";
                          const selectedValue = values.find(
                            (row) => row.id === selectedId,
                          );
                          return selectedValue ? (
                            <span
                              key={dimension.id}
                              className="cell-sub dimension-chip"
                              data-testid={`${idPrefix}-${index}-dimension-chip-${dimension.code}`}
                            >
                              {dimension.code}={selectedValue.code}
                            </span>
                          ) : null;
                        })}
                      </div>
                    )}
                  </td>
                  <td className="col-remove">
                    <Button
                      type="button"
                      size="sm"
                      disabled={disabled || lines.length <= 1}
                      aria-label={t("common.remove-line-index", "Remove line {index}", { index: index + 1 })}
                      onClick={() =>
                        onChange(lines.filter((_, i) => i !== index))
                      }
                    >
                      ×
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="doc-summary">
        <div className="doc-summary-left">
          <Button
            type="button"
            disabled={disabled}
            onClick={() => onChange([...lines, blankDraftLine()])}
          >
            {t("common.add-line", "Add line")}
          </Button>
        </div>
        <div className="doc-totals">
          <dl className="totals-list">
            <div className="totals-row">
              <dt>{t("ledger.total-debit", "Total debit")}</dt>
              <dd>{formatMoneyGBP(assessment.totalDebit)}</dd>
            </div>
            <div className="totals-row">
              <dt>{t("ledger.total-credit", "Total credit")}</dt>
              <dd>{formatMoneyGBP(assessment.totalCredit)}</dd>
            </div>
            <div className="totals-row is-total">
              <dt>{t("common.difference", "Difference")}</dt>
              <dd
                className={
                  assessment.isBalanced
                    ? "journal-balanced"
                    : "journal-unbalanced"
                }
              >
                {assessment.isBalanced
                  ? t("ledger.balanced", "Balanced")
                  : t(
                    "ledger.out-of-balance-total-debit",
                    "Out of balance {totalDebit}",
                    { totalDebit: formatMoneyGBP(absDifferenceDecimal(assessment.totalDebit, assessment.totalCredit)) },
                  )}
              </dd>
            </div>
          </dl>
        </div>
      </div>

      <EntityPicker
        open={pickerLineIndex !== null}
        title={t("ledger.select-account", "Select account")}
        searchLabel={t("common.search-accounts", "Search accounts")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t("ledger.active-accounts-that-can-be-posted-to", "Active accounts that can be posted to.")}
        records={postableAccounts}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={pickerColumns}
        loading={accountsLoading}
        error={
          accountsError
            ? t("common.the-chart-of-accounts-could-not-be", "The chart of accounts could not be loaded.")
            : undefined
        }
        addedKeys={
          pickerLineIndex !== null && lines[pickerLineIndex]?.accountId
            ? [lines[pickerLineIndex].accountId]
            : []
        }
        emptyMessage={t("ledger.no-postable-accounts", "No postable accounts")}
        onSelect={(row) => {
          if (pickerLineIndex !== null) {
            const line = lines[pickerLineIndex];
            if (line) {
              const previous = accountById.get(line.accountId);
              const previousName = previous?.name ?? line.accountName ?? "";
              const usesDefault =
                line.description === "" ||
                line.description === previousName;
              updateLine(pickerLineIndex, {
                accountId: row.id,
                accountCode: row.code,
                accountName: row.name,
                ...(usesDefault ? { description: row.name } : {}),
              });
            }
          }
          setPickerLineIndex(null);
        }}
        onClose={() => setPickerLineIndex(null)}
      />

      <DimensionLineModal
        open={dimensionsLineIndex !== null}
        idPrefix={`${idPrefix}-${dimensionsLineIndex ?? 0}`}
        lineNumber={(dimensionsLineIndex ?? 0) + 1}
        eyebrow={t(
          "ledger.line-dimensions-line-index",
          "Line {dimensionsLineIndex}",
          { dimensionsLineIndex: (dimensionsLineIndex ?? 0) + 1 },
        )}
        subtitle={
          modalAccount
            ? `${modalAccount.code} · ${modalAccount.name}`
            : modalLine?.accountCode
              ? `${modalLine.accountCode} · ${modalLine.accountName ?? ""}`
              : null
        }
        dimensions={modalRows}
        valuesById={dimensionValuesById}
        value={modalLine?.dimensions ?? {}}
        disabled={disabled}
        onClose={() => setDimensionsLineIndex(null)}
        onConfirm={(next) => {
          if (dimensionsLineIndex !== null) {
            updateLineDimensions(dimensionsLineIndex, next);
          }
          setDimensionsLineIndex(null);
        }}
        isRequired={(dimension) =>
          isDimensionApplicable(dimension, modalAccount?.account_type)
        }
        confirmTestId={`${idPrefix}-dimensions-confirm`}
      />
    </>
  );
}

/** Read-only snapshot of template/run lines (recurring template source). */
export function TemplateLinesReadOnly({
  lines,
  caption = t("ledger.template-lines-copied-as-a-snapshot", "Template lines copied as a snapshot."),
}: {
  lines: TemplateLineOut[];
  caption?: string;
}) {
  const totalDebit = sumDecimalStrings(lines.map((line) => line.debit));
  const totalCredit = sumDecimalStrings(lines.map((line) => line.credit));
  const isBalanced = decimalEquals(totalDebit, totalCredit);
  return (
    <>
      <div className="table-scroll">
        <table className="data-table doc-table journal-lines-table">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              <th scope="col" className="col-account">
                {t("common.account", "Account")}
              </th>
              <th scope="col">{t("common.description", "Description")}</th>
              <th scope="col" className="num col-debit">
                {t("common.debit", "Debit")}
              </th>
              <th scope="col" className="num col-credit">
                {t("common.credit", "Credit")}
              </th>
              <th scope="col" className="col-dimensions">
                {t("common.dimensions", "Dimensions")}
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line, index) => (
              <tr key={line.id ?? `${line.line_number}-${index}`}>
                <td className="col-account">
                  {line.account_code} · {line.account_name}
                </td>
                <td className="desc">{line.description ?? "—"}</td>
                <td className="num">
                  {isZeroDecimal(line.debit)
                    ? ""
                    : formatMoneyGBP(line.debit)}
                </td>
                <td className="num">
                  {isZeroDecimal(line.credit)
                    ? ""
                    : formatMoneyGBP(line.credit)}
                </td>
                <td className="col-dimensions">
                  {(line.dimensions ?? []).length > 0 ? (
                    <span className="dimension-list">
                      {(line.dimensions ?? []).map((entry) => (
                        <span
                          key={entry.dimension_id}
                          className="cell-sub"
                          data-testid={`template-line-${index}-dimension-${entry.dimension_code}`}
                        >
                          {entry.dimension_code}={entry.value_code}
                        </span>
                      ))}
                    </span>
                  ) : (
                    "—"
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="doc-summary">
        <div className="doc-summary-left">
          <p className="doc-summary-note">
            {t(
              "ledger.snapshot-changes-to-the-template-do-not",
              "Snapshot · Changes to the template do not change this schedule.",
            )}
          </p>
        </div>
        <div className="doc-totals">
          <dl className="totals-list">
            <div className="totals-row">
              <dt>{t("ledger.total-debit", "Total debit")}</dt>
              <dd>{formatMoneyGBP(totalDebit)}</dd>
            </div>
            <div className="totals-row">
              <dt>{t("ledger.total-credit", "Total credit")}</dt>
              <dd>{formatMoneyGBP(totalCredit)}</dd>
            </div>
            <div className="totals-row is-total">
              <dt>{t("common.difference", "Difference")}</dt>
              <dd
                className={
                  isBalanced ? "journal-balanced" : "journal-unbalanced"
                }
              >
                {isBalanced
                  ? t("ledger.balanced", "Balanced")
                  : t(
                    "ledger.out-of-balance-total-debit",
                    "Out of balance {totalDebit}",
                    { totalDebit: formatMoneyGBP(absDifferenceDecimal(totalDebit, totalCredit)) },
                  )}
              </dd>
            </div>
          </dl>
        </div>
      </div>
    </>
  );
}
