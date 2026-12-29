import {
  absDifferenceDecimal,
  decimalEquals,
  formatMoneyGBP,
  isPositiveDecimal,
  isValidUnsignedDecimal,
  isZeroDecimal,
  normalizeDecimal,
  sumDecimalStrings,
} from "./format";
import type {
  AccountOut,
  DimensionOut,
  TemplateLineInput,
  TemplateLineOut,
} from "./api";

import { t } from "@/lib/labels";

/**
 * Draft-line state and validation shared by the journal line editor.
 * Mirrors the journal entry screen exactly: at least two lines, one-sided
 * amounts, balanced to 2dp, postable accounts. All amounts stay decimal
 * strings — no floats anywhere.
 */
export interface DraftJournalLine {
  key: string;
  id?: string;
  accountId: string;
  accountCode?: string;
  accountName?: string;
  debit: string;
  credit: string;
  description: string;
  /** Explicit dimension choices, dimension_id -> value_id. */
  dimensions: Record<string, string>;
}

/**
 * Whether a dimension applies to a line on this account, mirroring the
 * journal entry screen: `ALL` always, `PL_ONLY` only for REVENUE/EXPENSE.
 * Applicability is capture/default scope only (DIM-03): it drives the `*`
 * prompt and picker visibility, an explicit value outside it is rejected
 * by the server, and a missing applicable dimension never blocks saving
 * or posting.
 */
export function isDimensionApplicable(
  dimension: Pick<DimensionOut, "required_for">,
  accountType: string | undefined,
): boolean {
  if (dimension.required_for === "ALL") {
    return true;
  }
  if (dimension.required_for === "PL_ONLY") {
    return accountType === "REVENUE" || accountType === "EXPENSE";
  }
  return false;
}

let lineCounter = 0;

export function blankDraftLine(): DraftJournalLine {
  lineCounter += 1;
  return {
    key: `draft-line-${lineCounter}`,
    accountId: "",
    debit: "",
    credit: "",
    description: "",
    dimensions: {},
  };
}

function editableAmount(value: string): string {
  const trimmed = value.trim();
  if (trimmed === "" || isZeroDecimal(trimmed)) {
    return "";
  }
  return normalizeDecimal(trimmed);
}

export function draftLinesFromTemplateLines(
  lines: TemplateLineOut[],
): DraftJournalLine[] {
  if (lines.length === 0) {
    return [blankDraftLine(), blankDraftLine()];
  }
  return [...lines]
    .sort((a, b) => a.line_number - b.line_number)
    .map((line) => {
      lineCounter += 1;
      return {
        key: line.id ?? `draft-line-${lineCounter}`,
        id: line.id,
        accountId: line.account_id,
        accountCode: line.account_code,
        accountName: line.account_name,
        debit: editableAmount(line.debit),
        credit: editableAmount(line.credit),
        description: line.description ?? "",
        dimensions: Object.fromEntries(
          (line.dimensions ?? [])
            .filter((entry) => entry.dimension_id && entry.value_id)
            .map((entry) => [entry.dimension_id, entry.value_id]),
        ),
      };
    });
}

export function toTemplateLineInputs(
  lines: DraftJournalLine[],
): TemplateLineInput[] {
  return lines.map((line) => {
    const dimensions = Object.entries(line.dimensions ?? {})
      .filter(([, valueId]) => Boolean(valueId))
      .map(([dimension_id, value_id]) => ({ dimension_id, value_id }));
    return {
      account_id: line.accountId,
      debit: normalizeDecimal(
        line.debit.trim() === "" ? "0" : line.debit.trim(),
      ),
      credit: normalizeDecimal(
        line.credit.trim() === "" ? "0" : line.credit.trim(),
      ),
      description: line.description.trim() || null,
      ...(dimensions.length > 0 ? { dimensions } : {}),
    };
  });
}

export interface LineSetCheck {
  label: string;
  value: string;
  ok: boolean;
}

export interface LineSetAssessment {
  totalDebit: string;
  totalCredit: string;
  isBalanced: boolean;
  checks: LineSetCheck[];
  canSubmit: boolean;
}

export function isValidLineAmount(value: string): boolean {
  return value.trim() === "" || isValidUnsignedDecimal(value.trim());
}

export function assessDraftLines(
  lines: DraftJournalLine[],
  accountById: ReadonlyMap<string, AccountOut>,
): LineSetAssessment {
  const amountsValid = lines.every(
    (line) => isValidLineAmount(line.debit) && isValidLineAmount(line.credit),
  );
  const everyLineOneSided = lines.every((line) => {
    const debit = line.debit.trim();
    const credit = line.credit.trim();
    return (
      (isPositiveDecimal(debit) &&
        (credit === "" || decimalEquals(credit, "0"))) ||
      (isPositiveDecimal(credit) &&
        (debit === "" || decimalEquals(debit, "0")))
    );
  });
  const accountsPostable = lines.every((line) => {
    if (!line.accountId) {
      return false;
    }
    const account = accountById.get(line.accountId);
    if (account) {
      return account.is_active && !account.is_header;
    }
    // Off the fetched page: trust the snapshot from the server and let the
    // server validate (system/header/control rejection is server-side).
    return Boolean(line.accountCode);
  });

  const totalDebit = sumDecimalStrings(
    lines.map((line) =>
      isValidLineAmount(line.debit) && line.debit.trim() !== ""
        ? line.debit.trim()
        : "0",
    ),
  );
  const totalCredit = sumDecimalStrings(
    lines.map((line) =>
      isValidLineAmount(line.credit) && line.credit.trim() !== ""
        ? line.credit.trim()
        : "0",
    ),
  );
  const isBalanced =
    lines.length >= 2 &&
    decimalEquals(totalDebit, totalCredit) &&
    isPositiveDecimal(normalizeDecimal(totalDebit));

  const checks: LineSetCheck[] = [
    {
      label: t("ledger.balanced", "Balanced"),
      value: isBalanced
        ? t("ledger.balanced", "Balanced")
        : t(
          "ledger.diff-total-debit",
          "Diff {totalDebit}",
          { totalDebit: formatMoneyGBP(absDifferenceDecimal(totalDebit, totalCredit)) },
        ),
      ok: isBalanced,
    },
    {
      label: t("ledger.two-or-more-lines", "Two or more lines"),
      value: String(lines.length).padStart(2, "0"),
      ok: lines.length >= 2,
    },
    {
      label: t("ledger.one-sided-lines", "One-sided lines"),
      value: everyLineOneSided ? t("common.yes", "Yes") : t("common.no", "No"),
      ok: everyLineOneSided,
    },
    {
      label: t("ledger.accounts-postable", "Accounts postable"),
      value: accountsPostable ? t("common.yes", "Yes") : t("common.no", "No"),
      ok: accountsPostable,
    },
    {
      label: t("ledger.amounts-valid", "Amounts valid"),
      value: amountsValid ? t("common.yes", "Yes") : t("common.no", "No"),
      ok: amountsValid,
    },
  ];

  return {
    totalDebit,
    totalCredit,
    isBalanced,
    checks,
    canSubmit: checks.every((check) => check.ok),
  };
}
