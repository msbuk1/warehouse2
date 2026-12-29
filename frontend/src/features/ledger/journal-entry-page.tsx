import { Fragment, useId, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { X } from "lucide-react";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog } from "@/components/ui/dialog";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Field } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusDot } from "@/components/ui/status-dot";
import { useToast } from "@/components/ui/toast";
import { duplicateLineAt } from "@/lib/copy-line";
import {
  createJournal,
  type AccountOut,
  type DimensionOut,
  type DimensionValueOut,
  type JournalTemplateOut,
} from "./api";
import { apiErrorMessage } from "./errors";
import {
  absDifferenceDecimal,
  decimalEquals,
  formatMoneyGBP,
  isPositiveDecimal,
  isValidUnsignedDecimal,
  normalizeDecimal,
  normalizeMoney2dp,
  sumDecimalStrings,
  todayISODate,
} from "./format";
import {
  accountsQueryOptions,
  dimensionsQueryOptions,
  dimensionValuesQueryOptions,
  journalTemplateQueryOptions,
  journalTemplatesQueryOptions,
} from "./queries";
import { t, tn } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

export interface JournalEntryPageProps {
  canPost: boolean;
}

interface DraftLine {
  key: string;
  accountId: string;
  debit: string;
  credit: string;
  description: string;
  /** Feature 06D: explicit dimension choices, dimension_id -> value_id. */
  dimensions: Record<string, string>;
}

let lineCounter = 0;

/** Fresh draft-line identity; every line key and every copy gets its own. */
function nextLineKey(): string {
  lineCounter += 1;
  return `line-${lineCounter}`;
}

function blankLine(): DraftLine {
  return {
    key: nextLineKey(),
    accountId: "",
    debit: "",
    credit: "",
    description: "",
    dimensions: {},
  };
}

interface DimensionLineHint {
  lineIndex: number;
  dimension: DimensionOut;
  message: string;
}

interface JournalCheck {
  label: string;
  value: string;
  ok: boolean;
}

