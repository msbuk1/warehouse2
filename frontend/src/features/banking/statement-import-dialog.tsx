import { useId, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { t } from "@/lib/labels";
import {
  importBankStatement,
  type BankAccountOut,
  type StatementImportOut,
} from "./api";
import { apiErrorMessage } from "./errors";

export interface StatementImportDialogProps {
  open: boolean;
  bankAccounts: BankAccountOut[];
  initialBankAccountId?: string;
  onClose: () => void;
  onImported?: (result: StatementImportOut) => void;
}

/**
 * Shared statement-import dialog (feature 13): bank select + CSV file.
 * Template columns: date, amount (signed, + in / - out) XOR debit+credit
 * pair (signed = credit - debit), optional reference, balance,
 * external_id, description. Dates ISO (YYYY-MM-DD) or DD/MM/YYYY.
 * Row errors come back in the result and are listed under the banner.
 */
export function StatementImportDialog({
  open,
  onClose,
  ...props
}: StatementImportDialogProps) {
  const titleId = useId();
  return (
    <Dialog open={open} onClose={onClose} aria-labelledby={titleId} className="confirm-dialog">
      {open ? <StatementImportBody {...props} titleId={titleId} onClose={onClose} /> : null}
    </Dialog>
  );
}

interface BodyProps extends Omit<StatementImportDialogProps, "open" | "onClose"> {
  titleId: string;
  onClose: () => void;
}

function StatementImportBody({
  bankAccounts,
  initialBankAccountId = "",
  onClose,
  onImported,
  titleId,
}: BodyProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const bankIdInputId = useId();
  const fileInputId = useId();
  const [bankAccountId, setBankAccountId] = useState(initialBankAccountId);
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<StatementImportOut | null>(null);
  const [error, setError] = useState<string | null>(null);

  const importMutation = useMutation({
    mutationFn: () => {
      if (!bankAccountId) throw new Error(t("banking.select-a-bank-account-first", "Select a bank account first."));
      if (!file) throw new Error(t("banking.choose-a-statement-file-first", "Choose a statement file first."));
      return importBankStatement(bankAccountId, file);
    },
    onSuccess: (outcome) => {
      setResult(outcome);
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ["banking"] });
      showToast(t("banking.statement-imported", "Statement imported."));
      onImported?.(outcome);
    },
    onError: (err) => {
      setResult(null);
      setError(apiErrorMessage(err, t("banking.the-statement-import-was-rejected", "The statement import was rejected.")));
    },
  });

  const busy = importMutation.isPending;

  return (
    <>
      <div className="dialog-head">
        <div className="dialog-head-main">
          <span className="dialog-eyebrow">{t("banking.import", "Import")}</span>
          <h2 id={titleId} className="dialog-title">
            {t("banking.import-bank-statement", "Import bank statement")}
          </h2>
          <p className="dialog-sub">
            {t(
              "banking.columns-date-amount-signed-in-out-or",
              "Columns: date, amount (signed + in / - out) or debit + credit, optional reference, balance, external_id, description. Dates ISO or DD/MM/YYYY.",
            )}
          </p>
        </div>
        <IconButton label={t("banking.close-statement-import", "Close statement import")} size="sm" onClick={onClose} disabled={busy}>
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div className="dialog-body">
        {error ? (
          <div className="error-state" role="alert">
            {error}
          </div>
        ) : null}
        {result ? (
          <div className="doc-summary-note" role="status" data-testid="statement-import-result">
            {t(
              "banking.imported-imported-duplicates-duplicates-rejected-rejected",
              "Imported {imported} · Duplicates {duplicates} · Rejected {rejected}",
              { imported: result.imported, duplicates: result.duplicates, rejected: result.rejected },
            )}
            {result.errors.length > 0 ? (
              <ul>
                {result.errors.map((rowError, index) => (
                  <li key={`${rowError.row}-${rowError.column}-${index}`}>
                    {t(
                      "banking.row-row-column-message-row-error",
                      "Row {row} · {column} · {message}{rowError}",
                      { row: rowError.row, column: rowError.column, message: rowError.message, rowError: rowError.value ? ` · ${rowError.value}` : "" },
                    )}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        <div className="form-grid">
          <div className="field">
            <label htmlFor={bankIdInputId}>{t("banking.bank-account", "Bank account *")}</label>
            <div className="field-control">
              <Select
                id={bankIdInputId}
                aria-label={t("common.bank-account", "Bank account")}
                data-testid="statement-import-bank"
                value={bankAccountId}
                disabled={busy}
                onChange={(event) => {
                  setBankAccountId(event.target.value);
                  setResult(null);
                }}
              >
                <option value="">{t("banking.select-bank-account", "Select bank account")}</option>
                {bankAccounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <div className="field">
            <label htmlFor={fileInputId}>{t("banking.statement-file-csv", "Statement file, CSV *")}</label>
            <div className="field-control">
              <Input
                id={fileInputId}
                ref={fileRef}
                type="file"
                accept=".csv,text/csv"
                aria-label={t("banking.statement-csv-file", "Statement CSV file")}
                data-testid="statement-import-file"
                disabled={busy}
                onChange={(event) => {
                  setFile(event.target.files?.[0] ?? null);
                  setResult(null);
                }}
              />
            </div>
            <p className="field-hint">
              {file ? file.name : t("banking.no-file-chosen", "No file chosen")}
            </p>
          </div>
        </div>
      </div>
      <div className="dialog-foot">
        <Button onClick={onClose} disabled={busy}>
          {t("common.action-close", "Close")}
        </Button>
        <Button
          variant="primary"
          disabled={busy || !bankAccountId || !file}
          data-testid="statement-import-submit"
          onClick={() => importMutation.mutate()}
        >
          {busy ? t("common.action-importing", "Importing…") : t("banking.import-statement", "Import statement")}
        </Button>
      </div>
    </>
  );
}
