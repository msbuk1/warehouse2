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
import { STUB_ADMIN_LOGIN } from "@/features/auth/stub-auth";
import { useTheme } from "@/lib/theme-context";

const schema = z.object({
  login: z.string().trim().min(1, "LOGIN IS REQUIRED."),
  password: z.string().min(1, "PASSWORD IS REQUIRED."),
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
        hydrate(session.user.theme, session.user.themeMode);
        await router.invalidate();
        void navigate({ to: "/" });
      }
    } catch (error) {
      if (error instanceof AuthError) {
        setFormError(error.message);
      } else {
        setFormError("SIGN-IN FAILED. TRY AGAIN.");
      }
    }
  });

  return (
    <form onSubmit={onSubmit} noValidate>
      <div className="auth-body">
        {formError ? (
          <p className="auth-error" role="alert">
            [!] {formError}
          </p>
        ) : null}
        <Field label="LOGIN" htmlFor="login" required error={errors.login?.message}>
          <Input
            id="login"
            autoComplete="username"
            autoFocus
            aria-invalid={Boolean(errors.login)}
            {...register("login")}
          />
        </Field>
        <Field label="PASSWORD" htmlFor="password" required error={errors.password?.message}>
          <Input
            id="password"
            type="password"
            autoComplete="current-password"
            aria-invalid={Boolean(errors.password)}
            {...register("password")}
          />
        </Field>
        <p className="auth-hint">
          STUB: {STUB_ADMIN_LOGIN} REQUIRES MFA CODE 123456. NOACCESS SIGNS IN WITHOUT THE DASHBOARD
          SCOPE. ANY OTHER NON-EMPTY LOGIN SIGNS IN DIRECTLY.
        </p>
        <Button type="submit" variant="primary" className="btn-block" disabled={isSubmitting}>
          {isSubmitting ? "[ SIGNING IN ... ]" : "[ SIGN IN ]"}
        </Button>
      </div>
      <div className="auth-foot">
        <span>SINGLE COMPANY · GBP</span>
        <span>FEATURE 03 REPLACES THE STUB</span>
      </div>
    </form>
  );
}