export function JournalEntryPage({ canPost }: JournalEntryPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [documentDate, setDocumentDate] = useState(todayISODate());
  const [description, setDescription] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([blankLine(), blankLine()]);
  const [pickerLineIndex, setPickerLineIndex] = useState<number | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false);
  const [pendingTemplate, setPendingTemplate] =
    useState<JournalTemplateOut | null>(null);
  const [templateLoadPending, setTemplateLoadPending] = useState(false);
  // Issue 46: line dimensions open in a modal. The modal edits its own copy
  // of the line's dimension choices and only Confirm writes that copy back,
  // so Cancel and Escape leave the line — and the unsaved-changes flag —
  // exactly as they were.
  const [dimensionsLineIndex, setDimensionsLineIndex] = useState<number | null>(
    null,
  );
  const [modalDimensions, setModalDimensions] = useState<
    Record<string, string>
  >({});
  const modalFirstSelectRef = useRef<HTMLSelectElement | null>(null);
  const dimensionsTitleId = useId();

  const accountsQuery = useQuery(accountsQueryOptions({ pageSize: 100 }));
  const allAccounts = useMemo(
    () => accountsQuery.data?.data ?? [],
    [accountsQuery.data?.data],
  );
  const postableAccounts = useMemo(
    () => allAccounts.filter((row) => row.is_active && !row.is_header),
    [allAccounts],
  );
  const accountById = useMemo(
    () => new Map(allAccounts.map((row) => [row.id, row])),
    [allAccounts],
  );

  const templatesQuery = useQuery({
    ...journalTemplatesQueryOptions(),
    enabled: canPost,
  });
  const activeTemplates = useMemo(
    () => (templatesQuery.data?.data ?? []).filter((row) => row.is_active),
    [templatesQuery.data?.data],
  );

  // Feature 06D: manual journals capture dimensions explicitly on the line
  // (source LINE), so no resolve call is needed here. A failed registry
  // load behaves like an empty registry (the server still validates).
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

  // DIM-03: required_for is applicability scope only. Applicable
  // dimensions are prompted (`*`) and default-filled by the server, but a
  // missing applicable dimension never blocks posting; an explicit PL_ONLY
  // value outside its applicability is rejected by the server (422), so
  // the picker below hides PL_ONLY selects on non-P&L lines.
  const isDimensionApplicable = (
    dimension: DimensionOut,
    account: AccountOut | undefined,
  ) => {
    if (dimension.required_for === "ALL") {
      return true;
    }
    if (dimension.required_for === "PL_ONLY") {
      return (
        account?.account_type === "REVENUE" ||
        account?.account_type === "EXPENSE"
      );
    }
    return false;
  };

  // The dimensions offered on one line: PL_ONLY dimensions only show on a
  // P&L account (or before an account is picked) — the same rule the old
  // inline selects used, shared by the summary cell and the modal.
  const dimensionsForAccount = (account: AccountOut | undefined) =>
    activeDimensions.filter(
      (dimension) =>
        dimension.required_for !== "PL_ONLY" ||
        account === undefined ||
        account.account_type === "REVENUE" ||
        account.account_type === "EXPENSE",
    );

  // Short summary on the line: how many dimensions hold a value (issue 46).
  const dimensionSummary = (line: DraftLine) => {
    const setCount = Object.values(line.dimensions).filter(Boolean).length;
    if (setCount === 0) {
      return t("ledger.no-dimensions-set", "No dimensions set");
    }
    return tn("ledger.count-dimensions-set", setCount, { one: "{count} dimension set", other: "{count} dimensions set" });
  };

  const dimensionHints: DimensionLineHint[] = [];
  lines.forEach((line, lineIndex) => {
    const account = line.accountId
      ? accountById.get(line.accountId)
      : undefined;
    for (const dimension of activeDimensions) {
      if (
        isDimensionApplicable(dimension, account) &&
        !line.dimensions[dimension.id]
      ) {
        dimensionHints.push({
          lineIndex,
          dimension,
          message: t(
            "ledger.line-line-index-dimension-dimension2-applies-here-but",
            "Line {lineIndex}: {dimension} ({dimension2}) applies here but is not set; the dimension default will be used where configured.",
            { lineIndex: lineIndex + 1, dimension: dimension.code, dimension2: dimension.name },
          ),
        });
      }
    }
  });

  const validAmount = (value: string) =>
    value.trim() === "" || isValidUnsignedDecimal(value.trim());
  const amountsValid = lines.every(
    (line) => validAmount(line.debit) && validAmount(line.credit),
  );
  const everyLineOneSided = lines.every((line) => {
    const debit = line.debit.trim();
    const credit = line.credit.trim();
    return (
      (isPositiveDecimal(debit) && (credit === "" || decimalEquals(credit, "0"))) ||
      (isPositiveDecimal(credit) && (debit === "" || decimalEquals(debit, "0")))
    );
  });
  const accountsPostable = lines.every((line) => {
    if (!line.accountId) {
      return false;
    }
    const account = accountById.get(line.accountId);
    return Boolean(account && account.is_active && !account.is_header);
  });

  const totalDebit = sumDecimalStrings(
    lines.map((line) =>
      validAmount(line.debit) && line.debit.trim() !== "" ? line.debit.trim() : "0",
    ),
  );
  const totalCredit = sumDecimalStrings(
    lines.map((line) =>
      validAmount(line.credit) && line.credit.trim() !== "" ? line.credit.trim() : "0",
    ),
  );
  const isBalanced =
    lines.length >= 2 &&
    decimalEquals(totalDebit, totalCredit) &&
    isPositiveDecimal(normalizeDecimal(totalDebit));

  const checks: JournalCheck[] = [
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
  const canSubmit = checks.every((check) => check.ok) && canPost;

  const updateLine = (index: number, patch: Partial<DraftLine>) => {
    setLines((current) =>
      current.map((line, i) => (i === index ? { ...line, ...patch } : line)),
    );
  };

  // Issue 63: copy a line through the shared behaviour — the duplicate lands
  // straight after the original, carries every value (amounts, description,
  // dimensions) and takes a fresh line key. From there it is an ordinary
  // draft: same validation, same permission to post, same unsaved-changes
  // flag, ready to edit before the journal is posted.
  const copyLine = (index: number) => {
    setLines((current) =>
      duplicateLineAt(current, index, (line) => ({
        ...line,
        key: nextLineKey(),
        dimensions: { ...line.dimensions },
      })),
    );
  };

  // Pristine means exactly the initial blank set: two lines with every
  // field empty and no dimension chosen. Anything else needs confirmation
  // before a template replaces the lines (the journal-level description is
  // never replaced, so it does not count here).
  const linesArePristine =
    lines.length === 2 &&
    lines.every(
      (line) =>
        line.accountId === "" &&
        line.debit.trim() === "" &&
        line.credit.trim() === "" &&
        line.description.trim() === "" &&
        !Object.values(line.dimensions).some(Boolean),
    );

  const applyTemplateLines = (template: JournalTemplateOut) => {
    const templateLines = [...template.lines].sort(
      (a, b) => a.line_number - b.line_number,
    );
    if (templateLines.length === 0) {
      setLines([blankLine(), blankLine()]);
      return;
    }
    // Template dimensions carry over as the line's explicit choices
    // (dimension_id -> value_id); a missing applicable dimension does not
    // block posting (the server fills the dimension default where
    // configured), and a misplaced PL_ONLY value is rejected by the server.
    setLines(
      templateLines.map((line) => {
        const account = accountById.get(line.account_id);
        return {
          ...blankLine(),
          accountId: line.account_id,
          debit: normalizeMoney2dp(line.debit),
          credit: normalizeMoney2dp(line.credit),
          description:
            line.description && line.description.trim() !== ""
              ? line.description
              : (account?.name ?? line.account_name ?? ""),
          dimensions: Object.fromEntries(
            (line.dimensions ?? [])
              .filter((entry) => entry.dimension_id && entry.value_id)
              .map((entry) => [entry.dimension_id, entry.value_id]),
          ),
        };
      }),
    );
    window.requestAnimationFrame(() => {
      document.getElementById("journal-line-0-account")?.focus();
    });
  };

  const loadTemplate = async (templateRow: JournalTemplateOut) => {
    setTemplateLoadPending(true);
    setFormError(null);
    try {
      const template = await queryClient.fetchQuery(
        journalTemplateQueryOptions(templateRow.id),
      );
      applyTemplateLines(template);
    } catch (error) {
      setFormError(
        apiErrorMessage(error, t("ledger.the-template-could-not-be-loaded", "The template could not be loaded.")),
      );
    } finally {
      setTemplateLoadPending(false);
      setPendingTemplate(null);
    }
  };

  const handleTemplateSelect = (row: JournalTemplateOut) => {
    if (linesArePristine) {
      void loadTemplate(row);
    } else {
      setPendingTemplate(row);
    }
  };

  const save = useMutation({
    mutationFn: () =>
      createJournal({
        document_date: documentDate,
        description: description.trim() || null,
        lines: lines.map((line) => {
          const lineDimensions = Object.entries(line.dimensions).filter(
            ([, valueId]) => Boolean(valueId),
          ).map(([dimension_id, value_id]) => ({ dimension_id, value_id }));
          return {
            account_id: line.accountId,
            debit: normalizeDecimal(
              line.debit.trim() === "" ? "0" : line.debit.trim(),
            ),
            credit: normalizeDecimal(
              line.credit.trim() === "" ? "0" : line.credit.trim(),
            ),
            description: line.description.trim() || null,
            ...(lineDimensions.length > 0
              ? { dimensions: lineDimensions }
              : {}),
          };
        }),
      }),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ["ledger", "journals"] });
      void queryClient.invalidateQueries({ queryKey: ["ledger", "journal"] });
      showToast(t("ledger.journal-posted", "Journal posted."));
      void navigate({
        to: "/finance/journals/$journalId",
        params: { journalId: created.id },
      });
    },
    onError: (error) => {
      setFormError(
        apiErrorMessage(error, t("ledger.the-journal-could-not-be-posted", "The journal could not be posted.")),
      );
    },
  });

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

  const templatePickerColumns = [
    {
      key: "name",
      header: t("ledger.template", "Template"),
      render: (row: JournalTemplateOut) => row.name,
    },
    {
      key: "description",
      header: t("common.description", "Description"),
      render: (row: JournalTemplateOut) => row.description ?? "—",
    },
    {
      key: "lines",
      header: t("common.lines", "Lines"),
      numeric: true,
      render: (row: JournalTemplateOut) => String(row.lines.length),
    },
  ];

  const isDirty =
    description.trim() !== "" ||
    lines.some(
      (line) =>
        line.accountId !== "" ||
        line.debit.trim() !== "" ||
        line.credit.trim() !== "" ||
        line.description.trim() !== "" ||
        Object.values(line.dimensions).some(Boolean),
    );

  // Issue 46: open with a copy of the line's choices; only Confirm writes
  // the copy back, so Cancel and Escape discard every modal edit.
  const openDimensionModal = (index: number) => {
    const line = lines[index];
    if (!line) {
      return;
    }
    setModalDimensions({ ...line.dimensions });
    setDimensionsLineIndex(index);
  };

  const closeDimensionModal = () => {
    setDimensionsLineIndex(null);
    setModalDimensions({});
  };

  const confirmDimensionModal = () => {
    if (dimensionsLineIndex !== null) {
      updateLine(dimensionsLineIndex, { dimensions: { ...modalDimensions } });
    }
    closeDimensionModal();
  };

  const modalLine =
    dimensionsLineIndex !== null ? lines[dimensionsLineIndex] : undefined;
  const modalAccount = modalLine?.accountId
    ? accountById.get(modalLine.accountId)
    : undefined;
  const modalVisibleIds = new Set(
    dimensionsForAccount(modalAccount).map((dimension) => dimension.id),
  );
  // The modal lists the dimensions that apply to this line plus any that
  // already hold a value, so a misplaced choice stays visible and can be
  // cleared instead of silently disappearing on confirm.
  const modalRows = [
    ...dimensionsForAccount(modalAccount),
    ...activeDimensions.filter(
      (dimension) =>
        !modalVisibleIds.has(dimension.id) &&
        Boolean(modalDimensions[dimension.id]),
    ),
  ];

  return (
    <>
      <PageHeader
        documentRail
        title={t("ledger.new-journal", "New journal")}
        subtitle={t("ledger.posts-on-entry-there-is-no-draft", "Posts on entry · There is no draft state")}
        breadcrumbs={[
          { label: t("ledger.finance", "Finance") },
          { label: t("ledger.journals", "Journals"), to: "/finance/journals" },
          { label: t("ledger.new-journal", "New journal") },
        ]}
        unsaved={isDirty}
        actions={
          <Link className="btn" to="/finance/journals">
            {t("common.cancel", "Cancel")}
          </Link>
        }
      />
      {formError ? (
        <div className="error-state" role="alert">
          {formError}
        </div>
      ) : null}
      {!canPost ? (
        <div className="error-state" role="alert">
          {t(
            "ledger.accounting-journal-post-is-required-to-post",
            "accounting:journal:post is required to post a journal.",
          )}
        </div>
      ) : null}
      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="journal-entry-meta-title">
            <PanelHead title={t("common.journal", "Journal")} id="journal-entry-meta-title" meta={t("common.entry", "Entry")} />
            <div className="doc-meta-grid">
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("common.document-date", "Document date")}</span>
                <Input
                  id="journal-document-date"
                  type="date"
                  aria-label={t("common.document-date", "Document date")}
                  value={documentDate}
                  onChange={(event) => setDocumentDate(event.target.value)}
                />
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("common.accounting-date", "Accounting date")}</span>
                <span className="doc-meta-value is-dim">
                  {t("ledger.resolved-by-the-server", "Resolved by the server")}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("common.description", "Description")}</span>
                <Input
                  id="journal-description"
                  aria-label={t("ledger.journal-description", "Journal description")}
                  value={description}
                  autoComplete="off"
                  placeholder={t("ledger.e-g-month-end-accrual", "e.g. Month end accrual")}
                  onChange={(event) => setDescription(event.target.value)}
                />
              </div>
            </div>
          </Panel>

          <Panel aria-labelledby="journal-entry-lines-title">
            <PanelHead
              title={t("common.lines", "Lines")}
              id="journal-entry-lines-title"
              meta={t("common.count-lines", "{count} lines", { count: String(lines.length).padStart(2, "0") })}
              actions={
                canPost ? (
                  <Button
                    type="button"
                    disabled={templateLoadPending}
                    onClick={() => setTemplatePickerOpen(true)}
                  >
                    {t("ledger.load-template", "Load template")}
                  </Button>
                ) : undefined
              }
            />
            <div className="table-scroll">
              <table className="data-table doc-table doc-edit-table journal-lines-table">
                <caption className="sr-only">
                  {t(
                    "ledger.journal-lines-with-account-description-debit-credit",
                    "Journal lines with account, description, debit, credit and dimensions.",
                  )}
                </caption>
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
                    return (
                      <tr key={line.key}>
                        <td className="col-account">
                          <div className="lookup-control">
                            <Input
                              id={`journal-line-${index}-account`}
                              aria-label={t("ledger.account-for-line-index", "Account for line {index}", { index: index + 1 })}
                              readOnly
                              value={
                                account
                                  ? `${account.code} · ${account.name}`
                                  : accountsQuery.isPending
                                    ? "Loading…"
                                    : ""
                              }
                              placeholder={t("ledger.select-account", "Select account")}
                              onClick={() => setPickerLineIndex(index)}
                            />
                            <Button
                              type="button"
                              size="sm"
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
                            id={`journal-line-${index}-description`}
                            aria-label={t("ledger.description-for-line-index", "Description for line {index}", { index: index + 1 })}
                            value={line.description}
                            autoComplete="off"
                            onChange={(event) =>
                              updateLine(index, {
                                description: event.target.value,
                              })
                            }
                          />
                        </td>
                        <td className="num">
                          <Input
                            id={`journal-line-${index}-debit`}
                            aria-label={t("ledger.debit-for-line-index", "Debit for line {index}", { index: index + 1 })}
                            inputMode="decimal"
                            style={{ textAlign: "right" }}
                            value={line.debit}
                            autoComplete="off"
                            placeholder="0.00"
                            aria-invalid={
                              !validAmount(line.debit) ? true : undefined
                            }
                            onChange={(event) =>
                              updateLine(index, { debit: event.target.value })
                            }
                          />
                        </td>
                        <td className="num">
                          <Input
                            id={`journal-line-${index}-credit`}
                            aria-label={t("ledger.credit-for-line-index", "Credit for line {index}", { index: index + 1 })}
                            inputMode="decimal"
                            style={{ textAlign: "right" }}
                            value={line.credit}
                            autoComplete="off"
                            placeholder="0.00"
                            aria-invalid={
                              !validAmount(line.credit) ? true : undefined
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
                                data-testid={`journal-line-${index}-dimensions-button`}
                                aria-label={t(
                                  "ledger.dimensions-for-line-index-line",
                                  "Dimensions for line {index}: {line}",
                                  { index: index + 1, line: dimensionSummary(line) },
                                )}
                                onClick={() => openDimensionModal(index)}
                              >
                                {dimensionSummary(line)}
                              </Button>
                              {dimensionsForAccount(account).map(
                                (dimension) => {
                                  const values =
                                    dimensionValuesById.get(dimension.id) ??
                                    [];
                                  const selectedId =
                                    line.dimensions[dimension.id] ?? "";
                                  const selectedValue = values.find(
                                    (row) => row.id === selectedId,
                                  );
                                  const hintHere = dimensionHints.find(
                                    (entry) =>
                                      entry.lineIndex === index &&
                                      entry.dimension.id === dimension.id,
                                  );
                                  return (
                                    <Fragment key={dimension.id}>
                                      {selectedValue ? (
                                        <span
                                          className="cell-sub dimension-chip"
                                          data-testid={`journal-line-${index}-dimension-chip-${dimension.code}`}
                                        >
                                          {dimension.code}={selectedValue.code}
                                        </span>
                                      ) : null}
                                      {hintHere ? (
                                        <span className="cell-sub dimension-hint">
                                          {hintHere.message}
                                        </span>
                                      ) : null}
                                    </Fragment>
                                  );
                                },
                              )}
                            </div>
                          )}
                        </td>
                        <td className="col-remove">
                          <span className="row-actions">
                            <Button
                              type="button"
                              size="sm"
                              data-testid={`journal-line-${index}-copy`}
                              aria-label={t("common.copy-line-index", "Copy line {index}", { index: index + 1 })}
                              onClick={() => copyLine(index)}
                            >
                              {t("common.action-copy", "Copy")}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              aria-label={t("common.remove-line-index", "Remove line {index}", { index: index + 1 })}
                              disabled={lines.length <= 1}
                              onClick={() =>
                                setLines((current) =>
                                  current.filter((_, i) => i !== index),
                                )
                              }
                            >
                              ×
                            </Button>
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {dimensionHints.length > 0 ? (
              <div
                className="error-state"
                role="note"
                data-testid="journal-dimension-hints"
              >
                {dimensionHints.map((entry) => entry.message).join(" ")}
              </div>
            ) : null}
            <div className="doc-summary">
              <div className="doc-summary-left">
                <Button
                  type="button"
                  onClick={() => setLines((current) => [...current, blankLine()])}
                >
                  {t("common.add-line", "Add line")}
                </Button>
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
          </Panel>
        </div>

        <aside className="rail" aria-label={t("ledger.journal-checks", "Journal checks")}>
          <Panel aria-labelledby="journal-entry-checks-title">
            <PanelHead
              title={t("common.checks", "Checks")}
              id="journal-entry-checks-title"
              meta={t("common.before-posting", "Before posting")}
            />
            <PanelBody>
              <ul className="checks-list">
                {checks.map((check) => (
                  <li
                    key={check.label}
                    className={check.ok ? "check-ok" : "check-warn"}
                  >
                    <StatusDot tone={check.ok ? "bright" : "faint"} />
                    <span className="check-label">{check.label}</span>
                    <span className="check-value">{check.value}</span>
                  </li>
                ))}
              </ul>
              <p className="checks-note">
                {t(
                  "ledger.a-journal-posts-on-entry-there-is",
                  "A journal posts on entry. There is no draft state.",
                )}
              </p>
            </PanelBody>
            <PanelFoot>
              <Button
                variant="primary"
                className="btn-block"
                disabled={!canSubmit || save.isPending}
                onClick={() => {
                  setFormError(null);
                  save.mutate();
                }}
              >
                {save.isPending ? t("common.action-posting", "Posting…") : t("ledger.action-post", "Post")}
              </Button>
            </PanelFoot>
          </Panel>
        </aside>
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
        loading={accountsQuery.isPending}
        error={
          accountsQuery.isError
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
              const previousName = line.accountId
                ? (accountById.get(line.accountId)?.name ?? "")
                : "";
              // Default the description to the picked account's name while
              // it is empty or still shows the previous account's default;
              // never overwrite text the user typed themselves.
              const usesDefault =
                line.description === "" || line.description === previousName;
              // DIM-03: PL_ONLY picks cannot sit on a non-P&L account (the
              // server rejects them), so switching to a balance-sheet
              // account clears any PL_ONLY dimension chosen for this line.
              const pickedIsPl =
                row.account_type === "REVENUE" ||
                row.account_type === "EXPENSE";
              const keptDimensions = pickedIsPl
                ? line.dimensions
                : Object.fromEntries(
                    Object.entries(line.dimensions).filter(([dimensionId]) => {
                      const dimension = activeDimensions.find(
                        (row2) => row2.id === dimensionId,
                      );
                      return dimension?.required_for !== "PL_ONLY";
                    }),
                  );
              updateLine(pickerLineIndex, {
                accountId: row.id,
                dimensions: keptDimensions,
                ...(usesDefault ? { description: row.name } : {}),
              });
            }
          }
          setPickerLineIndex(null);
        }}
        onClose={() => setPickerLineIndex(null)}
      />

      <EntityPicker
        open={templatePickerOpen}
        title={t("ledger.select-template", "Select template")}
        searchLabel={t("ledger.search-templates", "Search templates")}
        searchPlaceholder={t("ledger.search-name-or-description", "Search name or description")}
        caption={t(
          "ledger.active-journal-templates-that-can-prefill-a",
          "Active journal templates that can prefill a manual journal.",
        )}
        records={activeTemplates}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.name} ${row.description ?? ""}`}
        columns={templatePickerColumns}
        loading={templatesQuery.isPending}
        error={
          templatesQuery.isError
            ? t("ledger.the-templates-could-not-be-loaded", "The templates could not be loaded.")
            : undefined
        }
        emptyMessage={t("ledger.no-active-templates", "No active templates")}
        onSelect={handleTemplateSelect}
        onClose={() => setTemplatePickerOpen(false)}
      />

      <Dialog
        open={dimensionsLineIndex !== null}
        onClose={closeDimensionModal}
        aria-labelledby={dimensionsTitleId}
        initialFocusRef={modalFirstSelectRef}
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">
              {dimensionsLineIndex !== null
                ? t(
                  "ledger.line-dimensions-line-index",
                  "Line {dimensionsLineIndex}",
                  { dimensionsLineIndex: dimensionsLineIndex + 1 },
                )
                : ""}
            </span>
            <h2 id={dimensionsTitleId} className="dialog-title">
              {t("common.dimensions", "Dimensions")}
            </h2>
            <p className="dialog-sub">
              {modalAccount ? `${modalAccount.code} · ${modalAccount.name} · ` : ""}
              {t(
                "ledger.set-or-clear-the-dimensions-for-this",
                "Set or clear the dimensions for this line. Confirm keeps your changes; Cancel leaves the line as it was.",
              )}
            </p>
          </div>
          <IconButton
            label={t("ledger.close-dimensions", "Close dimensions")}
            size="sm"
            onClick={closeDimensionModal}
          >
            <X aria-hidden="true" />
          </IconButton>
        </div>
        <div className="dialog-body">
          {modalRows.length === 0 ? (
            <p className="dialog-sub">
              {activeDimensions.length === 0
                ? t("ledger.no-dimensions-are-set-up-yet", "No dimensions are set up yet.")
                : t("ledger.no-dimensions-apply-to-this-line", "No dimensions apply to this line.")}
            </p>
          ) : (
            modalRows.map((dimension, rowIndex) => {
              const values = dimensionValuesById.get(dimension.id) ?? [];
              const activeValues = values.filter((row) => row.is_active);
              const selectedId = modalDimensions[dimension.id] ?? "";
              const selectedValue = values.find((row) => row.id === selectedId);
              const applicableHere = isDimensionApplicable(
                dimension,
                modalAccount,
              );
              const selectId = `journal-line-${dimensionsLineIndex}-dimension-${dimension.code}`;
              // The hint describes the line as it stands on the page, so it
              // only belongs under the field while the modal draft is still
              // empty — never next to a value the user has just chosen.
              const hintHere = selectedId
                ? undefined
                : dimensionHints.find(
                    (entry) =>
                      entry.lineIndex === dimensionsLineIndex &&
                      entry.dimension.id === dimension.id,
                  );
              return (
                <Field
                  key={dimension.id}
                  label={`${dimension.code} · ${dimension.name}`}
                  htmlFor={selectId}
                  required={applicableHere}
                  hint={hintHere ? hintHere.message : undefined}
                >
                  <Select
                    id={selectId}
                    ref={rowIndex === 0 ? modalFirstSelectRef : undefined}
                    aria-label={t(
                      "ledger.dimension-dimension2-for-line-dimensions-line-index",
                      "{dimension} ({dimension2}) for line {dimensionsLineIndex}",
                      { dimension: dimension.name, dimension2: dimension.code, dimensionsLineIndex: (dimensionsLineIndex ?? 0) + 1 },
                    )}
                    value={selectedId}
                    onChange={(event) =>
                      setModalDimensions((current) => ({
                        ...current,
                        [dimension.id]: event.target.value,
                      }))
                    }
                  >
                    <option value="">{t("common.not-set", "Not set")}</option>
                    {selectedValue && !selectedValue.is_active ? (
                      <option value={selectedValue.id}>
                        {selectedValue.code} · {t(
                          "common.selected-value-inactive",
                          "{selectedValue} (inactive)",
                          { selectedValue: selectedValue.name },
                        )}
                      </option>
                    ) : null}
                    {activeValues.map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.code} · {row.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              );
            })
          )}
        </div>
        <div className="dialog-foot">
          <Button onClick={closeDimensionModal}>{t("common.action-cancel", "Cancel")}</Button>
          <Button
            variant="primary"
            data-testid="journal-line-dimensions-confirm"
            onClick={confirmDimensionModal}
          >
            {t("common.action-confirm", "Confirm")}
          </Button>
        </div>
      </Dialog>

      <ConfirmDialog
        open={pendingTemplate !== null}
        title={t("ledger.replace-lines", "Replace lines")}
        description={
          pendingTemplate
            ? t(
              "ledger.load-pending-template-the-current-lines-will-be",
              "Load \"{pendingTemplate}\"? The current lines will be replaced with the template lines.",
              { pendingTemplate: pendingTemplate.name },
            )
            : undefined
        }
        confirmLabel={t("ledger.replace-lines", "Replace lines")}
        busy={templateLoadPending}
        busyLabel={t("ledger.loading-template", "Loading template…")}
        onConfirm={() => {
          if (pendingTemplate) {
            void loadTemplate(pendingTemplate);
          }
        }}
        onClose={() => {
          if (!templateLoadPending) {
            setPendingTemplate(null);
          }
        }}
      />
    </>
  );
}
