import { createFileRoute, redirect } from "@tanstack/react-router";

import { AuthFrame } from "@/features/auth/auth-frame";
import { MfaForm } from "@/features/auth/mfa-form";
import { t } from "@/lib/labels";

export const Route = createFileRoute("/mfa")({
  beforeLoad: ({ context }) => {
    const session = context.session;
    if (session?.status === "authenticated") {
      throw redirect({ to: "/" });
    }
    if (!session || session.status !== "mfa_required") {
      throw redirect({ to: "/login" });
    }
    return { challenge: session };
  },
  component: MfaPage,
});

function MfaPage() {
  const { challenge } = Route.useRouteContext();
  return (
    <AuthFrame
      eyebrow={t("page-mfa.mfa-challenge", "MFA challenge")}
      title={t("page-mfa.verify", "Verify")}
      subtitle={t("page-mfa.admin-and-finance-require-totp", "Admin and finance require TOTP")}
      note={t(
        "page-mfa.administrator-and-finance-accounts-must-verify-a",
        "Administrator and finance accounts must verify a TOTP code before the session becomes active.",
      )}
    >
      <MfaForm
        challengeId={challenge.challengeId}
        login={challenge.login}
        enrollmentRequired={challenge.enrollmentRequired}
        otpauthUri={challenge.otpauthUri}
      />
    </AuthFrame>
  );
}
