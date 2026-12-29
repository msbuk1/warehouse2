import { useId } from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { t } from "@/lib/labels";
import type { BankAccountOut } from "./api";

export interface RevealBankAccountDialogProps {
  open: boolean;
  account: BankAccountOut | null;
  error?: string | null;
  busy?: boolean;
  onClose: () => void;
}

/** Shows the full sort code / account number after an audited reveal. */
export function RevealBankAccountDialog({
  open,
  account,
  error,
  busy = false,
  onClose,
}: RevealBankAccountDialogProps) {
  const titleId = useId();
  return (
    <Dialog open={open} onClose={onClose} aria-labelledby={titleId} className="confirm-dialog">
      {open ? (
        <>
          <div className="dialog-head">
            <div className="dialog-head-main">
              <span className="dialog-eyebrow">{t("common.audited", "Audited")}</span>
              <h2 id={titleId} className="dialog-title">
                {t("banking.bank-account-details", "Bank account details")}
              </h2>
              <p className="dialog-sub">
                {account ? `${account.name}. ` : ""}{t("banking.reveal-is-audited", "Reveal is audited.")}
              </p>
            </div>
            <IconButton label={t("banking.close-bank-account-details", "Close bank account details")} size="sm" onClick={onClose}>
              <X aria-hidden="true" />
            </IconButton>
          </div>
          <div className="dialog-body">
            {error ? (
              <div className="error-state" role="alert">
                {error}
              </div>
            ) : null}
            {account ? (
              <dl data-testid="bank-account-revealed">
                <div className="kv">
                  <dt>{t("banking.sort-code", "Sort code")}</dt>
                  <dd data-testid="revealed-sort-code">{account.sort_code ?? "—"}</dd>
                </div>
                <div className="kv">
                  <dt>{t("banking.account-number", "Account number")}</dt>
                  <dd data-testid="revealed-account-number">
                    {account.account_number ?? "—"}
                  </dd>
                </div>
                <div className="kv">
                  <dt>{t("banking.gl-account", "GL account")}</dt>
                  <dd>
                    {account.gl_account_code
                      ? `${account.gl_account_code} · ${account.gl_account_name ?? ""}`
                      : account.gl_account_id}
                  </dd>
                </div>
              </dl>
            ) : busy ? (
              <p className="field-hint">{t("banking.revealing", "Revealing…")}</p>
            ) : null}
          </div>
          <div className="dialog-foot">
            <Button onClick={onClose} disabled={busy}>
              {t("common.action-close", "Close")}
            </Button>
          </div>
        </>
      ) : null}
    </Dialog>
  );
}
