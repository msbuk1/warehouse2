import { useId, useState } from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";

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
          <span className="dialog-eyebrow">CONFIRM</span>
          <h2 id={titleId} className="dialog-title">
            REVERSE JOURNAL
          </h2>
          <p className="dialog-sub">
            {journalLabel}. A LINKED REVERSING JOURNAL IS POSTED AND THIS
            JOURNAL BECOMES REVERSED. IT CANNOT BE REVERSED AGAIN.
          </p>
        </div>
        <IconButton label="Close reversal confirmation" size="sm" onClick={onClose}>
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div className="dialog-body">
        {error ? (
          <div className="error-state" role="alert">
            [!] {error}
          </div>
        ) : null}
        <div className="field">
          <label htmlFor={descriptionId}>REVERSAL DESCRIPTION (OPTIONAL)</label>
          <Input
            id={descriptionId}
            value={description}
            autoComplete="off"
            disabled={busy}
            placeholder="E.G. POSTED IN ERROR"
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
      </div>
      <div className="dialog-foot">
        <Button onClick={onClose} disabled={busy}>
          [ CANCEL ]
        </Button>
        <Button
          variant="danger"
          disabled={busy}
          onClick={() => onConfirm(description.trim())}
        >
          {busy ? "[ WORKING ... ]" : "[ REVERSE ]"}
        </Button>
      </div>
    </>
  );
}
