import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";

import { Button } from "@/components/ui/button";
import { AuthFrame } from "@/features/auth/auth-frame";

export const Route = createFileRoute("/session-expired")({
  beforeLoad: ({ context }) => {
    const session = context.session;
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
      eyebrow="Session"
      title="Session expired"
      subtitle="Idle or absolute timeout reached"
      note="Signing in again replaces the server-side session; the theme cookies stay in place."
    >
      <div className="auth-body">
        <div className="auth-state">
          <div className="error-state" role="alert">
            The session is no longer valid. No command was sent.
          </div>
          <div className="empty-state">
            <strong>Re-authenticate</strong>
            Sign in again to continue. Unsaved work is not recovered by the shell.
          </div>
        </div>
        <Button
          variant="primary"
          className="btn-block"
          onClick={() => void signInAgain()}
        >
          Sign in again
        </Button>
      </div>
      <div className="auth-foot">
        <span>Server-side session · HttpOnly</span>
        <span>Idle and absolute timeouts</span>
      </div>
    </AuthFrame>
  );
}
