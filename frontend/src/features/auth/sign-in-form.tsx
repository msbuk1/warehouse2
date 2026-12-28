import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { AuthError } from "@/features/auth/auth-adapter";
import { auth } from "@/features/auth";
import { saveLanguage, t } from "@/lib/labels";
import { useTheme } from "@/lib/theme-context";

const schema = z.object({
  login: z.string().trim().min(1, t("auth.login-is-required", "Login is required.")),
  password: z.string().min(1, t("auth.password-is-required", "Password is required.")),
});

type SignInValues = z.infer<typeof schema>;

export function SignInForm() {
  const navigate = useNavigate();
  const router = useRouter();
  const { hydrate } = useTheme();
  const [formError, setFormError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<SignInValues>({
    resolver: zodResolver(schema),
    defaultValues: { login: "", password: "" },
  });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      const session = await auth.signIn(values);
      if (session.status === "mfa_required") {
        await router.invalidate();
        void navigate({ to: "/mfa" });
        return;
      }
      if (session.status === "authenticated") {
        hydrate(session.user);
        if (saveLanguage(session.user.language ?? null)) {
          window.location.assign("/");
          return;
        }
        await router.invalidate();
        void navigate({ to: "/" });
      }
    } catch (error) {
      if (error instanceof AuthError) {
        setFormError(error.message);
      } else {
        setFormError(t("auth.sign-in-failed-try-again", "Sign-in failed. Try again."));
      }
    }
  });

  return (
    <form onSubmit={onSubmit} noValidate>
      <div className="auth-body">
        {formError ? (
          <p className="auth-error" role="alert">
            {formError}
          </p>
        ) : null}
        <Field label={t("common.login", "Login")} htmlFor="login" required error={errors.login?.message}>
          <Input
            id="login"
            autoComplete="username"
            autoFocus
            aria-invalid={Boolean(errors.login)}
            {...register("login")}
          />
        </Field>
        <Field label={t("auth.password", "Password")} htmlFor="password" required error={errors.password?.message}>
          <Input
            id="password"
            type="password"
            autoComplete="current-password"
            aria-invalid={Boolean(errors.password)}
            {...register("password")}
          />
        </Field>
        <p className="auth-hint">
          {t(
            "auth.sessions-are-server-side-and-http-only-administrator",
            "Sessions are server-side and HttpOnly. Administrator and finance accounts require a TOTP code after the password.",
          )}
        </p>
        <Button type="submit" variant="primary" className="btn-block" disabled={isSubmitting}>
          {isSubmitting ? t("auth.signing-in", "Signing in…") : t("common.sign-in", "Sign in")}
        </Button>
      </div>
      <div className="auth-foot">
        <span>{t("auth.single-company-gbp", "Single company · GBP")}</span>
        <span>{t("auth.deny-by-default-session-cookie", "Deny by default · Session cookie")}</span>
      </div>
    </form>
  );
}
