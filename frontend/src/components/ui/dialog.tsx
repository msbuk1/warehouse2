import {
  useEffect,
  useRef,
  type DialogHTMLAttributes,
  type ReactNode,
  type RefObject,
} from "react";

import { cn } from "@/lib/utils";

export interface DialogProps
  extends Omit<DialogHTMLAttributes<HTMLDialogElement>, "open" | "onClose"> {
  open: boolean;
  onClose: () => void;
  initialFocusRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
}

/**
 * Native <dialog> in the top layer. The browser handles Escape, focus return
 * and the backdrop; the component keeps React state in step.
 */
export function Dialog({
  open,
  onClose,
  initialFocusRef,
  className,
  children,
  ...props
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) {
      return;
    }
    if (open && !dialog.open) {
      dialog.showModal();
      window.setTimeout(() => initialFocusRef?.current?.focus(), 0);
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, initialFocusRef]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) {
      return;
    }
    const handleClose = () => {
      if (open) {
        onClose();
      }
    };
    dialog.addEventListener("close", handleClose);
    return () => dialog.removeEventListener("close", handleClose);
  }, [onClose, open]);

  return (
    <dialog
      ref={ref}
      className={cn("dialog", className)}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      {...props}
    >
      {open ? children : null}
    </dialog>
  );
}
