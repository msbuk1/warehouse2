import { createFileRoute, redirect } from "@tanstack/react-router";

import { AuthFrame } from "@/features/auth/auth-frame";
import { SignInForm } from "@/features/auth/sign-in-form";
import { t } from "@/lib/labels";

export const Route = createFileRoute("/login")({
  beforeLoad: ({ context }) => {
    const session = context.session;
    if (session?.status === "authenticated") {
      throw redirect({ to: "/" });
    }
    if (session?.status === "mfa_required") {
      throw redirect({ to: "/mfa" });
    }
  },
  component: LoginPage,
});

function LoginPage() {
  return (
    <AuthFrame
      eyebrow={t("common.identity", "Identity")}
      title={t("common.sign-in", "Sign in")}
      subtitle={t("page-login.warehouse-2-single-company-gbp", "Warehouse 2 · Single company · GBP")}
      note={t(
        "page-login.deny-by-default-the-server-creates-a",
        "Deny by default. The server creates an HttpOnly session and requires MFA for admin and finance.",
      )}
    >
      <SignInForm />
    </AuthFrame>
  );
}
