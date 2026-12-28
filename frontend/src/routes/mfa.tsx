import { createFileRoute, redirect } from "@tanstack/react-router";

import { AuthFrame } from "@/features/auth/auth-frame";
import { MfaForm } from "@/features/auth/mfa-form";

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
      eyebrow="MFA challenge"
      title="Verify"
      subtitle="Admin and finance require TOTP"
      note="Administrator and finance accounts must verify a TOTP code before the session becomes active."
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
