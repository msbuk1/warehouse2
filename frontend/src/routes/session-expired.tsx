import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";

import { Button } from "@/components/ui/button";
import { AuthFrame } from "@/features/auth/auth-frame";

export const Route = createFileRoute("/session-expired")({
  beforeLoad: async ({ context }) => {
    const session = await context.auth.getSession();
    if (session?.status === "authenticated") {
      throw redirect({ to: "/" });
    }
    if (session?.status === "mfa_required") {
      throw redirect({ to: "/mfa" });
    }
  },
  component: SessionExpiredPage,
});

function SessionExpiredPage() {
  const { auth } = Route.useRouteContext();
  const router = useRouter();

  const signInAgain = async () => {
    await auth.signOut();
    await router.navigate({ to: "/login" });
  };

  return (
    <AuthFrame
      eyebrow="SESSION"
      title="SESSION EXPIRED"
      subtitle="IDLE OR ABSOLUTE TIMEOUT REACHED"
      note="SIGNING IN AGAIN REPLACES THE SERVER-SIDE SESSION; THE THEME COOKIES STAY IN PLACE."
    >
      <div className="auth-body">
        <div className="auth-state">
          <div className="error-state" role="alert">
            [!] THE SESSION IS NO LONGER VALID. NO COMMAND WAS SENT.
          </div>
          <div className="empty-state">
            <strong>RE-AUTHENTICATE</strong>
            SIGN IN AGAIN TO CONTINUE. UNSAVED WORK IS NOT RECOVERED BY THE SHELL.
          </div>
        </div>
        <Button
          variant="primary"
          className="btn-block"
          onClick={() => void signInAgain()}
        >
          [ SIGN IN AGAIN ]
        </Button>
      </div>
      <div className="auth-foot">
        <span>SERVER-SIDE SESSION · HTTPONLY</span>
        <span>IDLE AND ABSOLUTE TIMEOUTS</span>
      </div>
    </AuthFrame>
  );
}
