import { useId, useState } from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { t } from "@/lib/labels";

export interface ReasonDialogProps {
  open: boolean;
  title: string;
  /** Subject line shown under the title, e.g. the run or journal name. */
  subject?: string;
  note?: string;
  confirmLabel: string;
  busyLabel?: string;
  busy?: boolean;
  error?: string | null;
  onConfirm: (reason: string) => void;
  onClose: () => void;
}

/** Required-reason confirmation (skip a run, cancel a scheduled reversal). */
export function ReasonDialog({
  open,
  onClose,
  ...props
}: ReasonDialogProps) {
  const titleId = useId();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      aria-labelledby={titleId}
      className="confirm-dialog"
    >
      {open ? (
        <ReasonDialogBody {...props} titleId={titleId} onClose={onClose} />
      ) : null}
    </Dialog>
  );
}

interface ReasonDialogBodyProps extends Omit<ReasonDialogProps, "open"> {
  titleId: string;
  onClose: () => void;
}

function ReasonDialogBody({
  title,
  subject,
  note,
  confirmLabel,
  busyLabel = t("ledger.working", "Working…"),
  busy = false,
  error,
  onConfirm,
  titleId,
  onClose,
}: ReasonDialogBodyProps) {
  const reasonId = useId();
  const [reason, setReason] = useState("");
  const reasonValid = reason.trim().length > 0;

  return (
    <>
      <div className="dialog-head">
        <div className="dialog-head-main">
          <span className="dialog-eyebrow">{t("ledger.required-reason", "Required reason")}</span>
          <h2 id={titleId} className="dialog-title">
            {title}
          </h2>
          {subject ? <p className="dialog-sub">{subject}</p> : null}
          {note ? <p className="dialog-sub">{note}</p> : null}
        </div>
        <IconButton label={t("ledger.close-reason-dialog", "Close reason dialog")} size="sm" onClick={onClose}>
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div className="dialog-body">
        {error ? (
          <div className="error-state" role="alert">
            {error}
          </div>
        ) : null}
        <div className="field">
          <label htmlFor={reasonId}>{t("common.reason-2", "Reason *")}</label>
          <Input
            id={reasonId}
            value={reason}
            autoComplete="off"
            disabled={busy}
            placeholder={t("ledger.e-g-duplicate-of-another-run", "e.g. Duplicate of another run")}
            aria-invalid={reasonValid ? undefined : true}
            onChange={(event) => setReason(event.target.value)}
          />
          {!reasonValid ? (
            <p className="field-hint" role="note">
              {t("common.a-reason-is-required", "A reason is required.")}
            </p>
          ) : null}
        </div>
      </div>
      <div className="dialog-foot">
        <Button onClick={onClose} disabled={busy}>
          {t("common.action-cancel", "Cancel")}
        </Button>
        <Button
          variant="danger"
          disabled={busy || !reasonValid}
          onClick={() => onConfirm(reason.trim())}
        >
          {busy ? busyLabel : confirmLabel}
        </Button>
      </div>
    </>
  );
}
