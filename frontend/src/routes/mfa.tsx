import { createFileRoute, redirect } from "@tanstack/react-router";

import { AuthFrame } from "@/features/auth/auth-frame";
import { MfaForm } from "@/features/auth/mfa-form";

export const Route = createFileRoute("/mfa")({
  beforeLoad: async ({ context }) => {
    const session = await context.auth.getSession();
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
      eyebrow="MFA CHALLENGE"
      title="VERIFY"
      subtitle="ADMIN AND FINANCE REQUIRE TOTP"
      note="THE STUB CODE IS 123456. A REAL TOTP VERIFICATION REPLACES THIS IN FEATURE 03."
    >
      <MfaForm challengeId={challenge.challengeId} login={challenge.login} />
    </AuthFrame>
  );
}
