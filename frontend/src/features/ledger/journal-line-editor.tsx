import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Input } from "@/components/ui/input";
import type { AccountOut, TemplateLineOut } from "./api";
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
  isValidLineAmount,
  type DraftJournalLine,
} from "./journal-line-helpers";

/**
 * Shared editable journal-line set for templates, recurring schedules and
 * suggested-run edits. The journal entry screen keeps its own editor (its
 * behaviour is unchanged); this editor mirrors its validation exactly.
 * Draft state and checks live in journal-line-helpers.ts.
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
  caption = "Journal lines with account, description, debit and credit.",
}: JournalLineEditorProps) {
  const [pickerLineIndex, setPickerLineIndex] = useState<number | null>(null);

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

  const pickerColumns = [
    {
      key: "code",
      header: "CODE",
      render: (row: AccountOut) => <span className="sku">{row.code}</span>,
    },
    {
      key: "name",
      header: "NAME",
      render: (row: AccountOut) => row.name,
    },
    {
      key: "type",
      header: "TYPE",
      render: (row: AccountOut) => row.account_type,
    },
  ];

  return (
    <>
      <div className="table-scroll">
        <table className="data-table doc-table doc-edit-table">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              <th scope="col" className="col-account">
                ACCOUNT
              </th>
              <th scope="col">DESCRIPTION</th>
              <th scope="col" className="num col-debit">
                DEBIT
              </th>
              <th scope="col" className="num col-credit">
                CREDIT
              </th>
              <th scope="col" className="col-remove">
                LINE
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
                    ? "LOADING ..."
                    : "";
              return (
                <tr key={line.key}>
                  <td className="col-account">
                    <div className="lookup-control">
                      <Input
                        id={`${idPrefix}-${index}-account`}
                        aria-label={`Account for line ${index + 1}`}
                        readOnly
                        disabled={disabled}
                        value={accountLabel}
                        placeholder="SELECT ACCOUNT"
                        onClick={() => setPickerLineIndex(index)}
                      />
                      <Button
                        type="button"
                        size="sm"
                        disabled={disabled}
                        aria-label={`Browse account for line ${index + 1}`}
                        onClick={() => setPickerLineIndex(index)}
                      >
                        [ ... ]
                      </Button>
                    </div>
                  </td>
                  <td>
                    <Input
                      id={`${idPrefix}-${index}-description`}
                      aria-label={`Description for line ${index + 1}`}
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
                      aria-label={`Debit for line ${index + 1}`}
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
                      aria-label={`Credit for line ${index + 1}`}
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
                  <td className="col-remove">
                    <Button
                      type="button"
                      size="sm"
                      disabled={disabled || lines.length <= 1}
                      aria-label={`Remove line ${index + 1}`}
                      onClick={() =>
                        onChange(lines.filter((_, i) => i !== index))
                      }
                    >
                      [ X ]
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
            [ ADD LINE ]
          </Button>
        </div>
        <div className="doc-totals">
          <dl className="totals-list">
            <div className="totals-row">
              <dt>TOTAL DEBIT</dt>
              <dd>{formatMoneyGBP(assessment.totalDebit)}</dd>
            </div>
            <div className="totals-row">
              <dt>TOTAL CREDIT</dt>
              <dd>{formatMoneyGBP(assessment.totalCredit)}</dd>
            </div>
            <div className="totals-row is-total">
              <dt>DIFFERENCE</dt>
              <dd
                className={
                  assessment.isBalanced
                    ? "journal-balanced"
                    : "journal-unbalanced"
                }
              >
                {assessment.isBalanced
                  ? "[ BALANCED ]"
                  : `OUT OF BALANCE [ ${formatMoneyGBP(absDifferenceDecimal(assessment.totalDebit, assessment.totalCredit))} ]`}
              </dd>
            </div>
          </dl>
        </div>
      </div>

      <EntityPicker
        open={pickerLineIndex !== null}
        title="SELECT ACCOUNT"
        searchLabel="Search accounts"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Active accounts that can be posted to."
        records={postableAccounts}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={pickerColumns}
        loading={accountsLoading}
        error={
          accountsError
            ? "THE CHART OF ACCOUNTS COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={
          pickerLineIndex !== null && lines[pickerLineIndex]?.accountId
            ? [lines[pickerLineIndex].accountId]
            : []
        }
        emptyMessage="NO POSTABLE ACCOUNTS"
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
    </>
  );
}

/** Read-only snapshot of template/run lines (recurring template source). */
export function TemplateLinesReadOnly({
  lines,
  caption = "Template lines copied as a snapshot.",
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
        <table className="data-table doc-table">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              <th scope="col" className="col-account">
                ACCOUNT
              </th>
              <th scope="col">DESCRIPTION</th>
              <th scope="col" className="num col-debit">
                DEBIT
              </th>
              <th scope="col" className="num col-credit">
                CREDIT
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
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="doc-summary">
        <div className="doc-summary-left">
          <p className="doc-summary-note">
            SNAPSHOT · CHANGES TO THE TEMPLATE DO NOT CHANGE THIS SCHEDULE.
          </p>
        </div>
        <div className="doc-totals">
          <dl className="totals-list">
            <div className="totals-row">
              <dt>TOTAL DEBIT</dt>
              <dd>{formatMoneyGBP(totalDebit)}</dd>
            </div>
            <div className="totals-row">
              <dt>TOTAL CREDIT</dt>
              <dd>{formatMoneyGBP(totalCredit)}</dd>
            </div>
            <div className="totals-row is-total">
              <dt>DIFFERENCE</dt>
              <dd
                className={
                  isBalanced ? "journal-balanced" : "journal-unbalanced"
                }
              >
                {isBalanced
                  ? "[ BALANCED ]"
                  : `OUT OF BALANCE [ ${formatMoneyGBP(absDifferenceDecimal(totalDebit, totalCredit))} ]`}
              </dd>
            </div>
          </dl>
        </div>
      </div>
    </>
  );
}
