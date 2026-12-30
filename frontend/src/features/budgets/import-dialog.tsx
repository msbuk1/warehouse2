import { useId, useState } from "react";
import { useMutation } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { apiErrorMessage } from "@/features/ledger/errors";
import type { ApiResult } from "@/lib/api/client";
import { t, tn } from "@/lib/labels";
import {
  checkBudgetFile,
  downloadBudgetFile,
  importBudgetFile,
  type BudgetDetail,
  type BudgetImportCheck,
} from "./api";
import { FormDialog } from "./dialogs";
import { periodMonth } from "./grid";

/** Checks a file when it is chosen, shows what it would change, then saves it. */
export function ImportBudgetDialog({
  budget,
  etag,
  onImported,
  onClose,
}: {
  budget: BudgetDetail;
  etag: string | null;
  onImported: (result: ApiResult<BudgetDetail>) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [file, setFile] = useState<File | null>(null);
  const download = useMutation({ mutationFn: () => downloadBudgetFile(budget) });
  const check = useMutation({ mutationFn: (chosen: File) => checkBudgetFile(budget.id, chosen) });
  const save = useMutation({
    mutationFn: (chosen: File) => importBudgetFile(budget.id, chosen, etag),
    onSuccess: onImported,
  });

  const result = check.data;
  const changes = result ? result.added + result.changed + result.cleared : 0;
  const first = budget.periods[0];
  const last = budget.periods.at(-1);
  const problem = save.isError
    ? apiErrorMessage(save.error, t("budgets.not-imported", "The file could not be imported."))
    : check.isError
      ? apiErrorMessage(check.error, t("budgets.not-checked", "The file could not be checked."))
      : download.isError
        ? apiErrorMessage(
            download.error,
            t("budgets.not-downloaded", "The file could not be downloaded."),
          )
        : null;

  return (
    <FormDialog
      title={t("budgets.import-title", "Import amounts")}
      subtitle={t(
        "budgets.import-note",
        "Each line in the file sets one amount and a blank amount clears it. Amounts that are not in the file stay as they are.",
      )}
      submitLabel={t("budgets.import-and-save", "Import and save")}
      busy={save.isPending}
      canSubmit={changes > 0 && result?.error_count === 0}
      error={problem}
      onSubmit={() => file && save.mutate(file)}
      onClose={onClose}
    >
      <p>
        {t(
          "budgets.import-columns",
          "Use a CSV file with the columns account_code, period, dimension and amount. Period 1 is {first} and period 12 is {last}. Leave dimension blank, or write it as DEPT=OPS;PROJ=X1.",
          { first: first ? periodMonth(first) : "", last: last ? periodMonth(last) : "" },
        )}
      </p>
      <Button size="sm" disabled={download.isPending} onClick={() => download.mutate()}>
        {budget.rows.length > 0
          ? t("budgets.download-to-edit", "Download this budget to edit")
          : t("budgets.download-template", "Download a file to fill in")}
      </Button>
      <Field label={t("budgets.csv-file", "CSV file")} htmlFor={`${id}-file`} required>
        <Input
          id={`${id}-file`}
          type="file"
          accept=".csv,text/csv"
          disabled={save.isPending}
          onChange={(event) => {
            const chosen = event.target.files?.[0] ?? null;
            setFile(chosen);
            save.reset();
            download.reset();
            check.reset();
            if (chosen) check.mutate(chosen);
          }}
        />
      </Field>
      <div role="status">
        {check.isPending ? t("budgets.checking-file", "Checking the file") : null}
        {result && result.error_count === 0 ? (
          changes > 0 ? (
            <p>
              {t(
                "budgets.import-ready",
                "Ready to import. New amounts: {added}. Changed: {changed}. Cleared: {cleared}. No change: {unchanged}.",
                {
                  added: result.added,
                  changed: result.changed,
                  cleared: result.cleared,
                  unchanged: result.unchanged,
                },
              )}
            </p>
          ) : (
            <p>
              {t("budgets.import-no-change", "The budget already holds everything in this file.")}
            </p>
          )
        ) : null}
        {result && result.error_count > 0 ? <ImportErrors result={result} /> : null}
      </div>
    </FormDialog>
  );
}

function ImportErrors({ result }: { result: BudgetImportCheck }) {
  return (
    <div className="error-state">
      <p>
        {tn("budgets.import-errors", result.error_count, {
          one: "{count} error. Correct the file and choose it again. Nothing has been imported.",
          other: "{count} errors. Correct the file and choose it again. Nothing has been imported.",
        })}
      </p>
      <ul>
        {result.errors.map((error, index) => (
          <li key={index}>
            {error.column
              ? t("budgets.import-error-in-column", "Row {row}, {column}: {message}", {
                  row: error.row,
                  column: error.column,
                  message: error.message,
                })
              : t("budgets.import-error", "Row {row}: {message}", {
                  row: error.row,
                  message: error.message,
                })}
            {error.value ? ` (${error.value})` : null}
          </li>
        ))}
      </ul>
      {result.error_count > result.errors.length ? (
        <p>
          {t("budgets.import-first-errors", "Showing the first {shown} of {total}.", {
            shown: result.errors.length,
            total: result.error_count,
          })}
        </p>
      ) : null}
    </div>
  );
}
