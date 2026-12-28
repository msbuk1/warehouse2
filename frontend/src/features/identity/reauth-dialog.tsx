import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { auth } from "@/features/auth";
import { AuthError } from "@/features/auth/auth-adapter";

export interface ReauthDialogProps {
  open: boolean;
  onClose: () => void;
  onAuthenticated: () => void;
}

export function ReauthDialog({
  open,
  onClose,
  onAuthenticated,
}: ReauthDialogProps) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setPending(true);
    try {
      await auth.reauthenticate({ password, code: code.trim() || undefined });
      setPassword("");
      setCode("");
      onAuthenticated();
      onClose();
    } catch (cause) {
      setError(
        cause instanceof AuthError
          ? cause.message
          : "Re-authentication failed. Try again.",
      );
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      aria-labelledby="reauth-title"
      initialFocusRef={closeRef}
    >
      <form onSubmit={submit}>
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">Privileged action</span>
            <h2 className="dialog-title" id="reauth-title">
              Re-authenticate
            </h2>
            <p className="dialog-sub">Password plus TOTP when enrolled</p>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="icon-btn icon-btn-sm"
            aria-label="Close re-authentication"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="dialog-body">
          {error ? (
            <p className="auth-error" role="alert">
              {error}
            </p>
          ) : null}
          <Field label="Password" htmlFor="reauth-password" required>
            <Input
              id="reauth-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </Field>
          <Field
            label="Authenticator code"
            htmlFor="reauth-code"
            hint="Six digits · Leave blank if not enrolled"
          >
            <Input
              id="reauth-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
          </Field>
        </div>
        <div className="dialog-foot">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={pending}>
            {pending ? "Checking…" : "Confirm"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
