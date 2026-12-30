import { useId, type ReactNode } from "react";
import { X } from "lucide-react";

import { Button } from "./button";
import { Dialog } from "./dialog";
import { IconButton } from "./icon-button";

import { t } from "@/lib/labels";

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  busyLabel?: string;
  busy?: boolean;
  error?: string | null;
  /** Danger by default; "primary" for a confirm that is not destructive. */
  confirmVariant?: "danger" | "primary";
  onConfirm: () => void;
  onClose: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  busyLabel = t("common.working", "Working…"),
  busy = false,
  error,
  confirmVariant = "danger",
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const titleId = useId();

  return (
    <Dialog
      open={open}
      onClose={onClose}
      aria-labelledby={titleId}
      className="confirm-dialog"
    >
      <div className="dialog-head">
        <div className="dialog-head-main">
          <span className="dialog-eyebrow">{t("common.confirm", "Confirm")}</span>
          <h2 id={titleId} className="dialog-title">
            {title}
          </h2>
          {description ? <p className="dialog-sub">{description}</p> : null}
        </div>
        <IconButton label={t("common.close-confirmation", "Close confirmation")} size="sm" onClick={onClose}>
          <X aria-hidden="true" />
        </IconButton>
      </div>
      {error ? (
        <div className="dialog-body">
          <div className="error-state" role="alert">
            {error}
          </div>
        </div>
      ) : null}
      <div className="dialog-foot">
        <Button onClick={onClose} disabled={busy}>
          {t("common.action-cancel", "Cancel")}
        </Button>
        <Button variant={confirmVariant} onClick={onConfirm} disabled={busy}>
          {busy ? busyLabel : confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}
