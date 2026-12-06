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
          : "RE-AUTHENTICATION FAILED. TRY AGAIN.",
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
            <span className="dialog-eyebrow">PRIVILEGED ACTION</span>
            <h2 className="dialog-title" id="reauth-title">
              RE-AUTHENTICATE
            </h2>
            <p className="dialog-sub">PASSWORD PLUS TOTP WHEN ENROLLED</p>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="icon-btn icon-btn-sm"
            aria-label="Close re-authentication"
            onClick={onClose}
          >
            [ X ]
          </button>
        </div>
        <div className="dialog-body">
          {error ? (
            <p className="auth-error" role="alert">
              [!] {error}
            </p>
          ) : null}
          <Field label="PASSWORD" htmlFor="reauth-password" required>
            <Input
              id="reauth-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </Field>
          <Field
            label="AUTHENTICATOR CODE"
            htmlFor="reauth-code"
            hint="SIX DIGITS · LEAVE BLANK IF NOT ENROLLED"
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
          <Button onClick={onClose}>[ CANCEL ]</Button>
          <Button type="submit" variant="primary" disabled={pending}>
            {pending ? "[ CHECKING ... ]" : "[ CONFIRM ]"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
