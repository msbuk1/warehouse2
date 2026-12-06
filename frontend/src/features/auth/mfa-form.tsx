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
import { useTheme } from "@/lib/theme-context";

const schema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "ENTER THE SIX-DIGIT MFA CODE."),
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
      hydrate(session.user.theme, session.user.themeMode);
      await router.invalidate();
      void navigate({ to: "/" });
    } catch (error) {
      if (error instanceof AuthError) {
        setFormError(error.message);
      } else {
        setFormError("MFA VERIFICATION FAILED. TRY AGAIN.");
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
            [!] {formError}
          </p>
        ) : null}
        <div className="kv">
          <dt>LOGIN</dt>
          <dd>
            <strong>{login}</strong>
          </dd>
        </div>
        {enrollmentRequired ? (
          <div className="auth-hint" role="status">
            <strong>[ ENROLMENT REQUIRED ]</strong> SCAN THE QR CODE WITH YOUR AUTHENTICATOR APP,
            OR ADD THE URI MANUALLY, THEN ENTER THE SIX-DIGIT CODE.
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
                  aria-label="QR code for authenticator enrolment"
                />
                <figcaption>SCAN WITH YOUR AUTHENTICATOR APP</figcaption>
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
          label="AUTHENTICATOR CODE"
          htmlFor="mfa-code"
          required
          hint="SIX DIGITS · TOTP · 30-SECOND STEP"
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
          {isSubmitting ? "[ VERIFYING ... ]" : "[ VERIFY ]"}
        </Button>
        <Button className="btn-block" onClick={useAnotherAccount}>
          [ USE ANOTHER ACCOUNT ]
        </Button>
      </div>
      <div className="auth-foot">
        <span>MFA REQUIRED FOR ADMIN AND FINANCE</span>
        <span>CHALLENGE {challengeId.slice(-6).toUpperCase()}</span>
      </div>
    </form>
  );
}
