import { useId, useState } from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { t } from "@/lib/labels";

export interface ReverseJournalDialogProps {
  open: boolean;
  journalLabel: string;
  busy?: boolean;
  error?: string | null;
  onConfirm: (description: string) => void;
  onClose: () => void;
}

export function ReverseJournalDialog({
  open,
  onClose,
  ...props
}: ReverseJournalDialogProps) {
  const titleId = useId();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      aria-labelledby={titleId}
      className="confirm-dialog"
    >
      {open ? (
        <ReverseJournalBody {...props} titleId={titleId} onClose={onClose} />
      ) : null}
    </Dialog>
  );
}

interface ReverseJournalBodyProps
  extends Omit<ReverseJournalDialogProps, "open"> {
  titleId: string;
  onClose: () => void;
}

function ReverseJournalBody({
  journalLabel,
  busy = false,
  error,
  onConfirm,
  titleId,
  onClose,
}: ReverseJournalBodyProps) {
  const descriptionId = useId();
  const [description, setDescription] = useState("");

  return (
    <>
      <div className="dialog-head">
        <div className="dialog-head-main">
          <span className="dialog-eyebrow">{t("common.confirm", "Confirm")}</span>
          <h2 id={titleId} className="dialog-title">
            {t("ledger.reverse-journal", "Reverse journal")}
          </h2>
          <p className="dialog-sub">
            {journalLabel}{t(
              "ledger.a-linked-reversing-journal-is-posted-and",
              ". A linked reversing journal is posted and this journal becomes reversed. It cannot be reversed again.",
            )}
          </p>
        </div>
        <IconButton label={t("ledger.close-reversal-confirmation", "Close reversal confirmation")} size="sm" onClick={onClose}>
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
          <label htmlFor={descriptionId}>{t("ledger.reversal-description-optional", "Reversal description, optional")}</label>
          <Input
            id={descriptionId}
            value={description}
            autoComplete="off"
            disabled={busy}
            placeholder={t("ledger.e-g-posted-in-error", "e.g. Posted in error")}
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
      </div>
      <div className="dialog-foot">
        <Button onClick={onClose} disabled={busy}>
          {t("common.action-cancel", "Cancel")}
        </Button>
        <Button
          variant="danger"
          disabled={busy}
          onClick={() => onConfirm(description.trim())}
        >
          {busy ? t("common.action-working", "Working…") : t("common.action-reverse", "Reverse")}
        </Button>
      </div>
    </>
  );
}
