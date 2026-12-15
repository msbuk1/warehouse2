import { useId } from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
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
              <span className="dialog-eyebrow">AUDITED</span>
              <h2 id={titleId} className="dialog-title">
                BANK ACCOUNT DETAILS
              </h2>
              <p className="dialog-sub">
                {account ? `${account.name}. ` : ""}REVEAL IS AUDITED.
              </p>
            </div>
            <IconButton label="Close bank account details" size="sm" onClick={onClose}>
              <X aria-hidden="true" />
            </IconButton>
          </div>
          <div className="dialog-body">
            {error ? (
              <div className="error-state" role="alert">
                [!] {error}
              </div>
            ) : null}
            {account ? (
              <dl data-testid="bank-account-revealed">
                <div className="kv">
                  <dt>SORT CODE</dt>
                  <dd data-testid="revealed-sort-code">{account.sort_code ?? "—"}</dd>
                </div>
                <div className="kv">
                  <dt>ACCOUNT NUMBER</dt>
                  <dd data-testid="revealed-account-number">
                    {account.account_number ?? "—"}
                  </dd>
                </div>
                <div className="kv">
                  <dt>GL ACCOUNT</dt>
                  <dd>
                    {account.gl_account_code
                      ? `${account.gl_account_code} · ${account.gl_account_name ?? ""}`
                      : account.gl_account_id}
                  </dd>
                </div>
              </dl>
            ) : busy ? (
              <p className="field-hint">REVEALING ...</p>
            ) : null}
          </div>
          <div className="dialog-foot">
            <Button onClick={onClose} disabled={busy}>
              [ CLOSE ]
            </Button>
          </div>
        </>
      ) : null}
    </Dialog>
  );
}
