import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";

import { Button } from "@/components/ui/button";
import { AuthFrame } from "@/features/auth/auth-frame";
import { t } from "@/lib/labels";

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
      eyebrow={t("common.session", "Session")}
      title={t("page-session-expired.session-expired", "Session expired")}
      subtitle={t("page-session-expired.idle-or-absolute-timeout-reached", "Idle or absolute timeout reached")}
      note={t(
        "page-session-expired.signing-in-again-replaces-the-server-side",
        "Signing in again replaces the server-side session; the theme cookies stay in place.",
      )}
    >
      <div className="auth-body">
        <div className="auth-state">
          <div className="error-state" role="alert">
            {t(
              "page-session-expired.the-session-is-no-longer-valid-no",
              "The session is no longer valid. No command was sent.",
            )}
          </div>
          <div className="empty-state">
            <strong>{t("page-session-expired.re-authenticate", "Re-authenticate")}</strong>
            {t(
              "page-session-expired.sign-in-again-to-continue-unsaved-work",
              "Sign in again to continue. Unsaved work is not recovered by the shell.",
            )}
          </div>
        </div>
        <Button
          variant="primary"
          className="btn-block"
          onClick={() => void signInAgain()}
        >
          {t("page-session-expired.sign-in-again", "Sign in again")}
        </Button>
      </div>
      <div className="auth-foot">
        <span>{t("page-session-expired.server-side-session-http-only", "Server-side session · HttpOnly")}</span>
        <span>{t("page-session-expired.idle-and-absolute-timeouts", "Idle and absolute timeouts")}</span>
      </div>
    </AuthFrame>
  );
}
