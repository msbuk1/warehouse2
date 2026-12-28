import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { QRCodeSVG } from "qrcode.react";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { AuthError } from "@/features/auth/auth-adapter";
import { auth } from "@/features/auth";
import { saveLanguage, t } from "@/lib/labels";
import { useTheme } from "@/lib/theme-context";

const schema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, t("auth.enter-the-six-digit-mfa-code", "Enter the six-digit MFA code.")),
});

type MfaValues = z.infer<typeof schema>;

export interface MfaFormProps {
  challengeId: string;
  login: string;
  enrollmentRequired?: boolean;
  otpauthUri?: string | null;
}

export function MfaForm({
  challengeId,
  login,
  enrollmentRequired = false,
  otpauthUri = null,
}: MfaFormProps) {
  const navigate = useNavigate();
  const router = useRouter();
  const { hydrate } = useTheme();
  const [formError, setFormError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<MfaValues>({
    resolver: zodResolver(schema),
    defaultValues: { code: "" },
  });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      const session = await auth.verifyMfa(challengeId, values.code);
      hydrate(session.user);
      if (saveLanguage(session.user.language ?? null)) {
        window.location.assign("/");
        return;
      }
      await router.invalidate();
      void navigate({ to: "/" });
    } catch (error) {
      if (error instanceof AuthError) {
        setFormError(error.message);
      } else {
        setFormError(t("auth.mfa-verification-failed-try-again", "MFA verification failed. Try again."));
      }
    }
  });

  const useAnotherAccount = async () => {
    await auth.signOut();
    await router.invalidate();
    void navigate({ to: "/login" });
  };

  return (
    <form onSubmit={onSubmit} noValidate>
      <div className="auth-body">
        {formError ? (
          <p className="auth-error" role="alert">
            {formError}
          </p>
        ) : null}
        <div className="kv">
          <dt>{t("common.login", "Login")}</dt>
          <dd>
            <strong>{login}</strong>
          </dd>
        </div>
        {enrollmentRequired ? (
          <div className="auth-hint" role="status">
            <strong>{t("auth.enrolment-required", "Enrolment required.")}</strong> {t(
              "auth.scan-the-qr-code-with-your-authenticator",
              "Scan the QR code with your authenticator app, or add the URI manually, then enter the six-digit code.",
            )}
            {otpauthUri ? (
              <figure className="mfa-qr">
                {/* Fixed black on white: scanner contrast must not follow the theme. */}
                <QRCodeSVG
                  value={otpauthUri}
                  size={184}
                  marginSize={4}
                  level="M"
                  bgColor="#ffffff"
                  fgColor="#000000"
                  role="img"
                  aria-label={t("auth.qr-code-for-authenticator-enrolment", "QR code for authenticator enrolment")}
                />
                <figcaption>{t("auth.scan-with-your-authenticator-app", "Scan with your authenticator app")}</figcaption>
              </figure>
            ) : null}
            {otpauthUri ? (
              <code className="mfa-uri" translate="no">
                {otpauthUri}
              </code>
            ) : null}
          </div>
        ) : null}
        <Field
          label={t("auth.authenticator-code", "Authenticator code")}
          htmlFor="mfa-code"
          required
          hint={t("auth.six-digits-totp-30-second-step", "Six digits · TOTP · 30-second step")}
          error={errors.code?.message}
        >
          <Input
            id="mfa-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            autoFocus
            aria-invalid={Boolean(errors.code)}
            {...register("code")}
          />
        </Field>
        <Button type="submit" variant="primary" className="btn-block" disabled={isSubmitting}>
          {isSubmitting ? t("auth.action-verifying", "Verifying…") : t("auth.action-verify", "Verify")}
        </Button>
        <Button className="btn-block" onClick={useAnotherAccount}>
          {t("auth.use-another-account", "Use another account")}
        </Button>
      </div>
      <div className="auth-foot">
        <span>{t("auth.mfa-required-for-admin-and-finance", "MFA required for admin and finance")}</span>
        <span>{t("auth.challenge-value", "Challenge {value}", { value: challengeId.slice(-6).toUpperCase() })}</span>
      </div>
    </form>
  );
}
