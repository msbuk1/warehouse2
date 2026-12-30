import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useBlocker, useNavigate } from "@tanstack/react-router";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { apiErrorMessage, isNotFound } from "@/features/ledger/errors";
import { fiscalYearLabel } from "@/features/ledger/format";
import type { ApiResult } from "@/lib/api/client";
import { t } from "@/lib/labels";
import {
  changeBudgetStatus,
  copyBudget,
  spreadBudgetRow,
  updateBudget,
  type BudgetDetail,
  type BudgetSpreadInput,
} from "./api";
import { BudgetGrid } from "./budget-grid";
import { AddAccountDialog, CopyBudgetDialog, FillRowDialog } from "./dialogs";
import {
  changedRows,
  draftRow,
  firstInvalidCell,
  pageOfRow,
  periodMonth,
  rowsAfterSave,
  sortRows,
  type DraftRow,
} from "./grid";
import { ImportBudgetDialog } from "./import-dialog";
import { budgetKeys, budgetQueryOptions } from "./queries";
import { BudgetStatusPill } from "./status";

export interface BudgetPageProps {
  budgetId: string;
  canEdit: boolean;
  canActivate: boolean;
  canCompare: boolean;
}

export function BudgetPage(props: BudgetPageProps) {
  const query = useQuery({
    ...budgetQueryOptions(props.budgetId),
    // Always opened on fresh data, so a save never starts from an old version.
    // After that no background refresh may replace what is being typed.
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  if (query.data && query.isFetchedAfterMount) {
    return <BudgetEditor key={props.budgetId} {...props} loaded={query.data} />;
  }
  return (
    <>
      <PageHeader title={t("budgets.budget", "Budget")} breadcrumbs={breadcrumbs(null)} />
      <Panel>
        {query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {isNotFound(query.error)
                ? t("budgets.not-found", "This budget does not exist.")
                : apiErrorMessage(query.error, t("budgets.not-loaded", "The budget could not be loaded."))}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
            </div>
          </PanelBody>
        ) : (
          <div className="empty-state">
            <strong>{t("budgets.loading-budget", "Loading budget")}</strong>
          </div>
        )}
      </Panel>
    </>
  );
}

function breadcrumbs(name: string | null) {
  return [
    { label: t("common.finance", "Finance") },
    { label: t("budgets.budgets", "Budgets"), to: "/finance/budgets" as const },
    { label: name ?? t("budgets.budget", "Budget") },
  ];
}

type OpenDialog = "add" | "import" | "copy" | "activate" | "archive" | null;

function BudgetEditor({
  loaded,
  canEdit,
  canActivate,
  canCompare,
}: BudgetPageProps & { loaded: ApiResult<BudgetDetail> }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [saved, setSaved] = useState(loaded);
  const budget = saved.data;
  const [name, setName] = useState(budget.name);
  const [notes, setNotes] = useState(budget.notes ?? "");
  const [rows, setRows] = useState<DraftRow[]>(() => budget.rows.map(draftRow));
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const [filling, setFilling] = useState<DraftRow | null>(null);

  const isDraft = budget.status === "DRAFT";
  const editable = isDraft && canEdit;
  const changes = useMemo(() => changedRows(budget.rows, rows), [budget.rows, rows]);
  const invalid = useMemo(() => firstInvalidCell(rows), [rows]);
  const headerChanged = name.trim() !== budget.name || notes.trim() !== (budget.notes ?? "");
  const unsaved = editable && (changes.length > 0 || headerChanged);
  const invalidPeriod = invalid ? budget.periods[invalid.period] : undefined;
  const problem =
    name.trim() === ""
      ? t("budgets.name-required", "Give the budget a name.")
      : invalid
        ? t("budgets.fix-amount", "{account}, {period}: enter an amount with up to 2 decimals.", {
            account: rows[invalid.row]?.accountCode,
            period: invalidPeriod ? periodMonth(invalidPeriod) : invalid.period + 1,
          })
        : null;

  const keep = (result: ApiResult<BudgetDetail>) => {
    setSaved(result);
    void queryClient.invalidateQueries({ queryKey: budgetKeys.lists });
  };
  const showSaved = (result: ApiResult<BudgetDetail>) => {
    keep(result);
    setName(result.data.name);
    setNotes(result.data.notes ?? "");
    setRows((current) => rowsAfterSave(result.data.rows, current));
  };
  const saveChanges = () =>
    updateBudget(
      budget.id,
      { name: name.trim(), notes: notes.trim() || null, rows: changes },
      saved.etag,
    );

  const save = useMutation({
    mutationFn: saveChanges,
    onSuccess: (result) => {
      showSaved(result);
      showToast(t("budgets.saved", "Budget saved."));
    },
  });
  const fill = useMutation({
    mutationFn: async (input: BudgetSpreadInput) => {
      let { etag } = saved;
      if (unsaved) {
        const result = await saveChanges();
        // Kept at once, so nothing typed is sent twice if filling then fails.
        keep(result);
        etag = result.etag;
      }
      return spreadBudgetRow(budget.id, input, etag);
    },
    onSuccess: (result) => {
      showSaved(result);
      setFilling(null);
      showToast(t("budgets.row-filled", "Row filled and budget saved."));
    },
  });
  const changeStatus = useMutation({
    mutationFn: (action: "activate" | "archive") => changeBudgetStatus(budget.id, action, saved.etag),
    onSuccess: (result, action) => {
      showSaved(result);
      setDialog(null);
      showToast(
        action === "activate"
          ? t("budgets.activated-message", "Budget activated.")
          : t("budgets.archived-message", "Budget archived."),
      );
    },
  });
  const copy = useMutation({
    mutationFn: (input: Parameters<typeof copyBudget>[1]) => copyBudget(budget.id, input),
    onSuccess: async (result) => {
      void queryClient.invalidateQueries({ queryKey: budgetKeys.lists });
      showToast(t("budgets.draft-created", "Draft created."));
      await navigate({ to: "/finance/budgets/$budgetId", params: { budgetId: result.data.id } });
    },
  });
  const busy = save.isPending || fill.isPending || changeStatus.isPending;

  const blocker = useBlocker({
    shouldBlockFn: () => unsaved,
    enableBeforeUnload: () => unsaved,
    withResolver: true,
  });

  const first = budget.periods[0];
  const last = budget.periods.at(-1);
  const year =
    first && last
      ? fiscalYearLabel({ start_date: first.start_date, end_date: last.end_date })
      : (budget.fiscal_year_name ?? "");
  const saveFirst = unsaved ? t("budgets.save-first", "Save your changes first.") : undefined;

  const open = (next: OpenDialog) => {
    changeStatus.reset();
    copy.reset();
    setDialog(next);
  };

  return (
    <>
      <PageHeader
        title={budget.name}
        subtitle={t("budgets.year-and-version", "{year} · Version {version}", {
          year,
          version: budget.version_number,
        })}
        breadcrumbs={breadcrumbs(budget.name)}
        unsaved={unsaved}
        actions={
          <>
            <BudgetStatusPill status={budget.status} />
            {canEdit ? (
              <Button disabled={busy || unsaved} title={saveFirst} onClick={() => open("copy")}>
                {t("budgets.copy", "Copy")}
              </Button>
            ) : null}
            {editable ? (
              <Button
                variant="danger"
                disabled={busy || unsaved}
                title={saveFirst}
                onClick={() => open("archive")}
              >
                {t("budgets.archive", "Archive")}
              </Button>
            ) : null}
            {isDraft && canActivate ? (
              <Button
                disabled={busy || unsaved || budget.rows.length === 0}
                title={
                  saveFirst ??
                  (budget.rows.length === 0
                    ? t("budgets.add-amounts-first", "Add at least one amount first.")
                    : undefined)
                }
                onClick={() => open("activate")}
              >
                {t("budgets.activate", "Activate")}
              </Button>
            ) : null}
            {editable ? (
              <Button
                variant="primary"
                disabled={busy || !unsaved || problem !== null}
                onClick={() => save.mutate()}
              >
                {save.isPending ? t("common.saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : null}
          </>
        }
      />
      {save.isError ? (
        <div className="error-state" role="alert">
          {apiErrorMessage(save.error, t("budgets.not-saved", "The budget could not be saved."))}
        </div>
      ) : null}
      <Panel aria-labelledby="budget-details-title">
        <PanelHead title={t("budgets.details", "Details")} id="budget-details-title" />
        <div className="form-grid">
          <Field label={t("common.name", "Name")} htmlFor="budget-name" required={editable}>
            <Input
              id="budget-name"
              value={name}
              maxLength={100}
              readOnly={!editable}
              disabled={busy}
              autoComplete="off"
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field label={t("common.notes", "Notes")} htmlFor="budget-notes">
            <Textarea
              id="budget-notes"
              value={notes}
              rows={2}
              maxLength={1000}
              readOnly={!editable}
              disabled={busy}
              onChange={(event) => setNotes(event.target.value)}
            />
          </Field>
        </div>
      </Panel>
      <Panel aria-labelledby="budget-amounts-title">
        <PanelHead
          title={t("budgets.amounts", "Amounts")}
          id="budget-amounts-title"
          actions={
            <>
              {canCompare && budget.rows.length > 0 ? (
                <Link
                  className="btn btn-sm"
                  to="/reports/budget-vs-actual"
                  search={{
                    fiscal_year_id: budget.fiscal_year_id,
                    budget_id: budget.id,
                    period_from: "1",
                    period_to: "12",
                  }}
                >
                  {t("budgets.compare-with-actuals", "Compare with actuals")}
                </Link>
              ) : null}
              {editable ? (
                <>
                  <Button
                    size="sm"
                    disabled={busy || unsaved}
                    title={saveFirst}
                    onClick={() => open("import")}
                  >
                    {t("budgets.import", "Import")}
                  </Button>
                  <Button size="sm" disabled={busy} onClick={() => open("add")}>
                    {t("budgets.add-account", "Add account")}
                  </Button>
                </>
              ) : null}
            </>
          }
        />
        <PanelBody>
          <p className="field-hint">
            {editable
              ? t(
                  "budgets.grid-help",
                  "Enter income and costs as positive amounts. Blank means not budgeted. You can paste a block of cells from a spreadsheet, and select a block with Shift and the arrow keys or a click.",
                )
              : isDraft
                ? t("budgets.view-only", "You can view this budget but not change it.")
                : t(
                    "budgets.read-only",
                    "This version can no longer be changed. Copy it to make a new draft.",
                  )}
          </p>
          {editable && problem ? (
            <p className="field-error" role="alert">
              {problem}
            </p>
          ) : null}
        </PanelBody>
        <BudgetGrid
          periods={budget.periods}
          rows={rows}
          editable={editable}
          busy={busy}
          page={Math.min(page, Math.max(pageOfRow(rows.length - 1), 1))}
          onPageChange={setPage}
          onChange={setRows}
          onFill={(row) => {
            fill.reset();
            setFilling(row);
          }}
        />
      </Panel>

      {dialog === "add" ? (
        <AddAccountDialog
          existingKeys={new Set(rows.map((row) => row.key))}
          onAdd={(row) => {
            const next = sortRows([...rows, row]);
            setRows(next);
            setPage(pageOfRow(next.indexOf(row)));
            setDialog(null);
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === "import" ? (
        <ImportBudgetDialog
          budget={budget}
          etag={saved.etag}
          onImported={(result) => {
            showSaved(result);
            setDialog(null);
            showToast(t("budgets.imported", "Amounts imported and budget saved."));
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {filling ? (
        <FillRowDialog
          row={filling}
          periods={budget.periods}
          unsaved={unsaved}
          busy={fill.isPending}
          error={
            problem ??
            (fill.isError
              ? apiErrorMessage(fill.error, t("budgets.not-filled", "The row could not be filled."))
              : null)
          }
          onSubmit={(input) => {
            if (problem === null) fill.mutate(input);
          }}
          onClose={() => setFilling(null)}
        />
      ) : null}
      {dialog === "copy" ? (
        <CopyBudgetDialog
          budget={budget}
          busy={copy.isPending}
          error={
            copy.isError
              ? apiErrorMessage(copy.error, t("budgets.draft-not-created", "The draft could not be created."))
              : null
          }
          onSubmit={(input) => copy.mutate(input)}
          onClose={() => setDialog(null)}
        />
      ) : null}
      <ConfirmDialog
        open={dialog === "activate" || dialog === "archive"}
        title={
          dialog === "activate"
            ? t("budgets.activate-title", "Activate this budget?")
            : t("budgets.archive-title", "Archive this draft?")
        }
        description={
          dialog === "activate"
            ? t(
                "budgets.activate-note",
                "It becomes the budget for {year} and can no longer be changed. A budget that is active now is archived.",
                { year },
              )
            : t("budgets.archive-note", "It stays in the list but can no longer be changed or activated.")
        }
        confirmLabel={
          dialog === "activate" ? t("budgets.activate", "Activate") : t("budgets.archive", "Archive")
        }
        busy={changeStatus.isPending}
        error={
          changeStatus.isError
            ? apiErrorMessage(
                changeStatus.error,
                t("budgets.status-not-changed", "The status could not be changed."),
              )
            : null
        }
        onConfirm={() => {
          if (dialog === "activate" || dialog === "archive") changeStatus.mutate(dialog);
        }}
        onClose={() => !changeStatus.isPending && setDialog(null)}
      />
      <ConfirmDialog
        open={blocker.status === "blocked"}
        title={t("budgets.leave-title", "Leave without saving?")}
        description={t("budgets.leave-note", "Your changes to this budget will be lost.")}
        confirmLabel={t("budgets.leave", "Leave")}
        onConfirm={() => blocker.proceed?.()}
        onClose={() => blocker.reset?.()}
      />
    </>
  );
}
